import { useNumberDraft } from '../../../ui/controls/NumberInput';
import { sameDraftValue } from '../../../ui/editors/same-draft-value';
import { RecordEditorForm, type RecordEditorProps } from '../RecordEditorForm';
import { ConnectionFields, type ConnectionTab } from './ConnectionFields';
import { ConnectionTools } from './ConnectionTools';
import { connectionFromDraft, defaultConnection } from './connection-form';
import { chatGPTEndpoint, reasoningReport } from '../../../../shared/chatgpt';
import { useChatGPTAccounts } from './ChatGPTAccounts';
import { providerBaseUrl } from '../../../../shared/provider-endpoint';
import { useCallback, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { outputFitsContextWindow, type ConnectionRecord, type DiscoveredModel } from '../../../../shared/contracts';
import { ConnectionFieldError, connectionParameterDraft, recoverConnectionParameters, type ConnectionField, type ConnectionParameterDraft } from './connection-parameter-draft';
import { parsePricing, pricingDraft } from './connection-pricing-draft';
import { revealFieldDisclosures } from '../../../ui/editors/LibraryEditorFields';
import type { DraftOf } from '../library-draft';

type Props = RecordEditorProps<'connections'> & { desktop: boolean };
type ContextWindowSource = DraftOf<'connections'>['contextWindowSource'];

export function ConnectionEditor(props: Props) {
  const { desktop, initial, recovered, currentRevision, busy } = props;
  const [connection, setConnection] = useState(recovered?.data ?? initial.data);
  const baselineWindow = initial.data.contextWindow;
  const [windowSource, setWindowSource] = useState<ContextWindowSource>(() => {
    if (!recovered) return undefined;
    if (recovered.contextWindowSource) return recovered.contextWindowSource;
    if (recovered.data.contextWindow !== baselineWindow || recovered.numbers?.contextWindow !== undefined) return 'manual';
  });
  const [key, setKey] = useState('');
  const [removeKey, setRemoveKey] = useState(recovered?.removeKey ?? false);
  const [baselineParameters] = useState(() => connectionParameterDraft(initial.data.customParameters));
  const [parameters, setParameters] = useState(() => recovered
    ? recoverConnectionParameters(recovered.data.customParameters, recovered) : baselineParameters);
  const [baselinePricing] = useState(() => pricingDraft(initial.data.pricing));
  const [prices, setPrices] = useState(() => recovered
    ? recovered.pricingDraft ?? pricingDraft(recovered.data.pricing) : baselinePricing);
  const numberDraft = useNumberDraft(recovered?.numbers);
  const [connectionTab, setConnectionTab] = useState<ConnectionTab>(initial.view?.kind === 'connections' ? initial.view.tab : 'settings');
  const outputConflict = numberDraft.values.contextWindow === undefined && numberDraft.values.maxOutputTokens === undefined
    && !outputFitsContextWindow(connection);
  const savedKeyEndpointChanged = Boolean(initial.hasApiKey && providerBaseUrl(connection.endpoint) !== providerBaseUrl(initial.data.endpoint));
  const chatgpt = connection.chatgptAccountId !== undefined;
  const keyOmitted = !chatgpt && !removeKey && key !== '';
  const draft = useMemo<DraftOf<'connections'>>(() => ({
    id: initial.id, revision: initial.revision, numbers: numberDraft.values, kind: 'connections', returnTo: initial.returnTo,
    data: { ...connection, pricing: undefined }, ...parameters, pricingDraft: prices, removeKey, keyOmitted, contextWindowSource: windowSource,
  }), [initial.id, initial.revision, initial.returnTo, connection, parameters, prices, removeKey, keyOmitted, numberDraft.values, windowSource]);
  const dataChanged = useMemo(() => connection !== initial.data && !sameDraftValue(connection, initial.data), [connection, initial.data]);
  const dirty = dataChanged || !sameDraftValue(parameters, baselineParameters) || !sameDraftValue(prices, baselinePricing)
    || removeKey || key !== '' || numberDraft.dirty;
  const [fieldError, setFieldError] = useState<ConnectionFieldError>();
  const stale = initial.revision !== currentRevision;

  const rememberModelWindow = useCallback((endpoint: string, model: DiscoveredModel) => {
    setConnection(current => {
      if (current.endpoint !== endpoint || current.model !== model.id) return current;
      const report = reasoningReport(current.chatgptAccountId, model);
      if (current.modelWindowReport?.tokens === model.contextWindow && sameDraftValue(current.reasoningReport, report)) return current;
      return { ...current, reasoningReport: report, modelWindowReport: model.contextWindow === undefined ? undefined
        : { endpoint, model: model.id, tokens: model.contextWindow } };
    });
  }, []);
  function clearFieldError(field: ConnectionField) {
    setFieldError(current => current?.field === field ? undefined : current);
  }
  function revealFieldError(form: HTMLFormElement, error: ConnectionFieldError) {
    const { field } = error;
    flushSync(() => {
      if (field === 'model' || field === 'apiKey' || field === 'endpoint' || field.startsWith('price.')) setConnectionTab('settings');
      else if (field !== 'name') setConnectionTab('parameters');
      setFieldError(field === 'customParameters' ? undefined : error);
    });
    const control = field === 'reasoning_effort' ? form.querySelector<HTMLButtonElement>('[data-reasoning-effort] [role="combobox"]')
      : field === 'customParameters' ? form.querySelector<HTMLButtonElement>('.connection-json-error')
      : form.elements.namedItem(field);
    if (!(control instanceof HTMLElement)) return;
    revealFieldDisclosures(control);
    if (field === 'customParameters') control.click();
    else control.focus();
  }
  const draftApiKey = chatgpt ? undefined : removeKey ? '' : key || undefined;
  // Keep each provider's unsaved controls separate while choosing a new Connection type.
  const alternate = useRef<{ data: ConnectionRecord; parameters: ConnectionParameterDraft; prices: ReturnType<typeof pricingDraft>;
    windowSource: ContextWindowSource; numbers: Record<string, string> }>(undefined);
  function switchProvider(usePlan: boolean) {
    if (initial.id || usePlan === chatgpt) return;
    const next = alternate.current;
    alternate.current = { data: connection, parameters, prices, numbers: numberDraft.values, windowSource };
    const defaults = usePlan ? { ...defaultConnection, endpoint: chatGPTEndpoint, chatgptAccountId: '', maxOutputTokens: 0 } : defaultConnection;
    setConnection({ ...(next?.data ?? defaults), name: connection.name });
    setParameters(next?.parameters ?? connectionParameterDraft({}));
    setPrices(next?.prices ?? pricingDraft());
    setWindowSource(next?.windowSource);
    for (const field of ['contextWindow', 'maxOutputTokens']) numberDraft.set(field, next?.numbers[field]);
    setFieldError(undefined);
  }
  const accounts = useChatGPTAccounts(desktop && chatgpt, connection.chatgptAccountId, id => {
    if (connection.chatgptAccountId === id) return;
    clearFieldError('model');
    const restoreWindow = windowSource === 'provider';
    if (restoreWindow) setWindowSource(undefined);
    setConnection({ ...connection, chatgptAccountId: id, model: '', modelWindowReport: undefined, reasoningReport: undefined,
      contextWindow: restoreWindow ? baselineWindow : connection.contextWindow });
  });
  const accountBusy = chatgpt && (accounts.submitting || !!accounts.attempt);
  const accountUnavailable = chatgpt && (!connection.chatgptAccountId || accountBusy || (desktop && !accounts.selected?.signedIn));
  const blocked = outputConflict || accountBusy || connection.chatgptAccountId === ''
    || (!initial.id && accountUnavailable);

  function prepare(form: HTMLFormElement) {
    setFieldError(undefined);
    try {
      const value = connectionFromDraft(connection, parameters, draftApiKey);
      return { data: { ...value, pricing: parsePricing(prices, value.endpoint, value.model) }, apiKey: draftApiKey };
    } catch (error) {
      if (!(error instanceof ConnectionFieldError)) throw error;
      revealFieldError(form, error);
    }
  }

  return <RecordEditorForm editor={props} draft={draft} dirty={dirty} numberDraft={numberDraft} blocked={blocked}
    view={{ kind: 'connections', tab: connectionTab }} prepareConnection={prepare}>
    <ConnectionFields accounts={desktop ? accounts : undefined} accountUnavailable={accountUnavailable} switchProvider={switchProvider} libraryRevision={currentRevision} value={connection} change={setConnection} id={initial.id} hasApiKey={initial.hasApiKey}
      openPricing={initial.returnTo === 'memory'}
      saved={!stale && initial.recordRevision !== undefined
        ? { revision: initial.recordRevision, name: initial.data.name, model: initial.data.model } : undefined}
      savedKeyEndpointChanged={savedKeyEndpointChanged} apiKey={key} setApiKey={setKey} removeKey={removeKey} setRemoveKey={setRemoveKey}
      windowSource={windowSource} setWindowSource={setWindowSource} baselineWindow={baselineWindow}
      numberDraft={numberDraft} outputConflict={outputConflict} busy={busy} prices={prices} setPrices={setPrices}
      reportWindow={rememberModelWindow} tab={connectionTab} selectTab={setConnectionTab} parameters={parameters} setParameters={setParameters}
      fieldError={fieldError} clearFieldError={clearFieldError} />
    <ConnectionTools connection={connection} parameters={parameters} connectionId={initial.id}
      apiKey={draftApiKey} onSignInRequired={accounts.refresh} disabled={stale || outputConflict || accountUnavailable} revealFieldError={revealFieldError} />
  </RecordEditorForm>;
}
