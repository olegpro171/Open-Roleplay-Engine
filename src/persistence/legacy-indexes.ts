import type Database from 'better-sqlite3';
import { restoreLegacyPictureSchema } from './legacy-pictures.js';

// Only for trusted, disposable schema templates and historical upgrade fixtures.
// Backup validation compares the exact SQL shipped in migrations 16 and 26.
export function restoreSchema28Indexes(db: Database.Database) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='turn_picture_refs'").get()) restoreLegacyPictureSchema(db);
  db.exec(`
    DROP INDEX generations_turn;
    DROP INDEX response_variants_generation;
    DROP INDEX suggestion_sessions_generation;
    DROP INDEX lore_states_book;
    DROP INDEX cache_events_branch;
    DROP INDEX guidance_operation_id;
    DROP INDEX context_jobs_status;
    DROP INDEX context_step_result;
    DROP INDEX generation_request_history;
    DROP INDEX guidance_request_history;
    DROP INDEX context_step_request_history;
    CREATE INDEX cache_events_branch ON cache_events(connection_id, chat_id, sequence);
    CREATE INDEX context_step_source_request ON context_steps(json_extract(data, '$.result.id'), json_extract(data, '$.result.revision'))
  WHERE json_type(data, '$.request') = 'object';
  `);
}
