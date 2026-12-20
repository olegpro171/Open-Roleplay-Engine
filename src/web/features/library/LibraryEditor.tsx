import { PromptEditor, type PromptEditorTab } from './presets/PromptEditor';
import type { LibraryEditing, LibraryEditorView, Run } from './library-editing';
import { ConnectionTools } from './connections/ConnectionTools';
import { connectionFromDraft, defaultConnection } from './connections/connection-form';
import { chatGPTEndpoint, reasoningReport } from '../../../shared/chatgpt';
import { useChatGPTAccounts } from './connections/ChatGPTAccounts';
import { providerBaseUrl } from '../../../shared/provider-endpoint';
import { type LibrarySaveReceipt, CopyLibraryDraft, LibraryDraftNotice, useLibraryEditorDraft } from './LibraryDraft';
import { SaveInPlaceShortcut, savesInPlace } from '../../ui/editors/SaveInPlaceShortcut';
import { finishEditorFieldOnEnter } from '../../ui/editors/editor-field-keys';
import { libraryEditorTitle } from '../../localization/localization-labels';
import { t, message as msg, useLocale } from '../../localization/localization';
import { SpeechColorSelector } from './characters/SpeechColorSelector';
import type { ChatPreviewAppearance } from '../../ui/text/ChatTextPreview';
import { ConditionWarning } from '../../ui/dialogs/WarningDialog';
import { saveMemoryCleanupCopy, useMemoryCleanup } from '../../workspace/context/MemoryCleanupReview';
import { lazy, useCallback, useId, useMemo, useRef, useState, type FormEvent, type MouseEventHandler } from 'react';
import { flushSync } from 'react-dom';
import { outputFitsContextWindow, type Connection, type ConnectionRecord, type DiscoveredModel } from '../../../shared/contracts';
import type { Saved } from '../../../shared/library';
import type { ConnectionTab } from './connections/ConnectionFields';
import { ConnectionFieldError, connectionParameterDraft, recoverConnectionParameters, type ConnectionField, type ConnectionParameterDraft } from './connections/connection-parameter-draft';
import { parsePricing, pricingDraft } from './connections/connection-pricing-draft';
import { EditorActions } from '../../ui/editors/EditorActions';
import { ContextPresetFields } from './presets/ContextPresetFields';
import { EditorNameField, EstimatedEditorTextarea, revealFieldDisclosures } from '../../ui/editors/LibraryEditorFields';
import { EditorTokenEstimates } from '../../ui/editors/EditorTokenEstimate';
import { api } from '../../platform/api';
import { NumberDraftContext, useNumberDraft } from '../../ui/controls/Controls';
import { sameDraftValue, type DraftOf, type LibraryEditorDraft } from './library-draft';

const ConnectionFields = lazy(() => import('./connections/ConnectionFields').then(module => ({ default: module.ConnectionFields })));

type StandardDraft = Exclude<LibraryEditorDraft, { kind: 'characters' | 'lorebooks' }>;
type ContextWindowSource = DraftOf<'connections'>['contextWindowSource'];

function comparableLibraryFields(data: StandardDraft['data']) {
  if ('description' in data) return { ...data, titleComment: data.titleComment ?? '', speechColor: data.speechColor ?? null };
  return data;
}

type Props = {
  desktop: boolean;
  initial: LibraryEditing & { data: StandardDraft['data'] };
  recovered?: StandardDraft;
  connections: Saved<Connection>[];
  currentRevision: number;
  appearance: ChatPreviewAppearance;
  busy: boolean;
  run: Run;
  close: MouseEventHandler<HTMLButtonElement>;
  committed: (receipt: LibrarySaveReceipt, keepOpen: boolean, view?: LibraryEditorView) => void;
};

export function LibraryEditor({ desktop, initial, recovered, connections, currentRevision, appearance, busy, run, close, committed }: Props) {
  useLocale();
  const formId = useId();
  const [data, setData] = useState(recovered?.data ?? initial.data);
  const connection = 'endpoint' in data ? data : undefined;
  const contextPreset = 'batchSize' in data ? data : undefined;
  const prompt = 'blocks' in data ? data : undefined;
  const persona = 'description' in data ? data : undefined;
  const baselineWindow = 'endpoint' in initial.data ? initial.data.contextWindow : defaultConnection.contextWindow;
  const [windowSource, setWindowSource] = useState<ContextWindowSource>(() => {
    if (recovered?.kind !== 'connections') return undefined;
    if (recovered.contextWindowSource) return recovered.contextWindowSource;
    if (recovered.data.contextWindow !== baselineWindow || recovered.numbers?.contextWindow !== undefined) return 'manual';
  });
  const [key, setKey] = useState('');
  const [removeKey, setRemoveKey] = useState(recovered?.kind === 'connections' && recovered.removeKey);
  const [baselineParameters] = useState(() => connectionParameterDraft('customParameters' in initial.data ? initial.data.customParameters : {}));
  const [parameters, setParameters] = useState(() => recovered?.kind === 'connections'
    ? recoverConnectionParameters(recovered.data.customParameters, recovered) : baselineParameters);
  const [baselinePricing] = useState(() => pricingDraft('endpoint' in initial.data ? initial.data.pricing : undefined));
  const [prices, setPrices] = useState(() => recovered?.kind === 'connections'
    ? recovered.pricingDraft ?? pricingDraft(recovered.data.pricing) : baselinePricing);
  const numberDraft = useNumberDraft(recovered?.numbers);
  const [connectionTab, setConnectionTab] = useState<ConnectionTab>(initial.view?.kind === 'connections' ? initial.view.tab : 'settings');
  const [promptTab, setPromptTab] = useState<PromptEditorTab>(initial.view?.kind === 'prompts' ? initial.view.tab : 'main');
  const outputConflict = connection !== undefined && numberDraft.values.contextWindow === undefined && numberDraft.values.maxOutputTokens === undefined
    && !outputFitsContextWindow(connection);
  const savedKeyEndpointChanged = Boolean(initial.hasApiKey && connection && 'endpoint' in initial.data
    && providerBaseUrl(connection.endpoint) !== providerBaseUrl(initial.data.endpoint));
  const chatgpt = connection?.chatgptAccountId !== undefined;
  const keyOmitted = !chatgpt && !removeKey && key !== '';
  const draft = useMemo<StandardDraft>(() => {
    const target = { id: initial.id, revision: initial.revision, numbers: numberDraft.values };
    if ('endpoint' in data) return { ...target, kind: 'connections', returnTo: initial.returnTo, data: { ...data, pricing: undefined },
      ...parameters, pricingDraft: prices, removeKey, keyOmitted, contextWindowSource: windowSource };
    if ('blocks' in data) return { ...target, kind: 'prompts', data };
    if ('batchSize' in data) return { ...target, kind: 'contexts', data };
    return { ...target, kind: 'personas', returnTo: initial.returnTo, data };
  }, [initial.id, initial.revision, initial.returnTo, data, parameters, prices, removeKey, keyOmitted, numberDraft.values, windowSource]);
  const dataChanged = useMemo(() => data !== initial.data && !sameDraftValue(comparableLibraryFields(data), comparableLibraryFields(initial.data)), [data, initial.data]);
  const dirty = dataChanged || !sameDraftValue(parameters, baselineParameters) || !sameDraftValue(prices, baselinePricing)
    || removeKey || key !== '' || numberDraft.dirty;
  const storageError = useLibraryEditorDraft(draft, dirty);
  const [fieldError, setFieldError] = useState<ConnectionFieldError>();
  const stale = initial.revision !== currentRevision;
  const reviewMemoryCleanup = useMemoryCleanup(run, initial.id);
  const rememberModelWindow = useCallback((endpoint: string, model: DiscoveredModel) => {
    setData(current => {
      if (!('endpoint' in current) || current.endpoint !== endpoint || current.model !== model.id) return current;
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
    if (!connection || initial.id || usePlan === chatgpt) return;
    const next = alternate.current;
    alternate.current = { data: connection, parameters, prices, numbers: numberDraft.values, windowSource };
    const defaults = usePlan ? { ...defaultConnection, endpoint: chatGPTEndpoint, chatgptAccountId: '', maxOutputTokens: 0 } : defaultConnection;
    setData({ ...(next?.data ?? defaults), name: connection.name });
    setParameters(next?.parameters ?? connectionParameterDraft({}));
    setPrices(next?.prices ?? pricingDraft());
    setWindowSource(next?.windowSource);
    for (const field of ['contextWindow', 'maxOutputTokens']) numberDraft.set(field, next?.numbers[field]);
    setFieldError(undefined);
  }
  const accounts = useChatGPTAccounts(desktop && chatgpt, connection?.chatgptAccountId, id => {
    if (!connection || connection.chatgptAccountId === id) return;
    clearFieldError('model');
    const restoreWindow = windowSource === 'provider';
    if (restoreWindow) setWindowSource(undefined);
    setData({ ...connection, chatgptAccountId: id, model: '', modelWindowReport: undefined, reasoningReport: undefined,
      contextWindow: restoreWindow ? baselineWindow : connection.contextWindow });
  });
  const accountBusy = chatgpt && (accounts.submitting || !!accounts.attempt);
  const accountUnavailable = chatgpt && (!connection.chatgptAccountId || accountBusy || (desktop && !accounts.selected?.signedIn));
  const saveDisabled = busy || stale || outputConflict || accountBusy || connection?.chatgptAccountId === ''
    || (!initial.id && accountUnavailable);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const keepOpen = savesInPlace(e);
    if (saveDisabled || (keepOpen && initial.id && !dirty)) return;
    setFieldError(undefined);
    let value = data;
    if ('endpoint' in data) {
      try {
        value = connectionFromDraft(data, parameters, draftApiKey);
        value = { ...value, pricing: parsePricing(prices, value.endpoint, value.model) };
      } catch (error) {
        if (!(error instanceof ConnectionFieldError)) throw error;
        revealFieldError(e.currentTarget, error);
        return;
      }
    }
    let receipt: LibrarySaveReceipt | undefined;
    const saved = () => {
      if (receipt) committed(receipt, keepOpen,
        connection ? { kind: 'connections', tab: connectionTab } : prompt ? { kind: 'prompts', tab: promptTab } : undefined);
    };
    if (initial.kind === 'contexts' && initial.id && 'batchSize' in value && 'batchSize' in initial.data
      && (value.batchSize !== initial.data.batchSize || value.promotionGroup !== initial.data.promotionGroup)) {
      const id = initial.id;
      const body = { revision: initial.revision, data: value };
      await reviewMemoryCleanup({
        path: `/library/contexts/${id}/impact`, body, copy: saveMemoryCleanupCopy(), alwaysConfirm: true,
        commit: async memoryImpactToken => { receipt = await api<LibrarySaveReceipt>(`/library/${id}`, 'PUT', { ...body, kind: 'contexts', memoryImpactToken }); },
        saved,
      });
      return;
    }
    if (await run(async () => {
      receipt = await api<LibrarySaveReceipt>(initial.id ? `/library/${initial.id}` : '/library', initial.id ? 'PUT' : 'POST', {
        revision: initial.revision, kind: initial.kind, data: value,
        ...(initial.kind === 'connections' && draftApiKey !== undefined ? { apiKey: draftApiKey } : {}),
      });
    })) saved();
  }
  return <NumberDraftContext.Provider value={numberDraft}><form id={formId} onKeyDown={finishEditorFieldOnEnter} onSubmit={e => void save(e)}><SaveInPlaceShortcut formId={formId} enabled={!saveDisabled && (!initial.id || dirty)} /><LibraryDraftNotice recovered={recovered} storageError={storageError} /><fieldset disabled={busy} className={persona ? 'persona-editor' : 'tabbed-library-editor'}>
    <legend className="sr-only">{libraryEditorTitle(initial.kind, Boolean(initial.id))}</legend>
    {contextPreset ? <ContextPresetFields value={contextPreset} change={setData} connections={connections} /> : connection ? <>
      <ConnectionFields accounts={desktop ? accounts : undefined} accountUnavailable={accountUnavailable} switchProvider={switchProvider} libraryRevision={currentRevision} value={connection} change={setData} id={initial.id} hasApiKey={initial.hasApiKey}
        openPricing={initial.returnTo === 'memory'}
        saved={!stale && initial.recordRevision !== undefined && 'endpoint' in initial.data
          ? { revision: initial.recordRevision, name: initial.data.name, model: initial.data.model } : undefined}
        savedKeyEndpointChanged={savedKeyEndpointChanged} apiKey={key} setApiKey={setKey} removeKey={Boolean(removeKey)} setRemoveKey={setRemoveKey}
        windowSource={windowSource} setWindowSource={setWindowSource} baselineWindow={baselineWindow}
        numberDraft={numberDraft} outputConflict={outputConflict} busy={busy} prices={prices} setPrices={setPrices}
        reportWindow={rememberModelWindow} tab={connectionTab} selectTab={setConnectionTab} parameters={parameters} setParameters={setParameters}
        fieldError={fieldError} clearFieldError={clearFieldError} />
      <ConnectionTools connection={connection} parameters={parameters} connectionId={initial.id}
        apiKey={draftApiKey} onSignInRequired={accounts.refresh} disabled={stale || outputConflict || accountUnavailable} revealFieldError={revealFieldError} />
    </> : prompt ? <PromptEditor value={prompt} change={setData} activeTab={promptTab} setActiveTab={setPromptTab} /> :
    persona && <EditorTokenEstimates>
      <div className="library-editor-identity">
        <EditorNameField estimateTokens value={persona.name} change={name => setData({ ...persona, name })}
          help={t('libraries.persona_name_help', { user: '{{user}}' })} />
        <label>{t('character_editor.title_comment')}
          <input aria-label={t('character_editor.title_comment')} aria-describedby={`${formId}-title-help`}
            maxLength={200} value={persona.titleComment ?? ''} onChange={event => setData({ ...persona, titleComment: event.target.value })} />
          <small id={`${formId}-title-help`}>{t('libraries.an_optional_label_useful_for_distinguishing_between')}</small>
        </label>
      </div>
      <EstimatedEditorTextarea className="persona-description" label={t('libraries.persona_description')} help={t('libraries.persona_description_help')}
        maxLength={100_000} value={persona.description} onChange={event => setData({ ...persona, description: event.target.value })} />
      <SpeechColorSelector speaker="persona" appearance={appearance} value={persona.speechColor}
        change={speechColor => setData({ ...persona, speechColor })} disabled={busy} />
    </EditorTokenEstimates>}</fieldset>
    {stale && <ConditionWarning deferred={busy} message={msg('libraries.the_library_changed_close_this_editor_and')} />}
    {stale && !busy && dirty && <CopyLibraryDraft editor={draft} />}
    <EditorActions formId={formId} disabled={saveDisabled} cancelDisabled={busy} close={close} />
  </form></NumberDraftContext.Provider>;
}
