import { useState } from 'react';
import type { RequestPreview } from '../../../shared/contracts';
import type { InspectorAttempt, InspectorResponse } from '../../../shared/request-history';
import { api } from '../../platform/api';
import { CopyText } from '../../ui/CopyText';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { ReadFailure } from '../../ui/InlineNotice';
import { formatMessage, locale, t, useLocale } from '../../localization/localization';
import { resultLabel, stateLabel } from '../../localization/localization-labels';
import { RejectedSummary } from '../../workspace/context/RejectedSummary';
import { useBranchReads } from '../../workspace/sync/retained-reads';
import { useRetainedRead } from '../../workspace/sync/useRetainedRead';

export function RequestResponse({ chatId, attempt, request, rejectedText, loading, readFailed }: {
  chatId: string; attempt: InspectorAttempt; request?: RequestPreview | null; rejectedText?: string; loading: boolean; readFailed: boolean;
}) {
  useLocale();
  const [reasoningOpen, setReasoningOpen] = useState(false);
  const reads = useBranchReads();
  const running = attempt.status === 'running';
  const requestPath = attempt.requestAvailable && !running
    ? `/chats/${chatId}/requests/${attempt.source}/${encodeURIComponent(attempt.requestId)}` : null;
  const path = requestPath ? `${requestPath}/response` : null;
  const read = useRetainedRead<InspectorResponse>(reads.responses, path, signal => path
    ? api<InspectorResponse>(path, 'GET', undefined, signal) : Promise.resolve({ reasoningAvailable: false }));
  const { reasoningAvailable, ...fields }: Partial<InspectorResponse> = read.value ?? {};
  const reasoningPath = reasoningOpen && reasoningAvailable && requestPath ? `${requestPath}/reasoning` : null;
  const reasoning = useRetainedRead(reads.reasoning, reasoningPath, async signal =>
    reasoningPath ? (await api<{ text: string }>(reasoningPath, 'GET', undefined, signal)).text : '',
  { fallback: 'reasoning.could_not_load_reasoning' });
  const response = read.value ? fields : undefined;
  const responsePending = loading || Boolean(path && !response && !read.error);
  const failed = attempt.status === 'failed' || Boolean(attempt.resultError);
  const partial = response?.finishReason === 'length' || attempt.status !== 'succeeded' &&
    (response?.finishReason !== 'stop' || response.streamDone === false || response.failure !== undefined);
  const { text, truncated, ...details } = response ?? {};
  const usage = attempt.usage ?? details.usage;
  const diagnostic = attempt.resultError ?? attempt.errorMessage ?? attempt.error;
  const diagnostics = {
    attemptId: attempt.requestId, source: attempt.source, status: attempt.status, resultStatus: attempt.resultStatus,
    ...(request && { model: request.body.model }),
    ...(diagnostic && { message: formatMessage(diagnostic) }), ...details,
    usage,
  };

  return <>
    {text !== undefined && <>
      <div className="inspector-section-heading">
        <h2>{t(partial ? 'inspector.partial_output' : 'inspector.model_output')}</h2>
        <CopyText text={() => text} label={t('inspector.copy_response')} manualLabel={t('inspector.copy_response_manually')} />
      </div>
      {truncated && <p className="small muted">{t('inspector.response_truncated')}</p>}
      <pre className="inspector-response-text">{text}</pre>
    </>}
    {read.error && <ReadFailure message={read.error} retry={read.retry} />}
    {text === undefined && (rejectedText !== undefined ? <RejectedSummary text={rejectedText} />
      : !readFailed && !read.error && <p className="inspector-empty" role="status">{t(
        running ? 'inspector.response_running' : responsePending ? 'inspector.loading_response' : 'inspector.no_response_text',
      )}</p>)}
    {reasoningAvailable && <details className="inspector-reasoning" onToggle={event => setReasoningOpen(event.currentTarget.open)}>
      <DisclosureSummary>{t('reasoning.reasoning')}</DisclosureSummary>
      {reasoningOpen && (reasoning.error ? <ReadFailure message={reasoning.error} retry={reasoning.retry} label={t('reasoning.retry')} />
        : reasoning.value === undefined ? <p className="inspector-notice small muted" role="status">{t('reasoning.loading_reasoning')}</p>
        : <pre className="inspector-response-text">{reasoning.value}</pre>)}
    </details>}
    {!running && !responsePending && !readFailed && <>
      <div className="inspector-section-heading">
        <h2 id="inspector-response-details-heading">{t(failed ? 'inspector.debug_details' : 'inspector.response_details')}</h2>
        {failed && <CopyText text={() => JSON.stringify(diagnostics, null, 2)} label={t('inspector.copy_debug')} manualLabel={t('inspector.copy_manually')} />}
      </div>
      <dl className="inspector-response-details" aria-labelledby="inspector-response-details-heading">
        <div><dt>{t('inspector.request_status')}</dt><dd>{attempt.requestAvailable ? stateLabel(attempt.status) : t('inspector.not_sent')}</dd></div>
        <div><dt>{t('inspector.result_status')}</dt><dd>{attempt.resultStatus ? resultLabel(attempt.resultStatus) : t('inspector.no_result')}</dd></div>
        {usage && <>
          <div><dt>{t('inspector.input_tokens')}</dt><dd>{usage.inputTokens.toLocaleString(locale())}</dd></div>
          <div><dt>{t('inspector.output_tokens')}</dt><dd>{usage.outputTokens.toLocaleString(locale())}</dd></div>
          <div><dt>{t('inspector.total_tokens')}</dt><dd>{usage.totalTokens.toLocaleString(locale())}</dd></div>
          {usage.cachedInputTokens !== undefined && <div><dt>{t('inspector.cached_input_tokens')}</dt><dd>{usage.cachedInputTokens.toLocaleString(locale())}</dd></div>}
          {usage.cacheWriteTokens !== undefined && <div><dt>{t('inspector.cache_write_tokens')}</dt><dd>{usage.cacheWriteTokens.toLocaleString(locale())}</dd></div>}
        </>}
        {details.httpStatus !== undefined && <div><dt>{t('inspector.http_status')}</dt><dd><code>{details.httpStatus}</code></dd></div>}
        {details.failure && <div><dt>{t('inspector.failure_code')}</dt><dd><code>{details.failure}</code></dd></div>}
        {details.providerCode && <div><dt>{t('inspector.provider_code')}</dt><dd><code>{details.providerCode}</code></dd></div>}
        {details.finishReason && <div><dt>{t('inspector.finish_reason')}</dt><dd><code>{details.finishReason}</code></dd></div>}
        {details.streamDone !== undefined && <div><dt>{t('inspector.stream_end')}</dt><dd>{t(details.streamDone ? 'inspector.stream_end_received' : 'inspector.stream_end_missing')}</dd></div>}
        {failed && <div className="inspector-attempt-id"><dt>{t('inspector.attempt_id')}</dt><dd><code>{attempt.requestId}</code></dd></div>}
      </dl>
      {!usage && <p className="small muted">{t('inspector.no_usage')}</p>}
    </>}
  </>;
}
