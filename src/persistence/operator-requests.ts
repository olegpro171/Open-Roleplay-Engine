import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { revisionSchema, type Connection, type ConnectionDiagnostic } from '../shared/contracts.js';
import type { createChatSchema, selectionsSchema } from '../shared/library.js';
import { localizedMessageSchema, message } from '../shared/localization.js';
import { manualResultSchema } from '../shared/manual-turns.js';
import { responseUsageSchema } from '../shared/request-response.js';
import { datasetEpoch } from './backup-store.js';
import { requestSchema } from './backup-validation.js';
import { skippedEditReceipt } from './guidance-store.js';
import { pictureReceipt } from './turn-picture-store.js';
import type { Store } from './store.js';

const creation = z.strictObject({ id: z.uuid(), connectionId: z.string().nullable(), chatRevision: revisionSchema });
const diagnostic = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('running') }),
  z.strictObject({ status: z.literal('failed'), http: z.int().min(400).max(599), code: z.string(), localized: localizedMessageSchema }),
  z.strictObject({ status: z.literal('succeeded'), result: z.strictObject({
    message: z.string(), localized: localizedMessageSchema, request: requestSchema, response: z.string(), usage: responseUsageSchema.nullable(),
  }) }),
]);
const reservation = JSON.stringify({ status: 'running' });
type DiagnosticReceipt = z.infer<typeof diagnostic> | { status: 'interrupted' };
const prefix = (epoch: string, action: 'create_chat' | 'diagnose') => `operator-v1:${epoch}:${action}:`;
function digest(input: unknown) {
  // A reconnecting client may serialize a provider's parameter object in
  // another order. Array order still affects the command.
  const json = JSON.stringify(input, (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
  return createHash('sha256').update(json).digest('hex');
}

// Local command receipts share branch_commands' lifetime. Portable snapshots
// omit this table, and a wipe removes it in the content transaction.
export class OperatorRequests {
  constructor(private store: Store) {}
  private get db() { return this.store.sqlite; }
  private readonly active = new Set<string>();

  createChat(requestId: string, input: z.infer<typeof createChatSchema>, resolveSettings: () => z.infer<typeof selectionsSchema>) {
    return this.db.transaction(() => {
      const command = prefix(datasetEpoch(this.db), 'create_chat') + digest(input);
      const saved = this.store.branchReceipt(requestId, command);
      if (saved !== null) return { created: false, result: creation.parse(JSON.parse(saved)) };
      // Resolve omitted defaults only once, when the command is accepted.
      const settings = resolveSettings();
      const id = this.store.createChat(settings);
      const chatRevision = revisionSchema.parse(this.db.prepare('SELECT revision FROM chats WHERE id=?').pluck().get(id));
      const result = { id, connectionId: settings.connectionId, chatRevision };
      this.db.prepare('INSERT INTO branch_commands(id,command,result) VALUES (?,?,?)').run(requestId, command, JSON.stringify(result));
      return { created: true, result };
    }).immediate();
  }

  private readDiagnostic(requestId: string, saved: string): DiagnosticReceipt {
    const receipt = diagnostic.parse(JSON.parse(saved));
    // No worker owns the reservation after a crash or an acknowledgement
    // write failure. Neither case proves that the provider was never called.
    if (receipt.status === 'running' && !this.active.has(requestId)) return { status: 'interrupted' };
    return receipt;
  }
  private diagnosticResult(requestId: string, receipt: DiagnosticReceipt) {
    switch (receipt.status) {
      case 'succeeded': return { requestId, ...receipt.result };
      case 'failed': throw new AppError(receipt.http, receipt.code, receipt.localized);
      case 'running': throw new AppError(409, 'diagnostic_running', message('errors.diagnostic_running'));
      case 'interrupted': throw new AppError(409, 'diagnostic_interrupted', message('errors.diagnostic_interrupted'));
    }
  }
  async diagnose(requestId: string, input: { connection: Connection; connectionId?: string }, run: () => Promise<ConnectionDiagnostic>) {
    const command = prefix(datasetEpoch(this.db), 'diagnose') + digest([input.connectionId, input.connection]);
    const saved = this.db.transaction(() => {
      const existing = this.store.branchReceipt(requestId, command);
      if (existing === null) this.db.prepare('INSERT INTO branch_commands(id,command,result) VALUES (?,?,?)').run(requestId, command, reservation);
      return existing;
    }).immediate();
    if (saved !== null) return this.diagnosticResult(requestId, this.readDiagnostic(requestId, saved));
    this.active.add(requestId);
    try {
      let outcome: unknown;
      try {
        outcome = { status: 'succeeded', result: await run() };
      } catch (error) {
        // Save authored diagnostics only. Raw provider failures may contain credentials.
        const failure = error instanceof AppError && error.localized ? error
          : new AppError(500, 'request_failed', message('errors.request_could_not_be_completed'));
        outcome = { status: 'failed', http: failure.status, code: failure.code, localized: failure.localized };
      }
      const result = diagnostic.parse(outcome);
      const committed = this.db.prepare('UPDATE branch_commands SET result=? WHERE id=? AND command=? AND result=?')
        .run(JSON.stringify(result), requestId, command, reservation);
      if (!committed.changes) throw new AppError(409, 'diagnostic_interrupted', message('errors.diagnostic_interrupted'));
      return this.diagnosticResult(requestId, result);
    } finally { this.active.delete(requestId); }
  }

  private branchMatch(requestId: string) {
    const row = this.db.prepare<[string], { command: string; result: string }>('SELECT command,result FROM branch_commands WHERE id=?').get(requestId);
    if (!row) return;
    const { command, result } = row;
    const epoch = datasetEpoch(this.db);
    if (command.startsWith(prefix(epoch, 'diagnose'))) {
      const receipt = this.readDiagnostic(requestId, result);
      return { kind: 'diagnose', status: receipt.status, ...(receipt.status === 'failed' && { code: receipt.code }),
        ...(receipt.status === 'succeeded' && { usage: receipt.result.usage }) };
    }
    const status = 'succeeded';
    if (command.startsWith(prefix(epoch, 'create_chat'))) {
      const { id: chatId, chatRevision, connectionId } = creation.parse(JSON.parse(result));
      const exists = Boolean(this.db.prepare('SELECT 1 FROM chats WHERE id=?').get(chatId));
      return { kind: 'create_chat', status, chatId, chatRevision, connectionId, exists };
    }
    if (command.startsWith('manual:')) return { kind: 'manual', status, ...manualResultSchema.parse(JSON.parse(result)) };
    const pictures = pictureReceipt(epoch, command, result);
    if (pictures) return { kind: 'attach_turn_pictures', status, ...pictures };
    const edit = skippedEditReceipt(row);
    if (edit) return { kind: 'edit_turn', status, ...edit };
    if (command.startsWith('transcript:') || command.startsWith('{')) {
      return { kind: command.startsWith('{') ? 'fork_branch' : 'transcript', status, chatId: z.uuid().parse(result) };
    }
  }

  // Different command families may share a UUID. Report each match with
  // its owner, never a command body, provider response or fingerprint.
  lookup({ requestId, jobId }: { requestId: string; jobId?: string }) {
    return this.db.transaction(() => {
      if (jobId) {
        const repair = this.db.prepare(`SELECT 'repair_action' AS kind, id AS jobId, chat_id AS chatId,
          json_extract(data,'$.status') AS status FROM context_jobs WHERE id=? AND json_type(data,?)='text'`)
          .get(jobId, `$.repairCommands."${requestId}"`);
        return { requestId, matches: repair ? [repair] : [] };
      }
      const matches = [];
      const branch = this.branchMatch(requestId);
      if (branch) matches.push(branch);
      const generation = this.db.prepare("SELECT 'generation' AS kind, id AS generationId, chat_id AS chatId, status FROM generations WHERE request_id=?").get(requestId);
      if (generation) matches.push(generation);
      const job = this.db.prepare(`SELECT 'job' AS kind, id AS jobId, chat_id AS chatId,
        json_extract(data,'$.status') AS status FROM context_jobs WHERE request_id=?`).get(requestId);
      if (job) matches.push(job);
      const edits = this.db.prepare<[string], { chatId: string; guidanceStatus: string; acceptedRevision: number }>(
        'SELECT chat_id AS chatId, status AS guidanceStatus, source_revision AS acceptedRevision FROM guidance_operations WHERE id=?').all(requestId);
      for (const edit of edits) matches.push({ kind: 'edit_turn', status: 'succeeded', ...edit, guidanceStarted: true, guidanceId: requestId });
      const library = this.db.prepare<[string], { result: string }>('SELECT result FROM lore_commands WHERE request_id=?').get(requestId);
      if (library) {
        const ids = z.object({ id: z.string().optional(), ids: z.array(z.string()).optional(), bookId: z.string().optional() })
          .parse(JSON.parse(library.result));
        matches.push({ kind: 'library', status: 'succeeded', ...ids });
      }
      const wipe = this.db.prepare(`SELECT 'wipe' AS kind, 'succeeded' AS status, json_extract(outcome,'$.epoch') AS epoch
        FROM data_commands WHERE id=? AND json_extract(outcome,'$.kind')='wipe'`).get(requestId);
      if (wipe) matches.push(wipe);
      return { requestId, matches };
    })();
  }
}
