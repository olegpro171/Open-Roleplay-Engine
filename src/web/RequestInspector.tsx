import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { RequestPreview } from '../shared/contracts';
import { api, datasetChanged } from './api';
import { CopyText } from './CopyText';
import { FadingLabel } from './Controls';
import { DisclosureSummary } from './DisclosureSummary';
import { EditorTabs } from './EditorTabs';
import { Icon } from './Icon';
import { errorText, formatMessage, locale, t, useLocale, type MessageText } from './localization';
import { RequestHistoryPicker, attemptLabel } from './RequestHistoryPicker';
import { BudgetBreakdown, LoreInspection, RequestInputGauge, requestWarnings } from './PromptPeek';
import { RequestMessages } from './RequestMessages';
import { useRequestHistory } from './useRequestHistory';
import type { InspectorAttempt, InspectorSavedUtility } from '../shared/request-history';
import { RejectedSummary } from './RejectedSummary';
import { WarningMessages } from './WarningDialog';

const TextComparison = lazy(() => import('./TextComparison').then(module => ({ default: module.TextComparison })));
const views = [['messages', 'marker_picker.messages'], ['context', 'app.context'], ['body', 'inspector.payload']] as const;
const savedViews = [...views, ['compare', 'inspector.compare']] as const;
export type InspectorView = typeof savedViews[number][0];

function useSavedRequest(chatId: string, attempt: InspectorAttempt | null) {
  const [retry, setRetry] = useState(0);
  const id = attempt?.id;
  const path = attempt?.requestAvailable ? attempt.source === 'generation'
    ? `/chats/${chatId}/generations/${encodeURIComponent(attempt.requestId)}/request`
    : `/chats/${chatId}/requests/${attempt.source}/${encodeURIComponent(attempt.requestId)}`
    : null;
  const isGeneration = attempt?.source === 'generation';
  const [result, setResult] = useState<{ chatId: string; id: string; retry: number; saved: InspectorSavedUtility | null; error?: MessageText } | null>(null);
  useEffect(() => {
    if (!path || !id) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && !datasetChanged();
    const load = isGeneration ? api<RequestPreview | null>(path, 'GET', undefined, controller.signal).then(request => request ? { request } : null)
      : api<InspectorSavedUtility>(path, 'GET', undefined, controller.signal);
    void load.then(saved => { if (current()) setResult({ chatId, id, retry, saved }); })
      .catch(cause => { if (current()) setResult({ chatId, id, retry, saved: null, error: errorText(cause) }); });
    return () => controller.abort();
  }, [chatId, id, path, isGeneration, retry]);
  return { result: path && result?.chatId === chatId && result.id === id && result.retry === retry ? result : null, retry: () => setRetry(value => value + 1) };
}

function RequestContext({ request, historical, utility }: { request: RequestPreview; historical: boolean; utility: boolean }) {
  useLocale();
  return <>
    <h2>{t('inspector.allocation')}</h2>
    <p className="small muted">{t('app.reserved_output_model_window', { value: request.budget.reservedOutputTokens.toLocaleString(locale()), value2: request.budget.contextWindow.toLocaleString(locale()) })}</p>
    {request.layout?.length ? <BudgetBreakdown request={request} /> : <p className="small muted">{t('inspector.no_source_allocation')}</p>}
    {!utility && <><h2>{t('prompt_peek.resolved_lore')}</h2>
      <LoreInspection request={request} historical={historical} /></>}
  </>;
}

function RequestPayload({ request }: { request: RequestPreview }) {
  useLocale();
  const body = useMemo(() => JSON.stringify(request.body, null, 2), [request.body]);
  const parameters = useMemo(() => {
    const { messages, ...parameters } = request.body;
    return JSON.stringify(parameters, null, 2);
  }, [request.body]);
  return <>
    <h2>{t('app.endpoint')}</h2>
    <code className="inspector-endpoint">{request.endpoint}</code>
    <details className="inspector-sources">
      <DisclosureSummary>{t('prompt_peek.effective_request_parameters')}</DisclosureSummary>
      <pre>{parameters}</pre>
    </details>
    <div className="inspector-section-heading"><h2>{t('app.request_body')}</h2>
      <CopyText text={() => body} label={t('inspector.copy_json')} manualLabel={t('inspector.copy_manually')} />
    </div>
    <pre className="inspector-json" data-testid="request-body">{body}</pre>
  </>;
}

function CompareBodies({ saved, live }: { saved: RequestPreview; live: RequestPreview }) {
  useLocale();
  const original = useMemo(() => JSON.stringify(saved.body, null, 2), [saved.body]);
  const next = useMemo(() => JSON.stringify(live.body, null, 2), [live.body]);
  return <Suspense fallback={<p role="status">{t('inspector.loading_compare')}</p>}>
    <TextComparison initiallyCollapsed original={original} value={next}
      originalLabel={t('inspector.saved')} modifiedLabel={t('app.current_request')} />
  </Suspense>;
}

type InspectorProps = {
  chatId: string; historyChange: string; selectedId: string; select: (id: string) => void;
  view: InspectorView; setView: (view: InspectorView) => void;
  live: RequestPreview | null; liveError: MessageText; hasConnection: boolean; retryLive: () => void; openSettings: () => void;
  liveWarnings: MessageText[]; warningActions: (close: () => void) => ReactNode;
};

export function RequestInspector({ chatId, historyChange, selectedId, select, view, setView, live, liveError, hasConnection, retryLive, openSettings, liveWarnings, warningActions }: InspectorProps) {
  useLocale();
  const history = useRequestHistory(chatId, historyChange, selectedId);
  const scrollPanel = useRef<HTMLElement>(null);
  const selected = history.items.find(item => item.id === selectedId) ?? (history.selected?.id === selectedId ? history.selected : null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const saved = useSavedRequest(chatId, selected);
  const historical = Boolean(selectedId);
  const request = historical ? saved.result?.saved?.request : live;
  const canCompare = selected?.source === 'generation';
  const utility = historical && !canCompare;
  const active = !canCompare && view === 'compare' ? 'messages' : view;
  const liveStatus = <div className="inspector-notice" role="status">
    <p>{formatMessage(liveError) || t(hasConnection ? 'app.counting_current_input' : 'app.select_a_connection_to_inspect_input')}</p>
    {!hasConnection && <button className="secondary" type="button" onClick={openSettings}>{t('app.chat_settings')}</button>}
    {hasConnection && liveError && <button className="secondary" type="button" onClick={retryLive}>{t('app.retry_preview')}</button>}
  </div>;
  let savedStatus: MessageText = t('inspector.loading_saved');
  if (history.missingSelected) savedStatus = t('errors.saved_response_request_not_found');
  else if (selected && !selected.requestAvailable || saved.result) savedStatus = t('inspector.no_body');
  const selectedLabel = selected ? attemptLabel(selected) : t(historical ? 'inspector.saved' : 'app.current_request');
  return <section ref={scrollPanel} className="document-panel chat-panel request-inspector" aria-label={t('app.request_inspector')}>
    <h1>{t('app.request_inspector')}</h1>
    <label className="inspector-source">{t('app.inspect_request')}<button type="button" className="select-trigger" aria-label={t('app.inspect_request')}
        aria-description={selectedLabel} aria-haspopup="dialog" aria-expanded={pickerOpen} onClick={() => setPickerOpen(true)}>
        <FadingLabel className="select-label" label={selectedLabel} /><Icon name="ArrowShortBottom" />
      </button></label>
    {pickerOpen && <RequestHistoryPicker history={history} selectedId={selectedId} close={() => setPickerOpen(false)}
      select={id => { select(id); setPickerOpen(false); }} />}
    {!pickerOpen && history.error && <div role="alert" className="inspector-notice">{formatMessage(history.error)} <button type="button" className="secondary" onClick={history.retry}>{t('app.retry_loading')}</button></div>}
    {(selected?.errorMessage || selected?.error) && <p className="inspector-notice" role="status">{formatMessage(selected.errorMessage ?? selected.error)}</p>}
    {request && <div className="inspector-overview">
      <div className="inspector-identity"><span className="eyebrow">{t(historical ? 'inspector.saved' : 'inspector.preview')}</span>
        <strong>{request.body.model}</strong><span className="small muted">{t('transcript_import.messages', { count: request.body.messages.length })}</span></div>
      <div className="inspector-budget"><RequestInputGauge budget={request.budget} /></div>
    </div>}
    {saved.result?.saved?.rejectedText !== undefined && <RejectedSummary text={saved.result.saved.rejectedText} />}
    {selected && <p className="small muted inspector-usage">{selected.usage ? t('app.provider_reported_input_output_tokens', {
      value: selected.usage.inputTokens.toLocaleString(locale()), value2: selected.usage.outputTokens.toLocaleString(locale()),
    }) : t('inspector.no_usage')}</p>}
    <WarningMessages key={selectedId} messages={[...(historical ? [] : liveWarnings), ...requestWarnings(request)]} actions={historical ? undefined : warningActions} />
    {!historical && !live && liveStatus}
    {historical && !request && (saved.result?.error
      ? <div role="alert" className="inspector-notice">{formatMessage(saved.result.error)} <button type="button" className="secondary" onClick={saved.retry}>{t('app.retry_loading')}</button></div>
      : (selected || !history.error) && <p className="inspector-notice" role="status">{savedStatus}</p>)}
    {request && <>
      <EditorTabs id="request-view" label={t('app.request_inspector')} tabs={canCompare ? savedViews : views} active={active} select={setView} className="tabs library-editor-tabs inspector-tabs" />
      <div key={selectedId} id={`request-view-${active}-panel`} role="tabpanel" aria-labelledby={`request-view-${active}-tab`} className="inspector-view">
        <RequestMessages request={request} visible={active === 'messages'} scrollPanel={scrollPanel} />
        {active === 'context' && <RequestContext request={request} historical={historical} utility={utility} />}
        {active === 'body' && <RequestPayload request={request} />}
        {active === 'compare' && <>
          <h2>{t('inspector.compare_bodies')}</h2>
          <p className="small muted">{t('inspector.compare_help')}</p>
          {live ? <CompareBodies saved={request} live={live} /> : liveStatus}
        </>}
      </div>
    </>}
  </section>;
}
