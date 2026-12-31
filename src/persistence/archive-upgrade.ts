import type Database from 'better-sqlite3';
import { z } from 'zod';
import { selection } from './backup-validation.js';

const sources = z.array(z.object({ turnId: z.string(), complete: z.literal(true) }));

/** Schema 30. A partial repair followed by summary deletion could leave a
 * longer archived prefix than the surviving selected summaries represent.
 * Only shorten an exact prefix. Never infer coverage across a gap or
 * substitute another summary revision. Historical step frames stay intact. */
export function restoreUncoveredArchiveSuffixes(db: Database.Database) {
  const states = db.prepare<[], { chat_id: string }>("SELECT chat_id FROM context_states WHERE json_array_length(data, '$.archivedTurnIds') > 0");
  const read = db.prepare<[string], { data: string }>('SELECT data FROM context_states WHERE chat_id = ?');
  const chosen = db.prepare<[string, string, number], { turns: string }>(`
    SELECT json_extract(data, '$.turns') AS turns FROM summaries
    WHERE chat_id = ? AND id = ? AND revision = ? AND json_extract(data, '$.approved') = 1
      AND json_extract(data, '$.id') = id AND json_extract(data, '$.revision') = revision`);
  const prefix = db.prepare<[string, number], { id: string; complete: number }>(
    'SELECT id, complete FROM turns WHERE chat_id = ? ORDER BY position LIMIT ?');
  const exists = db.prepare('SELECT 1 FROM turns WHERE id = ?');
  const save = db.prepare("UPDATE context_states SET data = json_set(data, '$.archivedTurnIds', json(?)) WHERE chat_id = ?");

  for (const { chat_id } of states.all()) {
    const row = read.get(chat_id);
    if (!row) continue;
    const state = selection.safeParse(JSON.parse(row.data));
    if (!state.success) continue;

    const { archivedTurnIds, selected } = state.data;
    const turns = prefix.all(chat_id, archivedTurnIds.length);
    // Deleted source IDs may still occur on either side until review completes.
    const survivingPrefix = (ids: string[]) => {
      let length = 0;
      for (const id of ids) {
        const turn = turns[length];
        if (turn?.id === id && turn.complete) length++;
        else if (exists.get(id)) return null;
      }
      return length;
    };
    const archived = survivingPrefix(archivedTurnIds);
    if (!archived) continue;
    const coverage: string[] = [];
    const resolved = selected.every(ref => {
      const node = chosen.get(chat_id, ref.id, ref.revision);
      if (!node) return false;
      const parsed = sources.safeParse(JSON.parse(node.turns));
      if (!parsed.success) return false;
      for (const source of parsed.data) coverage.push(source.turnId);
      return true;
    });
    if (!resolved) continue;
    const covered = survivingPrefix(coverage);
    if (covered !== null && covered < archived) {
      save.run(JSON.stringify(turns.slice(0, covered).map(turn => turn.id)), chat_id);
    }
  }
}
