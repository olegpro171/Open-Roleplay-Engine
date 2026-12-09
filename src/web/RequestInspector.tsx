import { InlineNotice, ReadFailure } from './InlineNotice';
import { lazy, Suspense, useMemo, useRef, useState, type ReactNode } from 'react';
import type { RequestPreview } from '../shared/contracts';
import { useBranchReads } from './retained-reads';
import { useRetainedRead } from './useRetainedRead';
import { api } from './api';
import { CopyText } from './CopyText';
import { FadingLabel } from './Controls';
import { EditorTabs } from './EditorTabs';
import { Icon } from './Icon';
import { locale, t, useLocale, type MessageText } from './localization';
import { RequestHistoryPicker, attemptLabel } from './RequestHistoryPicker';
import { BudgetBreakdown, LoreInspection, RequestInputGauge, requestWarnings } from './PromptPeek';
import { RequestMessages } from './RequestMessages';
import { useRequestHistory } from './useRequestHistory';
import type { InspectorAttempt, InspectorSavedUtility } from '../shared/request-history';
import { RequestResponse } from './RequestResponse';
import { WarningMessages } from './WarningDialog';

const TextComparison = lazy(() => import('./TextComparison').then(module => ({ default: module.TextComparison })));
const views = [['messages', 'marker_picker.messages'], ['context', 'app.context'], ['request', 'inspector.request']] as const;
const responseView = ['response', 'inspector.response'] as const;
const utilityViews = [...views, responseView] as const;
const savedViews = [...utilityViews, ['compare', 'inspector.compare']] as const;
export type InspectorView = typeof savedViews[number][0];

function useSavedRequest(chatId: string, attempt: InspectorAttempt | null) {
  const path = attempt?.requestAvailable ? attempt.source === 'generation'
    ? `/chats/${chatId}/generations/${encodeURIComponent(attempt.requestId)}/request`
    : `/chats/${chatId}/requests/${attempt.source}/${encodeURIComponent(attempt.requestId)}`
    : null;
  const isGeneration = attempt?.source === 'generation';
  const cache = useBranchReads().requests;
  const key = path && JSON.stringify([path, attempt?.status, attempt?.resultError]);
  const read = useRetainedRead(cache, key, async signal => {
    if (!path) return null;
    if (!isGeneration) return api<InspectorSavedUtility>(path, 'GET', undefined, signal);
    const request = await api<RequestPreview | null>(path, 'GET', undefined, signal);
    return request ? { request } : null;
  }, { retain: attempt?.status !== 'running' });
  return { result: read.value !== undefined || read.error ? { saved: read.value, error: read.error } : null, retry: read.retry };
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

function RequestParameters({ request }: { request: RequestPreview }) {
  useLocale();
  const { messages, ...parameters } = request.body;
  return <>
    <h2>{t('app.endpoint')}</h2>
    <code className="inspector-endpoint">{request.endpoint}</code>
    <div className="inspector-section-heading">
      <h2 id="inspector-parameters-heading">{t('prompt_peek.effective_request_parameters')}</h2>
      <CopyText text={() => JSON.stringify(request.body, null, 2)} label={t('inspector.copy_request_json')} manualLabel={t('inspector.copy_manually')} />
    </div>
    <dl className="inspector-parameters" aria-labelledby="inspector-parameters-heading">
      {Object.entries(parameters).map(([name, value]) => <div key={name}>
        <dt><code>{name}</code></dt><dd><code>{JSON.stringify(value, null, 2)}</code></dd>
      </div>)}
    </dl>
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
  view: InspectorView | null; setView: (view: InspectorView | null) => void;
  live: RequestPreview | null; liveError: MessageText; hasConnection: boolean; retryLive: () => void; openSettings: () => void;
  liveWarnings: MessageText[]; budgetNotice: ReactNode;
};

export function RequestInspector({ chatId, historyChange, selectedId, select, view, setView, live, liveError, hasConnection, retryLive, openSettings, liveWarnings, budgetNotice }: InspectorProps) {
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
  const failed = selected?.status === 'failed' || Boolean(selected?.resultError);
  const defaultView = failed || selected && selected.status !== 'running' && !selected.requestAvailable ? 'response' : 'messages';
  const requestedView = view ?? defaultView;
  const active = requestedView === 'compare' && !canCompare || requestedView === 'response' && !historical ? 'messages' : requestedView;
  const tabs = request ? canCompare ? savedViews : historical ? utilityViews : views
    : selected && active === 'response' ? [responseView] : [];
  const diagnostic = selected?.resultError ?? selected?.errorMessage ?? selected?.error;
  const liveStatus = hasConnection && liveError
    ? <ReadFailure message={liveError} retry={retryLive} label={t('app.retry_preview')} />
    : <div className="inspector-notice" role="status">
      <p>{t(hasConnection ? 'app.counting_current_input' : 'app.select_a_connection_to_inspect_input')}</p>
      {!hasConnection && <button className="secondary" type="button" onClick={openSettings}>{t('app.chat_settings')}</button>}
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
      select={id => {
        const choice = history.items.find(item => item.id === id);
        if (choice?.status === 'failed' || choice?.resultError || choice && !choice.requestAvailable) setView(null);
        select(id);
        setPickerOpen(false);
      }} />}
    {!pickerOpen && history.error && <ReadFailure message={history.error} retry={history.retry} />}
    {diagnostic && <InlineNotice role="status" tone={failed ? 'error' : 'neutral'}
      title={t(selected?.resultError ? 'inspector.result_rejected' : failed ? 'inspector.request_failed' : 'notice.saved_outcome')}
      message={diagnostic} />}
    {request && <div className="inspector-overview">
      <div className="inspector-identity"><span className="eyebrow">{t(historical ? 'inspector.saved' : 'inspector.preview')}</span>
        <strong>{request.body.model}</strong><span className="small muted">{t('transcript_import.messages', { count: request.body.messages.length })}</span></div>
      <div className="inspector-budget"><RequestInputGauge budget={request.budget} />{!historical && budgetNotice}</div>
    </div>}
    <WarningMessages key={selectedId} messages={[...(historical ? [] : liveWarnings), ...requestWarnings(request)]} />
    {!historical && !live && liveStatus}
    {historical && !request && (saved.result?.error
      ? <ReadFailure key={selectedId} message={saved.result.error} retry={saved.retry} />
      : (active !== 'response' || !selected?.requestAvailable) && (selected || !history.error) && <p className="inspector-notice" role="status">{savedStatus}</p>)}
    {tabs.length > 0 && <>
      <EditorTabs id="request-view" label={t('app.request_inspector')} tabs={tabs} active={active} select={setView} className="tabs library-editor-tabs inspector-tabs" />
      <div key={selectedId} id={`request-view-${active}-panel`} role="tabpanel" aria-labelledby={`request-view-${active}-tab`} className="inspector-view">
        {request && <RequestMessages request={request} visible={active === 'messages'} scrollPanel={scrollPanel} />}
        {request && active === 'context' && <RequestContext request={request} historical={historical} utility={utility} />}
        {request && active === 'request' && <RequestParameters request={request} />}
        {active === 'response' && selected && <RequestResponse chatId={chatId} attempt={selected} request={request}
          rejectedText={saved.result?.saved?.rejectedText} loading={selected.requestAvailable && !saved.result}
          readFailed={Boolean(saved.result?.error)} />}
        {request && active === 'compare' && <>
          <h2>{t('inspector.compare_bodies')}</h2>
          <p className="small muted">{t('inspector.compare_help')}</p>
          {live ? <CompareBodies saved={request} live={live} /> : liveStatus}
        </>}
      </div>
    </>}
  </section>;
}
