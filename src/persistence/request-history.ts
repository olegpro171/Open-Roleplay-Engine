import type { Database } from 'better-sqlite3';
import { message } from '../shared/localization.js';
import type { RequestPreview } from '../shared/contracts.js';
import { inspectorKey, type InspectorAttempt, type InspectorHistoryPage, type InspectorSavedUtility } from '../shared/request-history.js';

type Row = Omit<InspectorAttempt, 'id' | 'usage' | 'errorMessage' | 'requestAvailable' | 'resultError'> & {
  usage: string | null; errorMessage: string | null; requestAvailable: number;
};

// Legacy steps lack a separate request status. Their result states and diagnostics
// produced only after a normal response are sufficient evidence of request success.
const candidates = `WITH attempts AS (
  SELECT 'generation' AS source, g.id AS requestId, g.rowid AS sequence, g.created_at AS createdAt,
    g.turn_id AS turnId, CASE WHEN g.suggestion_session IS NOT NULL THEN 'impersonate'
      WHEN g.continuation_variant_id IS NOT NULL THEN 'continuation' ELSE g.kind END AS kind,
    CASE WHEN json_extract(g.request, '$.responseReceived') = 1 THEN 'succeeded' ELSE g.status END AS status, g.request IS NOT NULL AS requestAvailable,
    g.usage AS usage, g.error, g.error_message AS errorMessage
    FROM generations g WHERE g.chat_id = @chatId
  UNION ALL
  SELECT 'memory', s.id, s.rowid, json_extract(s.data, '$.createdAt'), NULL,
    CASE WHEN json_type(s.data, '$.operation.repair') = 'object' THEN 'repair'
         WHEN json_extract(s.data, '$.operation.level') > 1 THEN 'promote' ELSE 'extract' END,
    COALESCE(json_extract(s.data, '$.requestStatus'), CASE
      WHEN json_extract(s.data, '$.status') IN ('saved', 'candidate', 'discarded') THEN 'succeeded'
      WHEN json_extract(s.data, '$.errorMessage.key') IN ('summary_rejection.placeholder_summary',
        'summary_rejection.refused_summary', 'summary_rejection.repetitive_summary',
        'errors.the_summary_did_not_reduce_the_assembled_input') THEN 'succeeded'
      ELSE json_extract(s.data, '$.status') END),
    1, NULL, json_extract(s.data, '$.error'), json_extract(s.data, '$.errorMessage')
    FROM context_jobs j JOIN context_steps s ON s.job_id = j.id
    WHERE j.chat_id = @chatId AND json_type(s.data, '$.request') = 'object'
  UNION ALL
  SELECT 'guidance', a.id, a.rowid, json_extract(a.request, '$.recordedAt'), a.turn_id, 'guidance',
    CASE WHEN a.status IN ('updated', 'unchanged', 'stale') OR json_extract(a.request, '$.responseReceived') = 1
      THEN 'succeeded' ELSE a.status END,
    1, a.usage, json_extract(a.request, '$.requestError.fallback'), json_extract(a.request, '$.requestError')
    FROM guidance_operations a WHERE a.chat_id = @chatId AND a.request IS NOT NULL
)`;
const descriptor = `SELECT source, requestId, createdAt, kind, status, requestAvailable, usage, error, errorMessage,
  (SELECT nullif(count(*), 0) FROM turns AS prior WHERE prior.chat_id = @chatId AND prior.position <=
    (SELECT target.position FROM turns AS target WHERE target.id = attempts.turnId AND target.chat_id = @chatId)) AS turnOrdinal
  FROM attempts`;

// Both the requested page and any selection outside it come from one snapshot.
// Request bodies are deliberately absent from the returned rows.
export function inspectorHistory(db: Database, chatId: string, input: { page: number; limit: number; selected?: string }): InspectorHistoryPage {
  return db.transaction(() => {
    const params = { chatId };
    const count = db.prepare(`SELECT
      (SELECT count(*) FROM generations WHERE chat_id = @chatId) +
      (SELECT count(*) FROM context_jobs j JOIN context_steps s ON s.job_id = j.id
        WHERE j.chat_id = @chatId AND json_type(s.data, '$.request') = 'object') +
      (SELECT count(*) FROM guidance_operations WHERE chat_id = @chatId AND request IS NOT NULL)`).pluck().get(params) as number;
    const totalPages = Math.max(1, Math.ceil(count / input.limit));
    const page = Math.min(input.page, totalPages);
    const parse = ({ usage, errorMessage, requestAvailable, error, ...row }: Row): InspectorAttempt => {
      const diagnostic = errorMessage ? JSON.parse(errorMessage) as InspectorAttempt['errorMessage'] : null;
      const resultError = row.status === 'succeeded' ? diagnostic ?? error : null;
      return {
        ...row, id: inspectorKey(row.source, row.requestId), requestAvailable: Boolean(requestAvailable),
        usage: usage ? JSON.parse(usage) as InspectorAttempt['usage'] : null,
        error: row.status === 'succeeded' ? null : error,
        errorMessage: row.status === 'succeeded' ? null : diagnostic ?? (row.status === 'failed' && !error ? message('inspector.error_unavailable') : null),
        ...(resultError ? { resultError } : {}),
      };
    };
    const rows = db.prepare(`${candidates} ${descriptor}
      ORDER BY createdAt DESC, source, sequence DESC LIMIT @limit OFFSET @offset`)
      .all({ ...params, limit: input.limit, offset: (page - 1) * input.limit }) as Row[];
    const items = rows.map(parse);
    if (!input.selected) return { items, page, totalPages };
    const separator = input.selected.indexOf(':');
    const onPage = items.find(item => item.id === input.selected);
    const selected = onPage ? undefined : db.prepare(`${candidates} ${descriptor} WHERE source = @source AND requestId = @requestId`)
      .get({ ...params, source: input.selected.slice(0, separator), requestId: input.selected.slice(separator + 1) }) as Row | undefined;
    return { items, page, totalPages, selected: onPage ?? (selected ? parse(selected) : null) };
  })();
}

export function inspectedUtility(db: Database, chatId: string, source: 'memory' | 'guidance', id: string): InspectorSavedUtility | null {
  if (source === 'guidance') {
    const request = db.prepare('SELECT request FROM guidance_operations WHERE chat_id = ? AND id = ?').pluck().get(chatId, id) as string | null | undefined;
    return request ? { request: JSON.parse(request) as RequestPreview } : null;
  }
  const row = db.prepare(`SELECT json_extract(s.data, '$.request') AS request,
    json_extract(s.data, '$.rejectedText') AS rejectedText
    FROM context_steps s JOIN context_jobs j ON j.id = s.job_id WHERE j.chat_id = ? AND s.id = ?
    AND json_type(s.data, '$.request') = 'object'`).get(chatId, id) as { request: string; rejectedText: string | null } | undefined;
  return row ? { request: JSON.parse(row.request) as RequestPreview,
    ...(row.rejectedText === null ? {} : { rejectedText: row.rejectedText }),
  } : null;
}

export function inspectedStoryResponse(db: Database, chatId: string, id: string) {
  return db.prepare(`SELECT json_extract(request, '$.response') AS response,
    reasoning_text <> '' AS reasoningAvailable,
    CASE WHEN json_type(request, '$.response') IS NULL THEN partial_text END AS text FROM generations
    WHERE chat_id = ? AND id = ? AND request IS NOT NULL AND status <> 'running'`).get(chatId, id) as {
    response: string | null; text: string | null; reasoningAvailable: number;
  } | undefined;
}
