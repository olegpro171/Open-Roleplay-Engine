import { RequestSourcePicker, attemptLabel } from './RequestHistoryPicker';
import { useRequestSource } from './useRequestHistory';
import { CompareRequests } from './CompareRequests';
import { requestParameters, requestWireBody } from '../../../shared/chatgpt';
import { InlineNotice, ReadFailure } from '../../ui/InlineNotice';
import { useRef, type ReactNode } from 'react';
import type { RequestPreview, TokenUsage } from '../../../shared/contracts';
import { CacheForecastPanel } from '../../workspace/context/CacheForecastPanel';
import { CopyText } from '../../ui/CopyText';
import { EditorTabs } from '../../ui/editors/EditorTabs';
import { locale, t, useLocale, type MessageText } from '../../localization/localization';
import { BudgetBreakdown, RequestInputGauge, requestWarnings } from '../../workspace/context/PromptPeek';
import { LoreInspection, LoreTokenTotal } from '../../workspace/context/LoreInspection';
import { RequestMessages } from './RequestMessages';
import { RequestResponse } from './RequestResponse';
import { WarningMessages } from '../../ui/dialogs/WarningDialog';

const views = [['messages', 'marker_picker.messages'], ['context', 'app.context'], ['request', 'inspector.request']] as const;
const responseView = ['response', 'inspector.response'] as const;
const savedViews = [...views, responseView, ['compare', 'inspector.compare']] as const;
export type InspectorView = typeof savedViews[number][0];

function RequestContext({ request, historical, utility, usage }: { request: RequestPreview; historical: boolean; utility: boolean; usage?: TokenUsage | null }) {
  useLocale();
  return <>
    {request.cacheForecast && <CacheForecastPanel forecast={request.cacheForecast} view={historical ? 'history' : 'preview'} usage={usage} />}
    <h2>{t('inspector.allocation')}</h2>
    <p className="small muted">{request.chatgptAccountId
      ? t('chatgpt.window', { tokens: request.budget.contextWindow.toLocaleString(locale()) })
      : t('app.reserved_output_model_window', { value: request.budget.reservedOutputTokens.toLocaleString(locale()), value2: request.budget.contextWindow.toLocaleString(locale()) })}</p>
    {request.layout?.length ? <BudgetBreakdown request={request} /> : <p className="small muted">{t('inspector.no_source_allocation')}</p>}
    {!utility && <>
      <div className="inspector-section-heading">
        <h2>{t('prompt_peek.resolved_lore')}</h2>
        {request.lore && <LoreTokenTotal tokens={request.lore.tokens} />}
      </div>
      <LoreInspection lore={request.lore} historical={historical} />
    </>}
  </>;
}

function RequestParameters({ request }: { request: RequestPreview }) {
  useLocale();
  const parameters = requestParameters(request);
  return <>
    <h2>{t('app.endpoint')}</h2>
    <code className="inspector-endpoint">{request.endpoint}</code>
    <div className="inspector-section-heading">
      <h2 id="inspector-parameters-heading">{t('prompt_peek.effective_request_parameters')}</h2>
      <CopyText text={() => JSON.stringify(requestWireBody(request), null, 2)} label={t('inspector.copy_request_json')} manualLabel={t('inspector.copy_manually')} />
    </div>
    <dl className="inspector-parameters" aria-labelledby="inspector-parameters-heading">
      {Object.entries(parameters).map(([name, value]) => <div key={name}>
        <dt><code>{name}</code></dt><dd><code>{JSON.stringify(value, null, 2)}</code></dd>
      </div>)}
    </dl>
  </>;
}

type InspectorProps = {
  chatId: string; historyChange: string; selectedId: string; select: (id: string) => void;
  view: InspectorView | null; setView: (view: InspectorView | null) => void;
  estimateTitle: string; live: RequestPreview | null; liveError: MessageText; hasConnection: boolean; retryLive: () => void; openSettings: () => void;
  liveWarnings: MessageText[]; budgetNotice: ReactNode;
};

export function RequestInspector({ chatId, historyChange, selectedId, select, view, setView, estimateTitle, live, liveError, hasConnection, retryLive, openSettings, liveWarnings, budgetNotice }: InspectorProps) {
  useLocale();
  const { history, selected, saved } = useRequestSource(chatId, historyChange, selectedId);
  const scrollPanel = useRef<HTMLElement>(null);
  const historical = Boolean(selectedId);
  const request = historical ? saved.result?.saved?.request : live;
  const canCompare = Boolean(selected?.requestAvailable);
  const utility = historical && selected?.source !== 'generation';
  const failed = selected?.status === 'failed' || Boolean(selected?.resultError);
  const defaultView = failed || selected && selected.status !== 'running' && !selected.requestAvailable ? 'response' : 'messages';
  const requestedView = view ?? defaultView;
  const active = requestedView === 'compare' && !canCompare || requestedView === 'response' && !historical ? 'messages' : requestedView;
  const tabs = request ? historical ? savedViews : views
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
    <RequestSourcePicker history={history} selectedId={selectedId} label={selectedLabel} select={id => {
      const choice = history.items.find(item => item.id === id);
      if (choice?.status === 'failed' || choice?.resultError || choice && !choice.requestAvailable) setView(null);
      select(id);
    }} />
    {diagnostic && <InlineNotice role="status" tone={failed ? 'error' : 'neutral'}
      title={t(selected?.resultError ? 'inspector.result_rejected' : failed ? 'inspector.request_failed' : 'notice.saved_outcome')}
      message={diagnostic} />}
    {request && <div className="inspector-overview">
      <div className="inspector-identity"><span className="eyebrow">{t(historical ? 'inspector.saved' : 'inspector.preview')}</span>
        <strong>{request.body.model}</strong><span className="small muted">{t('transcript_import.messages', { count: request.body.messages.length })}</span></div>
      <div className="inspector-budget">{!historical && <span className="estimate-purpose">{estimateTitle}</span>}<RequestInputGauge budget={request.budget} />{!historical && budgetNotice}</div>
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
        {request && active === 'context' && <RequestContext request={request} historical={historical} utility={utility} usage={selected?.usage} />}
        {request && active === 'request' && <RequestParameters request={request} />}
        {active === 'response' && selected && <RequestResponse chatId={chatId} attempt={selected} request={request}
          rejectedText={saved.result?.saved?.rejectedText} loading={selected.requestAvailable && !saved.result}
          readFailed={Boolean(saved.result?.error)} />}
        {request && active === 'compare' && <CompareRequests chatId={chatId} change={historyChange} from={selectedId}
          request={request} live={live} liveStatus={liveStatus} />}
      </div>
    </>}
  </section>;
}
