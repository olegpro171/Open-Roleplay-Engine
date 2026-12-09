import { useState } from 'react';
import type { RequestPreview } from '../shared/contracts';
import type { InspectorAttempt, InspectorStoryResponse } from '../shared/request-history';
import { api } from './api';
import { CopyText } from './CopyText';
import { DisclosureSummary } from './DisclosureSummary';
import { ReadFailure } from './InlineNotice';
import { formatMessage, locale, t, useLocale } from './localization';
import { stateLabel } from './localization-labels';
import { RejectedSummary } from './RejectedSummary';
import { useBranchReads } from './retained-reads';
import { useRetainedRead } from './useRetainedRead';

export function RequestResponse({ chatId, attempt, request, rejectedText, loading, readFailed }: {
  chatId: string; attempt: InspectorAttempt; request?: RequestPreview | null; rejectedText?: string; loading: boolean; readFailed: boolean;
}) {
  useLocale();
  const [reasoningOpen, setReasoningOpen] = useState(false);
  const reads = useBranchReads();
  const recorded = request?.response;
  const running = attempt.status === 'running';
  const generationPath = request && attempt.source === 'generation' && !running
    ? `/chats/${chatId}/generations/${encodeURIComponent(attempt.requestId)}` : null;
  const path = generationPath ? `${generationPath}/response` : null;
  const read = useRetainedRead<InspectorStoryResponse>(reads.responses, path, signal => path
    ? api<InspectorStoryResponse>(path, 'GET', undefined, signal) : Promise.resolve({ reasoningAvailable: false }));
  const { reasoningAvailable, ...storyResponse }: Partial<InspectorStoryResponse> = read.value ?? {};
  const reasoningPath = reasoningOpen && reasoningAvailable && generationPath ? `${generationPath}/reasoning` : null;
  const reasoning = useRetainedRead(reads.reasoning, reasoningPath, async signal =>
    reasoningPath ? (await api<{ text: string }>(reasoningPath, 'GET', undefined, signal)).text : '',
  { fallback: 'reasoning.could_not_load_reasoning' });
  const response = recorded ?? (read.value ? storyResponse : undefined);
  const responsePending = loading || Boolean(path && !response && !read.error);
  const failed = attempt.status === 'failed' || Boolean(attempt.resultError);
  const partial = attempt.status !== 'succeeded' &&
    (response?.finishReason !== 'stop' || response.streamDone === false || response.failure !== undefined);
  const { text, truncated, ...details } = response ?? {};
  const usage = attempt.usage ?? details.usage;
  const diagnostic = attempt.resultError ?? attempt.errorMessage ?? attempt.error;
  const diagnostics = {
    attemptId: attempt.requestId, source: attempt.source, status: attempt.status,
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
        <div><dt>{t('inspector.request_status')}</dt><dd>{stateLabel(attempt.status)}</dd></div>
        {usage && <>
          <div><dt>{t('inspector.input_tokens')}</dt><dd>{usage.inputTokens.toLocaleString(locale())}</dd></div>
          <div><dt>{t('inspector.output_tokens')}</dt><dd>{usage.outputTokens.toLocaleString(locale())}</dd></div>
          <div><dt>{t('inspector.total_tokens')}</dt><dd>{usage.totalTokens.toLocaleString(locale())}</dd></div>
          {usage.cachedInputTokens !== undefined && <div><dt>{t('inspector.cached_input_tokens')}</dt><dd>{usage.cachedInputTokens.toLocaleString(locale())}</dd></div>}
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
