import { and, eq, inArray, sql } from 'drizzle-orm';
import { defaultRepairPrompt } from '../shared/context.js';
import type { LibraryKind, LibrarySnapshot } from '../shared/library.js';
import { standardPresets } from '../shared/standard-presets.js';
import { builtinCatalogToken, builtinStatuses } from './builtin-presets.js';
import { chatGroups, connections, credentials, library } from './schema.js';
import type { Store } from './store.js';

type Row = typeof library.$inferSelect;
type RecordKind = Exclude<LibraryKind, 'connections'>;

// The persistence schema stores a union in one JSON column. The validated
// kind on each saved row selects its member for both browser and MCP reads.
export function publicRecords(rows: Row[]) {
  function list<K extends RecordKind>(kind: K) {
    return rows.filter(row => row.kind === kind).map(row => ({
      ...row.data, id: row.id, revision: row.revision,
    })) as LibrarySnapshot[K];
  }
  return {
    characters: list('characters'), personas: list('personas'), lorebooks: list('lorebooks'), prompts: list('prompts'),
    contexts: list('contexts').map(preset => ({ ...preset, repairPrompt: preset.repairPrompt ?? defaultRepairPrompt })),
  };
}

export function publicConnections(db: Store['db'], id?: string): LibrarySnapshot['connections'] {
  return db.select({
    id: connections.id, revision: connections.revision, settings: connections.settings,
    hasApiKey: sql<number>`coalesce(${credentials.apiKey}, '') <> ''`,
  }).from(connections).leftJoin(credentials, eq(connections.id, credentials.id))
    .where(id === undefined ? undefined : eq(connections.id, id)).orderBy(sql`connections.rowid`).all()
    .map(({ id, revision, settings: { requestUsage: _legacyUsage, ...settings }, hasApiKey }) => ({
      ...settings, id, revision, hasApiKey: Boolean(hasApiKey),
    }));
}

export function libraryNames(db: Store['db']) {
  const records = db.select({ id: library.id, kind: library.kind, revision: library.revision,
    name: sql<string>`json_extract(${library.data}, '$.name')` }).from(library).all();
  const names = (kind: RecordKind) => records.filter(row => row.kind === kind).map(({ id, name, revision }) => ({ id, name, revision }));
  return {
    builtinPresetCatalog: builtinCatalogToken, characters: names('characters'), personas: names('personas'),
    prompts: names('prompts'), contexts: names('contexts'), lorebooks: names('lorebooks'),
    connections: db.select({ id: connections.id, revision: connections.revision,
      name: sql<string>`json_extract(${connections.settings}, '$.name')` }).from(connections).orderBy(sql`rowid`).all(),
  };
}

export function lorebookUses(db: Store['db'], books: { id: string }[],
  characters: { id: string; name: string; titleComment?: string | null; lorebookId?: string | null }[]) {
  const uses = new Map(books.map(book => [book.id, {
    bookId: book.id, characters: new Array<{ id: string; name: string; titleComment?: string }>(),
    chats: new Array<{ id: string; title: string }>(),
  }]));
  for (const { id, name, titleComment, lorebookId } of characters) {
    if (lorebookId) uses.get(lorebookId)?.characters.push({ id, name, ...(titleComment ? { titleComment } : {}) });
  }
  for (const { id, settings } of db.select().from(chatGroups).all()) {
    if (settings.lorebookId) uses.get(settings.lorebookId)?.chats.push({ id, title: settings.title });
  }
  return [...uses.values()];
}

export function recordsByKind(db: Store['db'], kinds: RecordKind[], id?: string) {
  return publicRecords(db.select().from(library).where(and(inArray(library.kind, kinds),
    id === undefined ? undefined : eq(library.id, id))).all());
}

type Section = LibraryKind | 'tags' | 'characterTags' | 'characterPictures' | 'dates' | 'builtinPresets' | 'lorebookUses';

export function librarySection(store: Store, kind: Section, id?: string) {
  const { db } = store;
  const record = id === undefined ? undefined : eq(library.id, id);
  switch (kind) {
    case 'connections': return publicConnections(db, id);
    case 'tags': return store.tags.catalog(id);
    case 'characterTags': return id === undefined ? store.tags.links() : store.tags.assigned(id).map(tagId => ({ characterId: id, tagId }));
    case 'characterPictures': {
      if (id === undefined) return store.pictures.list();
      const picture = store.pictures.get(id);
      return picture ? [picture] : [];
    }
    case 'dates': {
      const dates = (table: typeof library | typeof connections) => db.select({
        id: table.id, createdAt: table.createdAt, updatedAt: table.updatedAt,
      }).from(table).where(id === undefined ? undefined : eq(table.id, id)).all();
      return Object.fromEntries([...dates(library), ...dates(connections)].map(({ id, ...value }) => [id, value]));
    }
    case 'builtinPresets': {
      const rows = db.select({ id: library.id, data: library.data }).from(library)
        .where(and(record, inArray(library.id, standardPresets.map(item => item.id)))).all();
      return builtinStatuses(store.sqlite, rows);
    }
    case 'lorebookUses': {
      const books = db.select({ id: library.id }).from(library).where(and(record, eq(library.kind, 'lorebooks'))).all();
      const link = sql<string | null>`json_extract(${library.data}, '$.lorebookId')`;
      const characters = db.select({
        id: library.id, name: sql<string>`json_extract(${library.data}, '$.name')`,
        titleComment: sql<string | null>`json_extract(${library.data}, '$.titleComment')`, lorebookId: link,
      }).from(library).where(and(eq(library.kind, 'characters'), id === undefined ? undefined : eq(link, id))).all();
      return lorebookUses(db, books, characters);
    }
    default: return recordsByKind(db, [kind], id)[kind];
  }
}
