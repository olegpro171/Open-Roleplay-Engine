import type { Database } from 'better-sqlite3';
import { beginCacheEvent, type CacheAttempt } from './cache-events.js';
import type { ResponseCheckpoint } from '../shared/request-response.js';
import { message } from '../shared/localization.js';
import type { RequestPreview } from '../shared/contracts.js';
import { inspectorKey, type InspectorSource, type InspectorAttempt, type InspectorHistoryPage, type InspectorSavedRequest } from '../shared/request-history.js';

// Capture into the owning row so deletion, branch copy and recovery follow its lifecycle.
// A late stream can never update a finished attempt.
export function attemptRecorder(db: Database, source: InspectorSource, chat: string, id: string, attempt?: CacheAttempt) {
  const memory = source === 'memory';
  const story = source === 'generation';
  const table = memory ? 'context_steps' : story ? 'generations' : 'guidance_operations';
  const column = memory ? 'data' : 'request';
  const path = memory ? '$.request' : '$';
  const owner = memory ? "json_extract(data,'$.status')='running' AND job_id IN (SELECT id FROM context_jobs WHERE chat_id=@chat)"
    : "status='running' AND chat_id=@chat AND request IS NOT NULL";
  const statement = (failed: boolean) => db.prepare(`UPDATE ${table} SET reasoning_text=@reasoning,
    ${story ? 'partial_text=@text, updated_at=@updatedAt,' : ''}
    ${memory ? '' : "usage=COALESCE(json_extract(@response, '$.usage'),usage),"}
    ${column}=json_set(${column}, '${path}.response', json(@response), '${path}.responseReceived', json(@completed)
      ${failed ? `, '${path}.requestError', json(@diagnostic)` : ''})
    WHERE id=@id AND ${owner}`);
  const update = statement(false);
  const failure = statement(true);
  const finishEvent = attempt && beginCacheEvent(db, chat, source, id, attempt);
  return ({ response, reasoning, text, completed, diagnostic }: ResponseCheckpoint) => {
    const result = (diagnostic ? failure : update).run({ id, chat, reasoning, response: JSON.stringify(response), completed: JSON.stringify(completed),
      ...(diagnostic && { diagnostic: JSON.stringify(diagnostic) }), ...(story && { text, updatedAt: new Date().toISOString() }) });
    if (completed && result.changes) finishEvent?.(response.usage);
  };
}

type Row = Omit<InspectorAttempt, 'id' | 'usage' | 'errorMessage' | 'requestAvailable' | 'resultError' | 'resultStatus' | 'attemptNumber' | 'summaryRange'> & {
  summaryLevel: number | null; firstTurn: number | null; lastTurn: number | null; attemptNumber: number | null;
  localStatus: NonNullable<InspectorAttempt['resultStatus']> | 'running' | 'failed' | 'cancelled';
  transportError: string | null; usage: string | null; errorMessage: string | null; requestAvailable: number;
};

// The stream's recorded facts take precedence even when recovery interrupted
// the owner before it could commit a local result. Older rows use their workflow evidence.
function providerStatus(column: string, root: string, legacy: string) {
  const fact = (field: string) => `json_extract(${column}, '${root}.${field}')`;
  return `CASE WHEN ${fact('responseReceived')}=1 THEN 'succeeded'
    WHEN ${fact('response.failure')} IS NOT NULL
      OR (${fact('responseReceived')}=0 AND ${fact('requestError')} IS NOT NULL) THEN 'failed'
    WHEN ${fact('response.streamDone')}=1 AND ${fact('response.finishReason')}='length' THEN 'succeeded'
    ELSE ${legacy} END`;
}

// Count and page on the narrow timestamp indexes. SQLite can otherwise scan
// whole request tables after ANALYZE, or parse each step via context_steps_job.
// An off-page selection can use the primary keys directly.
function historyKeys(mode: 'page' | 'selection') {
  const selected = mode === 'selection';
  const index = (name: string) => selected ? '' : `INDEXED BY ${name}`;
  return `SELECT 'generation' AS source, g.rowid AS sequence,
      COALESCE(json_extract(g.request, '$.recordedAt'), g.created_at) AS createdAt
    FROM generations g ${index('generation_request_history')} WHERE g.chat_id = @chatId
      ${selected ? "AND @source = 'generation' AND g.id = @requestId" : ''}
    UNION ALL
    SELECT 'memory', s.rowid, json_extract(s.data, '$.createdAt')
    FROM context_jobs j ${index('context_jobs_status')}
    ${selected ? 'JOIN' : 'CROSS JOIN'} context_steps s ${index('context_step_request_history')} ON s.job_id = j.id
    WHERE j.chat_id = @chatId AND json_type(s.data, '$.request') = 'object'
      ${selected ? "AND @source = 'memory' AND s.id = @requestId" : ''}
    UNION ALL
    SELECT 'guidance', a.rowid, json_extract(a.request, '$.recordedAt')
    FROM guidance_operations a ${index('guidance_request_history')}
    WHERE a.chat_id = @chatId AND a.request IS NOT NULL
      ${selected ? "AND @source = 'guidance' AND a.id = @requestId" : ''}`;
}

const pageKeys = historyKeys('page');
const historyOrder = 'ORDER BY createdAt DESC, source, sequence DESC';
// CROSS JOIN keeps the bounded set on the outside of the lookup loop, even
// when SQLite's statistics would favor scanning the payload table first.
// Rowids are local to a source and valid only within this SQLite snapshot.
const turnOrdinal = (id: string) => `(SELECT nullif(count(*), 0) FROM turns AS prior WHERE prior.chat_id = @chatId AND prior.position <=
    (SELECT target.position FROM turns AS target WHERE target.id = attempts.${id} AND target.chat_id = @chatId))`;
const descriptors = (keys: string) => `WITH picked AS MATERIALIZED (${keys}), attempts AS (
  SELECT p.source, g.id AS requestId, p.sequence, p.createdAt,
    g.turn_id AS turnId, NULL AS summaryLevel, NULL AS firstId, NULL AS lastId, NULL AS attemptNumber, CASE WHEN g.suggestion_session IS NOT NULL THEN 'impersonate'
      WHEN g.continuation_variant_id IS NOT NULL THEN 'continuation' ELSE g.kind END AS kind,
    ${providerStatus('g.request', '$', 'g.status')} AS status, g.request IS NOT NULL AS requestAvailable,
    COALESCE(g.usage, json_extract(g.request,'$.response.usage')) AS usage, g.error, g.error_message AS errorMessage, json_extract(g.request,'$.requestError') AS transportError,
    CASE WHEN g.status='succeeded' THEN 'saved' ELSE g.status END AS localStatus
    FROM picked p CROSS JOIN generations g ON p.source = 'generation' AND g.rowid = p.sequence
  UNION ALL
  SELECT p.source, s.id, p.sequence, p.createdAt, NULL, json_extract(s.data, '$.operation.level'),
    json_extract(s.data, '$.operation.turnIds[0]'), json_extract(s.data, '$.operation.turnIds[#-1]'), json_extract(s.data, '$.attemptNumber'),
    CASE WHEN json_type(s.data, '$.operation.repair') = 'object' THEN 'repair'
         WHEN json_extract(s.data, '$.operation.level') > 1 THEN 'promote' ELSE 'extract' END,
    ${providerStatus('s.data', '$.request', `COALESCE(json_extract(s.data, '$.requestStatus'), CASE
      WHEN json_extract(s.data, '$.status') IN ('saved', 'candidate', 'discarded') THEN 'succeeded'
      WHEN json_extract(s.data, '$.errorMessage.key') IN ('summary_rejection.placeholder_summary',
        'summary_rejection.refused_summary', 'summary_rejection.repetitive_summary',
        'errors.the_summary_did_not_reduce_the_assembled_input') THEN 'succeeded'
      ELSE json_extract(s.data, '$.status') END)`)},
    1, json_extract(s.data, '$.request.response.usage'), json_extract(s.data, '$.error'), json_extract(s.data, '$.errorMessage'), json_extract(s.data,'$.request.requestError'),
    CASE WHEN json_extract(s.data, '$.resultDeleted')=1 THEN 'removed'
      WHEN json_extract(s.data, '$.status')='candidate' THEN 'awaiting_review' ELSE json_extract(s.data, '$.status') END
    FROM picked p CROSS JOIN context_steps s ON p.source = 'memory' AND s.rowid = p.sequence
  UNION ALL
  SELECT p.source, a.id, p.sequence, p.createdAt, a.turn_id, NULL, NULL, NULL, NULL, 'guidance',
    ${providerStatus('a.request', '$', "CASE WHEN a.status IN ('updated','unchanged','stale') THEN 'succeeded' ELSE a.status END")},
    1, COALESCE(a.usage, json_extract(a.request,'$.response.usage')), json_extract(a.request, '$.requestError.fallback'), json_extract(a.request, '$.requestError'), NULL, a.status
    FROM picked p CROSS JOIN guidance_operations a ON p.source = 'guidance' AND a.rowid = p.sequence
)
SELECT source, requestId, createdAt, kind, status, requestAvailable, usage, error, errorMessage, transportError, localStatus,
  summaryLevel, attemptNumber, ${turnOrdinal('turnId')} AS turnOrdinal,
  ${turnOrdinal('firstId')} AS firstTurn, ${turnOrdinal('lastId')} AS lastTurn
  FROM attempts ${historyOrder}`;
const pageQuery = descriptors(`${pageKeys} ${historyOrder} LIMIT @limit OFFSET @offset`);
const selectionQuery = descriptors(historyKeys('selection'));

// Both the requested page and any selection outside it come from one snapshot.
// Request bodies are deliberately absent from the returned rows.
export function inspectorHistory(db: Database, chatId: string, input: { page: number; limit: number; selected?: string }): InspectorHistoryPage {
  return db.transaction(() => {
    const params = { chatId };
    const count = db.prepare(`SELECT count(*) FROM (${pageKeys})`).pluck().get(params) as number;
    const totalPages = Math.max(1, Math.ceil(count / input.limit));
    const page = Math.min(input.page, totalPages);
    const parse = ({ usage, errorMessage, requestAvailable, error, transportError, localStatus, summaryLevel, firstTurn, lastTurn, attemptNumber, ...row }: Row): InspectorAttempt => {
      const savedError = row.status === 'failed' ? transportError ?? errorMessage : errorMessage;
      const diagnostic = savedError ? JSON.parse(savedError) as InspectorAttempt['errorMessage'] : null;
      const resultError = row.status === 'succeeded' ? diagnostic ?? error : null;
      const resultStatus = localStatus === 'failed' ? 'rejected' : localStatus;
      return {
        ...row, id: inspectorKey(row.source, row.requestId), requestAvailable: Boolean(requestAvailable),
        resultStatus: row.status === 'succeeded' && resultStatus !== 'running' ? resultStatus : null,
        usage: usage ? JSON.parse(usage) as InspectorAttempt['usage'] : null,
        error: row.status === 'succeeded' ? null : diagnostic?.fallback ?? error,
        errorMessage: row.status === 'succeeded' ? null : diagnostic ?? (row.status === 'failed' && !error ? message('inspector.error_unavailable') : null),
        ...(resultError ? { resultError } : {}),
        ...(summaryLevel && firstTurn && lastTurn && firstTurn <= lastTurn
          ? { summaryRange: { level: summaryLevel, first: firstTurn, last: lastTurn } } : {}),
        ...(attemptNumber && attemptNumber > 1 && { attemptNumber }),
      };
    };
    const rows = db.prepare(pageQuery)
      .all({ ...params, limit: input.limit, offset: (page - 1) * input.limit }) as Row[];
    const items = rows.map(parse);
    if (!input.selected) return { items, page, totalPages };
    const separator = input.selected.indexOf(':');
    const onPage = items.find(item => item.id === input.selected);
    const selected = onPage ? undefined : db.prepare(selectionQuery)
      .get({ ...params, source: input.selected.slice(0, separator), requestId: input.selected.slice(separator + 1) }) as Row | undefined;
    return { items, page, totalPages, selected: onPage ?? (selected ? parse(selected) : null) };
  })();
}

// Only the selected payload is fetched. In particular, history and body reads
// must never materialize reasoning, which can be much larger than the excerpt.
function selectedRow(db: Database, chat: string, source: InspectorSource, id: string, field: 'request' | 'response' | 'reasoning') {
  const memory = source === 'memory';
  const story = source === 'generation';
  const table = memory ? 'context_steps s JOIN context_jobs j ON j.id=s.job_id' : story ? 'generations' : 'guidance_operations';
  const body = memory ? "json_extract(s.data,'$.request')" : 'request';
  const hasBody = memory ? "json_type(s.data,'$.request')='object'" : 'request IS NOT NULL';
  const scope = memory ? 'j.chat_id=? AND s.id=?' : 'chat_id=? AND id=?';
  const status = memory ? "json_extract(s.data,'$.status')" : 'status';
  const response = memory ? "json_extract(s.data,'$.request.response')" : "json_extract(request,'$.response')";
  const legacyText = story ? `CASE WHEN ${response} IS NULL THEN partial_text END` : 'NULL';
  const rejected = memory ? "json_extract(s.data,'$.rejectedText')" : 'NULL';
  const projection = field === 'reasoning' ? 'reasoning_text AS value' : field === 'request'
    ? `${body} AS value, ${rejected} AS text`
    : `${response} AS value, ${legacyText} AS text, reasoning_text <> '' AS reasoningAvailable`;
  return db.prepare(`SELECT ${projection} FROM ${table} WHERE ${scope} AND ${hasBody}
    ${field === 'request' ? '' : `AND ${status}<>'running'`}`).get(chat, id) as {
      value: string | null; text?: string | null; reasoningAvailable?: number;
    } | undefined;
}

export function inspectedRequest(db: Database, chat: string, source: InspectorSource, id: string): InspectorSavedRequest | null {
  const row = selectedRow(db, chat, source, id, 'request');
  return row?.value ? { request: JSON.parse(row.value) as RequestPreview, ...(row.text != null && { rejectedText: row.text }) } : null;
}

export function inspectedResponse(db: Database, chat: string, source: InspectorSource, id: string) {
  return selectedRow(db, chat, source, id, 'response');
}

export function inspectedReasoning(db: Database, chat: string, source: InspectorSource, id: string) {
  return selectedRow(db, chat, source, id, 'reasoning')?.value;
}
