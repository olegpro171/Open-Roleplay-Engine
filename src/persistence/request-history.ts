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

type Row = Omit<InspectorAttempt, 'id' | 'usage' | 'errorMessage' | 'requestAvailable' | 'resultError' | 'resultStatus'> & {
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

const candidates = `WITH attempts AS (
  SELECT 'generation' AS source, g.id AS requestId, g.rowid AS sequence, COALESCE(json_extract(g.request, '$.recordedAt'), g.created_at) AS createdAt,
    g.turn_id AS turnId, CASE WHEN g.suggestion_session IS NOT NULL THEN 'impersonate'
      WHEN g.continuation_variant_id IS NOT NULL THEN 'continuation' ELSE g.kind END AS kind,
    ${providerStatus('g.request', '$', 'g.status')} AS status, g.request IS NOT NULL AS requestAvailable,
    COALESCE(g.usage, json_extract(g.request,'$.response.usage')) AS usage, g.error, g.error_message AS errorMessage, json_extract(g.request,'$.requestError') AS transportError,
    CASE WHEN g.status='succeeded' THEN 'saved' ELSE g.status END AS localStatus
    FROM generations g WHERE g.chat_id = @chatId
  UNION ALL
  SELECT 'memory', s.id, s.rowid, json_extract(s.data, '$.createdAt'), NULL,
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
    FROM context_jobs j JOIN context_steps s ON s.job_id = j.id
    WHERE j.chat_id = @chatId AND json_type(s.data, '$.request') = 'object'
  UNION ALL
  SELECT 'guidance', a.id, a.rowid, json_extract(a.request, '$.recordedAt'), a.turn_id, 'guidance',
    ${providerStatus('a.request', '$', "CASE WHEN a.status IN ('updated','unchanged','stale') THEN 'succeeded' ELSE a.status END")},
    1, COALESCE(a.usage, json_extract(a.request,'$.response.usage')), json_extract(a.request, '$.requestError.fallback'), json_extract(a.request, '$.requestError'), NULL, a.status
    FROM guidance_operations a WHERE a.chat_id = @chatId AND a.request IS NOT NULL
)`;
const descriptor = `SELECT source, requestId, createdAt, kind, status, requestAvailable, usage, error, errorMessage, transportError, localStatus,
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
    const parse = ({ usage, errorMessage, requestAvailable, error, transportError, localStatus, ...row }: Row): InspectorAttempt => {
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
