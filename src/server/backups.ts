import { message } from '../shared/localization.js';
import Database from 'better-sqlite3';
import { databaseSchemaVersion } from '../shared/build-info.js';
import { buildInfo } from './installation.js';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statfsSync, statSync, closeSync, createWriteStream, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { PassThrough, Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { defaultMigrationsDirectory, Store } from '../persistence/store.js';
import { restoreSchema28Indexes } from '../persistence/legacy-indexes.js';
import { restoreLegacyPictureSchema } from '../persistence/legacy-pictures.js';
import { restoreLegacyGenerationSchema } from '../persistence/legacy-generation-schema.js';
import { BackupStore } from '../persistence/backup-store.js';
import { invalidBackup, rowSchema } from '../persistence/backup-validation.js';
import { backupMetadataSchema, backupLimits, type ReportBackupProgress, type BackupTable, type BackupReview, type BackupPage, type BackupLeaf, type BackupMetadata, type DataOutcome } from '../shared/backups.js';
import { AppError, BackupValidationError } from '../core/errors.js';
import { isProtectedFile, protectedPayloadMaxBytes, protectFile, unprotectFile, validateFilePassword } from './protected-files.js';

import { prepareTranscriptExport } from './transcript-export.js';
import { metadataSql, runBackupWork } from './backup-work.js';

const masterSchema = z.array(z.object({ type: z.string(), name: z.string(), tbl_name: z.string(), sql: z.string().nullable() }));
const schemaEntries = (db: Database.Database) => masterSchema.parse(db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY name").all());
// SQLite retains migration-file line endings; platform checkout settings can differ.
// Keep every other character significant when checking the shipped definitions.
const normalizeSchemaSql = (sql: string | null) => sql?.replace(/\r\n/g,'\n') ?? null;
const hidden = new Set(['credentials']);
export class BackupService {
  readonly persistence: BackupStore;
  private readonly directory: string;
  private readonly template: Buffer;
  private readonly schemas = new Map<number, ReturnType<typeof schemaEntries>>();
  private readonly build = buildInfo().commit ?? 'unrecorded-development';
  private readonly stages = new Map<string, { path: string; owner: string; digest: string; expires: number; metadata: BackupMetadata | null; plan: ReturnType<BackupStore['preflight']> }>();
  private readonly timer: ReturnType<typeof setInterval>;
  private closing?: Promise<void>;
  private drained?: () => void;
  private readonly exports = new Set<AbortController>();
  private readonly uploads = new Set<AbortController>();
  constructor(private store: Store, filename: string, migrationsDirectory?: string, private protectedPresets: () => string[] = () => []) {
    if (filename === ':memory:') this.directory = mkdtempSync(join(tmpdir(),'ore-backups-'));
    else {
      this.directory = join(dirname(filename),`.ore-backups-${basename(filename)}`);
      // Only this database's private staging directory; never the source upload path.
      rmSync(this.directory,{ recursive: true, force: true }); mkdirSync(this.directory,{ mode: 0o700 });
    }
    this.persistence = new BackupStore(store, this.directory, this.protectedPresets);
    const factory = new Store(':memory:',migrationsDirectory);
    try {
      this.template = factory.sqlite.serialize();
      this.schemas.set(databaseSchemaVersion, schemaEntries(factory.sqlite));
      restoreLegacyPictureSchema(factory.sqlite);
      this.schemas.set(30, schemaEntries(factory.sqlite));
      // Schema 30 repairs stored coverage without changing the SQL definitions.
      this.schemas.set(29, schemaEntries(factory.sqlite));
      restoreSchema28Indexes(factory.sqlite);
      this.schemas.set(28, schemaEntries(factory.sqlite));
      factory.sqlite.exec('DROP TABLE regeneration_drafts');
      this.schemas.set(27, schemaEntries(factory.sqlite));
      factory.sqlite.exec('DROP TABLE cache_resets');
      this.schemas.set(26, schemaEntries(factory.sqlite));
      factory.sqlite.exec('DROP TABLE cache_events');
      this.schemas.set(25, schemaEntries(factory.sqlite));
      factory.sqlite.exec('ALTER TABLE context_steps DROP COLUMN reasoning_text; ALTER TABLE guidance_operations DROP COLUMN reasoning_text');
      this.schemas.set(24, schemaEntries(factory.sqlite));
      factory.sqlite.exec('ALTER TABLE guidance_operations DROP COLUMN notice_dismissed');
      this.schemas.set(23, schemaEntries(factory.sqlite));
      factory.sqlite.exec('DROP TABLE builtin_presets');
      this.schemas.set(22, schemaEntries(factory.sqlite));
      factory.sqlite.exec('DROP TABLE guidance_operations; DROP TABLE guidance_versions');
      this.schemas.set(21, schemaEntries(factory.sqlite));
      restoreLegacyGenerationSchema(factory.sqlite);
      this.schemas.set(20, schemaEntries(factory.sqlite));
      factory.sqlite.exec('DROP TABLE composer_drafts');
      this.schemas.set(19, schemaEntries(factory.sqlite));
      factory.sqlite.exec('ALTER TABLE generations DROP COLUMN continuation_variant_id');
      this.schemas.set(18, schemaEntries(factory.sqlite));
      factory.sqlite.exec('DROP TABLE character_pictures; DROP TABLE picture_assets');
      factory.sqlite.exec(readFileSync(join(migrationsDirectory ?? defaultMigrationsDirectory, '0010_pictures.sql'), 'utf8'));
      this.schemas.set(17, schemaEntries(factory.sqlite));
      factory.sqlite.exec('DROP INDEX turns_pinned; ALTER TABLE turns DROP COLUMN pinned');
      this.schemas.set(16, schemaEntries(factory.sqlite));
      factory.sqlite.exec(`DROP INDEX chats_group;
        DROP INDEX context_step_source_request;
        ALTER TABLE summaries DROP COLUMN fork_source_request;
        ALTER TABLE chats DROP COLUMN branch_name;
        ALTER TABLE chats DROP COLUMN group_id;
        DROP TABLE chat_groups;
        DROP TABLE branch_commands;`);
      this.schemas.set(15, schemaEntries(factory.sqlite));
      factory.sqlite.exec('ALTER TABLE generations DROP COLUMN error_message');
      this.schemas.set(14, schemaEntries(factory.sqlite));
      // Reconstruct exact shipped older table definitions for strict upload validation.
      factory.sqlite.exec('DROP INDEX turn_message_date');
      for (const table of ['library', 'connections', 'chats']) {
        factory.sqlite.exec(`ALTER TABLE ${table} DROP COLUMN created_at; ALTER TABLE ${table} DROP COLUMN updated_at;`);
      }
      factory.sqlite.exec('ALTER TABLE turns DROP COLUMN message_at');
      this.schemas.set(13, schemaEntries(factory.sqlite));
      factory.sqlite.exec('DROP TABLE dataset_state; DROP TABLE data_commands');
      this.schemas.set(12, schemaEntries(factory.sqlite));
    } finally { factory.close(); }
    this.timer = setInterval(() => this.expire(),60_000); this.timer.unref();
  }
  private expire() { for (const [id, stage] of this.stages) if (stage.expires < Date.now()) this.remove(id); }
  private remove(id: string) {
    const stage = this.stages.get(id); if (!stage) return;
    this.stages.delete(id); rmSync(dirname(stage.path),{ recursive: true, force: true });
  }
  private stage(id: string, owner: string) {
    this.expire(); const stage = this.stages.get(id);
    if (!stage || stage.owner !== owner) throw new AppError(404,'backup_expired',message("errors.this_backup_inspection_expired_or_was_cancelled_select"));
    return stage;
  }
  cancel(id: string, owner: string) { this.stage(id,owner); this.remove(id); }
  private space(bytes: number) {
    const space = statfsSync(this.directory);
    if (space.bavail * space.bsize < bytes * 4 + 16 * 1024 * 1024) throw new AppError(507,'backup_disk_space',message("errors.there_is_not_enough_free_disk_space_to"));
  }
  private validateSchema(db: Database.Database) {
    const version = db.pragma('user_version',{ simple: true });
    const expected = typeof version === 'number' && this.schemas.get(version);
    if (!expected) throw invalidBackup(`Unsupported database schema version ${String(version)}; supported versions are 12 through ${databaseSchemaVersion}.`);
    const maxObjects = expected.length + 1;
    const maxSqlLength = Math.max(metadataSql.length, ...expected.map(entry => entry.sql?.length ?? 0)) * 2 + 1;
    const actual = masterSchema.parse(db.prepare(`SELECT substr(type, 1, 50) AS type, substr(name, 1, 200) AS name,
      substr(tbl_name, 1, 200) AS tbl_name, substr(sql, 1, ?) AS sql
      FROM sqlite_master LIMIT ?`).all(maxSqlLength, maxObjects + 1));
    const portableMetadata = actual.find(entry => entry.name === 'backup_metadata');
    if (portableMetadata && normalizeSchemaSql(portableMetadata.sql) !== normalizeSchemaSql(metadataSql)) throw invalidBackup('Backup metadata table definition differs from the shipped definition.');
    const content = actual.filter(entry => entry.name !== 'backup_metadata');
    for (const entry of expected) {
      const found = content.find(candidate => candidate.name === entry.name);
      if (!found) throw invalidBackup(`Schema object ${entry.name} is missing.`);
      if (found.type !== entry.type || found.tbl_name !== entry.tbl_name
        || normalizeSchemaSql(found.sql) !== normalizeSchemaSql(entry.sql)) {
        throw invalidBackup(`Schema object ${entry.name} differs from the shipped definition.`);
      }
    }
    if (content.length !== expected.length) throw invalidBackup('The database contains unexpected schema objects (tables, indexes, views or triggers).');
    if (!portableMetadata) return null;
    const count = db.prepare('SELECT count(*) FROM backup_metadata').pluck().get();
    const record = db.prepare("SELECT data FROM backup_metadata WHERE typeof(data) = 'text' AND length(CAST(data AS BLOB)) <= 4000 LIMIT 1").get();
    if (count !== 1 || !record) throw invalidBackup('Expected exactly one backup metadata record.');
    const metadata = backupMetadataSchema.parse(JSON.parse(z.object({ data: z.string().max(1000) }).parse(record).data));
    if (metadata.schema !== version) throw invalidBackup('Backup metadata schema version does not match the database version.');
    return metadata;
  }
  private beginUpload() {
    this.expire();
    if (this.closing) throw new AppError(503,'server_stopping',message("errors.the_server_is_stopping"));
    if (this.stages.size + this.uploads.size >= 3) throw new AppError(429,'backup_staging_full',message("errors.cancel_an_existing_backup_inspection_before_selecting_another"));
    this.space(0);
    return mkdtempSync(join(this.directory, 'stage-'));
  }
  async inspect(stream: Readable, owner: string, password = '', report?: ReportBackupProgress): Promise<BackupReview> {
    validateFilePassword(password);
    const directory = this.beginUpload();
    const controller = new AbortController();
    this.uploads.add(controller);
    const upload = join(directory, 'upload');
    const hash = createHash('sha256');
    let bytes = 0;
    let nextSpaceCheck = 0;
    // Pipeline may destroy its source on disk failure. Keep the HTTP request
    // alive long enough for Fastify to return the upload error.
    const input = new PassThrough();
    const onError = (error: Error) => { input.destroy(error); };
    const onClose = () => { if (!stream.readableEnded) input.destroy(new Error('Backup upload interrupted.')); };
    stream.once('error', onError);
    stream.once('close', onClose);
    try {
      const checkSpace = () => this.space(bytes);
      const transfer = pipeline(input, new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length;
          try {
            if (bytes >= nextSpaceCheck) {
              checkSpace();
              nextSpaceCheck = bytes + 8 * 1024 * 1024;
            }
            hash.update(chunk);
            callback(null, chunk);
          } catch (error) { callback(error instanceof Error ? error : new Error('Backup upload failed.')); }
        },
      }), createWriteStream(upload, { flags: 'wx', mode: 0o600 }), { signal: controller.signal });
      if (stream.destroyed && !stream.readableEnded) onClose();
      else stream.pipe(input);
      await transfer;
      this.space(bytes);
      let source = upload;
      if (isProtectedFile(this.header(upload))) {
        source = join(directory, 'decrypted.sqlite');
        await unprotectFile(upload, source, 'backup', password, controller.signal, (done, total) => report?.('decrypt', done, total));
        rmSync(upload);
      }
      if (this.closing) throw new AppError(503,'server_stopping',message("errors.the_server_is_stopping"));
      return await this.stageUpload(source, owner, hash.digest('hex'), controller.signal, report);
    } catch (error) {
      rmSync(directory, { recursive: true, force: true });
      if (this.closing) throw new AppError(503,'server_stopping',message("errors.the_server_is_stopping"));
      if (error instanceof Error && 'code' in error && ['ENOSPC', 'SQLITE_FULL'].includes(String(error.code))) {
        throw new AppError(507,'backup_disk_space',message("errors.backup_staging_ran_out_of_disk_space_free"));
      }
      throw error;
    } finally {
      stream.unpipe(input);
      stream.off('error', onError);
      stream.off('close', onClose);
      this.uploads.delete(controller);
      this.cleanupIfClosed();
    }
  }
  private header(path: string) {
    const fd = openSync(path, 'r');
    const bytes = Buffer.alloc(16);
    try { return bytes.subarray(0, readSync(fd, bytes)); }
    finally { closeSync(fd); }
  }
  private databaseBytes() {
    return z.number().parse(this.store.sqlite.pragma('page_count', { simple: true }))
      * z.number().parse(this.store.sqlite.pragma('page_size', { simple: true }));
  }
  private async snapshot(path: string, signal: AbortSignal, report?: ReportBackupProgress) {
    signal.throwIfAborted();
    report?.('snapshot');
    await this.store.sqlite.backup(path, { progress({ totalPages, remainingPages }) {
      signal.throwIfAborted();
      report?.('snapshot', totalPages - remainingPages, totalPages);
      return 256;
    } });
    signal.throwIfAborted();
    chmodSync(path, 0o600);
  }
  private async stageUpload(original: string, owner: string, digest: string, signal: AbortSignal, report?: ReportBackupProgress): Promise<BackupReview> {
    const id = randomUUID(), directory = dirname(original), path = join(directory, 'content.sqlite');
    const size = statSync(original).size;
    if (size < 100) throw invalidBackup('File is shorter than a SQLite database header (100 bytes).');
    if (this.header(original).toString('binary') !== 'SQLite format 3\0') throw invalidBackup('File does not have the SQLite 3 header signature.');
    let metadata: BackupMetadata | null, version: number;
    try {
      const source = new Database(original, { readonly: true, fileMustExist: true });
      try {
        source.pragma('trusted_schema = OFF');
        metadata = this.validateSchema(source);
        version = z.number().int().parse(source.pragma('user_version', { simple: true }));
      } finally { source.close(); }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw invalidBackup('Validating database schema and backup metadata: invalid SQLite database or metadata.');
    }
    // Only private copies enter the worker. The plan and its digest describe the same snapshot,
    // even when a live chat changes during reconstruction or the trial merge.
    const space = statfsSync(directory);
    if (space.bavail * space.bsize < 2 * (this.databaseBytes() + size)) throw new AppError(507,'backup_disk_space',message("errors.there_is_not_enough_free_disk_space_to"));
    writeFileSync(path, this.template, { mode: 0o600, flag: 'wx' });
    const snapshot = join(directory, 'current.sqlite');
    await this.snapshot(snapshot, signal, report);
    const plan = await runBackupWork({ kind: 'inspect', source: original, content: path, snapshot, version, protectedPresets: this.protectedPresets() }, report, signal);
    if (!plan) throw new AppError(500, 'backup_worker_failed', message('errors.backup_worker_failed'));
    rmSync(snapshot);
    signal.throwIfAborted();
    this.stages.set(id, { path, owner, digest, expires: Date.now() + backupLimits.ttlMs, metadata, plan });
    return this.review(id, owner);
  }
  review(id: string, owner: string, offset = 0): BackupReview {
    const stage = this.stage(id,owner);
    const plan = stage.plan;
    return { stageId: id, digest: stage.digest, token: plan.token, metadata: stage.metadata,
      additions: plan.units.length - plan.overlaps, overlaps: plan.overlaps,
      units: plan.units.slice(offset, offset + backupLimits.page), totalUnits: plan.units.length,
      effects: plan.effects.slice(offset, offset + backupLimits.page), totalEffects: plan.effects.length,
      blockers: plan.blockers, blockerMessage: plan.blockerMessage, expiresAt: new Date(stage.expires).toISOString() };
  }
  refresh(id: string, owner: string, offset = 0) {
    const stage = this.stage(id, owner);
    const token = this.persistence.token;
    if (token !== stage.plan.token) {
      const db = new Database(stage.path, { readonly: true });
      try { stage.plan = this.persistence.preflight(db, token); }
      finally { db.close(); }
    }
    return this.review(id, owner, offset);
  }
  commit(id: string, owner: string, input: { requestId: string; digest: string; token: string; overwrite: boolean }) {
    const replay = this.persistence.replay(input.requestId,`import:${input.digest}:${input.token}:${input.overwrite}`); if (replay) return replay;
    const stage = this.stage(id,owner);
    if (stage.digest !== input.digest) throw new AppError(409,'backup_digest',message("errors.the_backup_changed_select_and_review_it_again"));
    const db = new Database(stage.path,{ readonly: true });
    let outcome: DataOutcome;
    try { outcome = this.persistence.commit(input,db); }
    finally { db.close(); }
    // Windows cannot remove an open SQLite file. Close before deleting staging.
    this.remove(id);
    return outcome;
  }
  page(id: string, owner: string, table: BackupTable, offset: number, chat?: string): BackupPage {
    const stage = this.stage(id,owner), db = new Database(stage.path,{ readonly: true });
    try {
      const where = !chat ? ''
        : ['turns','guidance_versions','guidance_operations','generations','summaries','context_states','context_jobs','lore_states','lore_epochs','lore_operations'].includes(table) ? ' WHERE chat_id = ?'
        : table === 'response_variants' || table === 'turn_picture_refs' ? ' WHERE turn_id IN (SELECT id FROM turns WHERE chat_id = ?)'
        : table === 'context_steps' ? ' WHERE job_id IN (SELECT id FROM context_jobs WHERE chat_id = ?)' : '';
      const params = where ? [chat] : [];
      const total = z.object({ n: z.number() }).parse(db.prepare(`SELECT count(*) n FROM "${table}"${where}`).get(...params)).n;
      const labelExpression = table === 'chat_groups' ? "json_extract(settings,'$.title')"
        : table === 'chats' ? "(SELECT json_extract(settings,'$.title') FROM chat_groups WHERE id = chats.group_id) || coalesce(' — ' || branch_name, '')"
        : table === 'library' ? "json_extract(data,'$.name')"
        : table === 'connections' ? "json_extract(settings,'$.name')"
        : table === 'tags' ? 'name'
        : table === 'turns' ? "'Turn ' || position || CASE WHEN complete = 0 THEN ' (pending)' ELSE '' END"
        : table === 'guidance_versions' ? "chat_id || ' — ' || version"
        : table === 'summaries' ? "id || ', revision ' || revision"
        : table === 'character_tags' ? "character_id || ' — ' || tag_id"
        : table === 'lore_states' ? "chat_id || ' — ' || book_id"
        : table === 'character_pictures' ? 'character_id'
        : table === 'turn_picture_refs' ? `(SELECT substr(json_extract(g.settings,'$.title'),1,100)
            || coalesce(' — ' || substr(c.branch_name,1,50), '') || ' · #'
            || (SELECT count(*) FROM turns h WHERE h.chat_id=t.chat_id AND h.position<=t.position)
            || ' · ' || substr(turn_picture_refs.key,1,8)
            FROM turns t JOIN chats c ON c.id=t.chat_id JOIN chat_groups g ON g.id=c.group_id
            WHERE t.id=turn_picture_refs.turn_id)`
        : table === 'context_states' || table === 'lore_epochs' ? 'chat_id'
        : table === 'lore_operations' ? 'operation_id' : 'id';
      // Branches never fetch transcript bodies, request JSON or image BLOBs.
      const result = db.prepare(`SELECT rowid AS key, substr(${labelExpression},1,200) AS label${table === 'chats' ? ', id AS chatId' : ''} FROM "${table}"${where} ORDER BY rowid LIMIT ? OFFSET ?`).all(...params,backupLimits.page,offset);
      const items = z.array(z.object({ key: z.number(), label: z.string(), chatId: z.string().optional() })).parse(result);
      return { table,offset,total,items };
    } finally { db.close(); }
  }
  leaf(id: string, owner: string, table: BackupTable, key: number, offset: number, field?: string): BackupLeaf {
    const stage = this.stage(id,owner), db = new Database(stage.path,{ readonly: true });
    try {
      if (hidden.has(table)) {
        const credential = z.object({ id: z.string(), present: z.number() }).parse(db.prepare('SELECT id, length(CAST(api_key AS BLOB)) > 0 AS present FROM credentials WHERE rowid = ?').get(key));
        return { label: 'Connection credential',text: null,fields: [{ name: 'Connection ID',value: credential.id },{ name: 'Saved API key',value: credential.present ? 'Present' : 'Absent' }],offset: 0,total: 0 };
      }
      const columns = z.array(z.object({ name: z.string(), type: z.string() })).parse(db.prepare(`PRAGMA table_info("${table}")`).all());
      const textFields = columns.filter(column => column.type === 'TEXT').map(column => column.name);
      if (field && !textFields.includes(field)) throw new AppError(400,'backup_field',message("errors.select_a_text_field_belonging_to_this_record"));
      const preferred = ['data','settings','user_text','request','resolution','text'];
      const selectedField = field ?? preferred.find(name => textFields.includes(name)) ?? textFields[0];
      const expressions = columns.flatMap((column,index) => [
        `CASE WHEN typeof("${column.name}") = 'blob' OR length(CAST("${column.name}" AS BLOB)) > 200 THEN NULL ELSE "${column.name}" END AS "value${index}"`,
        `length(CAST("${column.name}" AS BLOB)) AS "bytes${index}"`,
      ]);
      const raw = db.prepare(`SELECT ${expressions.join(',')} FROM "${table}" WHERE rowid = ?`).get(key);
      if (!raw) throw new AppError(404,'backup_record_missing',message("errors.this_backup_record_is_unavailable"));
      const summary = rowSchema.parse(raw);
      const fields = columns.map((column,index) => ({ name: column.name,value: summary[`value${index}`] !== null ? String(summary[`value${index}`]) : summary[`bytes${index}`] !== null ? `${summary[`bytes${index}`]} bytes` : 'None' }));
      let text: string | null = null;
      if (selectedField) text = z.object({ text: z.string().nullable() }).parse(db.prepare(`SELECT "${selectedField}" AS text FROM "${table}" WHERE rowid = ?`).get(key)).text;
      let imageUrl: string | undefined;
      if (table === 'turn_picture_refs') {
        const asset = db.prepare('SELECT a.rowid FROM picture_assets a JOIN turn_picture_refs p ON p.asset_id=a.id WHERE p.rowid=?').pluck().get(key);
        imageUrl = `/api/data/stages/${id}/image/picture_assets/${z.number().int().positive().parse(asset)}`;
      } else if (table === 'picture_assets' || table === 'character_pictures') {
        imageUrl = `/api/data/stages/${id}/image/${table}/${key}`;
      }
      return { label: table,text: text?.slice(offset,offset+8192) ?? null,fields,textFields,field: selectedField,offset,total: text?.length ?? 0,imageUrl };
    } finally { db.close(); }
  }
  image(id: string, owner: string, table: 'picture_assets' | 'character_pictures', key: number): Buffer {
    const stage = this.stage(id,owner), db = new Database(stage.path,{ readonly: true });
    try {
      const row = db.prepare(`SELECT ${table === 'picture_assets' ? 'preview' : 'thumbnail'} AS image FROM ${table} WHERE rowid = ?`).get(key);
      return z.object({ image: z.instanceof(Buffer) }).parse(row).image;
    } finally { db.close(); }
  }
  exportTranscript(chatId: string, revision: number) {
    return prepareTranscriptExport(this.store, this.directory, chatId, revision);
  }
  async export(password = '', report?: ReportBackupProgress) {
    validateFilePassword(password);
    if (this.closing) throw new AppError(503, 'server_stopping', message('errors.the_server_is_stopping'));
    if (this.exports.size >= 2) throw new AppError(429, 'protected_file_busy', message('errors.protected_file_busy'));
    this.space(this.databaseBytes());
    const directory = mkdtempSync(join(this.directory, 'download-'));
    const snapshot = join(directory, 'snapshot.sqlite'), compact = join(directory, 'backup.sqlite');
    const controller = new AbortController();
    this.exports.add(controller);
    try {
      await this.snapshot(snapshot, controller.signal, report);
      const metadata: BackupMetadata = { format: 'ore-sqlite', version: 1, schema: databaseSchemaVersion, build: this.build, createdAt: new Date().toISOString() };
      await runBackupWork({ kind: 'export', snapshot, compact, metadata }, report, controller.signal);
      rmSync(snapshot);
      if (statSync(compact).size > protectedPayloadMaxBytes) throw new AppError(413,'backup_too_large',message("errors.backup_exceeds_encryption_capacity"));
      const protectedPath = join(directory, 'backup.orebackup');
      await protectFile(compact, protectedPath, 'backup', password, (done, total) => report?.('encrypt', done, total), controller.signal);
      controller.signal.throwIfAborted();
      rmSync(compact);
      return { path: protectedPath, cleanup: () => rmSync(directory, { recursive: true, force: true }) };
    } catch (error) {
      rmSync(directory, { recursive: true, force: true });
      if (this.closing) throw new AppError(503, 'server_stopping', message('errors.the_server_is_stopping'));
      throw error;
    } finally { this.exports.delete(controller); this.cleanupIfClosed(); }
  }
  private cleanupIfClosed() {
    if (!this.closing || this.exports.size || this.uploads.size) return;
    try { rmSync(this.directory, { recursive: true, force: true }); }
    finally { this.drained?.(); }
  }
  close() {
    if (this.closing) return this.closing;
    this.closing = new Promise<void>(resolve => { this.drained = resolve; });
    clearInterval(this.timer);
    this.stages.clear();
    for (const upload of this.uploads) upload.abort();
    for (const operation of this.exports) operation.abort();
    this.cleanupIfClosed();
    return this.closing;
  }
}
