import { NumberInput, type useNumberDraft } from '../../../ui/controls/NumberInput';
import { chatGPTReasoningEfforts, reasoningReport } from '../../../../shared/chatgpt';
import { providerBaseUrl } from '../../../../shared/provider-endpoint';
import { useId, useState } from 'react';
import { connectionSchema, type ConnectionRecord, type DiscoveredModel } from '../../../../shared/contracts';
import type { DraftOf } from '../library-draft';
import type { ConnectionField, ConnectionFieldError, ConnectionParameterDraft } from './connection-parameter-draft';
import { ConnectionParameters } from './ConnectionParameters';
import { ConnectionPricingFields } from './ConnectionPricingFields';
import { ConnectionCacheStatistics } from './ConnectionCacheStatistics';
import { pricingDraft, type PricingDraft } from './connection-pricing-draft';
import { ChatGPTAccountFields, type useChatGPTAccounts } from './ChatGPTAccounts';
import { Dropdown } from '../../../ui/controls/Dropdown';
import { EditorTabs } from '../../../ui/editors/EditorTabs';
import { EditorFieldError, EditorNameField, revealInvalidField } from '../../../ui/editors/LibraryEditorFields';
import { ModelField } from './ModelPicker';
import { formatMessage, locale, t, useLocale } from '../../../localization/localization';

const tabs = [['settings', 'libraries.connection_settings'], ['parameters', 'libraries.request_parameters']] as const;
export type ConnectionTab = (typeof tabs)[number][0];
type WindowSource = DraftOf<'connections'>['contextWindowSource'];

type Props = {
  accounts?: ReturnType<typeof useChatGPTAccounts>; accountUnavailable: boolean; switchProvider: (chatgpt: boolean) => void;
  value: ConnectionRecord; change: (value: ConnectionRecord) => void; id?: string; busy: boolean;
  saved?: { revision: number; name: string; model: string };
  hasApiKey?: boolean; savedKeyEndpointChanged: boolean; apiKey: string; setApiKey: (key: string) => void;
  removeKey: boolean; setRemoveKey: (remove: boolean) => void;
  windowSource: WindowSource; setWindowSource: (source: WindowSource) => void; baselineWindow: number;
  numberDraft: ReturnType<typeof useNumberDraft>; outputConflict: boolean;
  libraryRevision: number;
  openPricing: boolean;
  reportWindow: (endpoint: string, model: DiscoveredModel) => void;
  tab: ConnectionTab; selectTab: (tab: ConnectionTab) => void;
  parameters: ConnectionParameterDraft; setParameters: (value: ConnectionParameterDraft) => void;
  prices: PricingDraft; setPrices: (draft: PricingDraft) => void;
  fieldError?: ConnectionFieldError; clearFieldError: (field: ConnectionField) => void;
};

export function ConnectionFields({ accounts, accountUnavailable, switchProvider, libraryRevision, openPricing, value, change, id, saved, busy, hasApiKey, savedKeyEndpointChanged, apiKey, setApiKey, removeKey, setRemoveKey,
  windowSource, setWindowSource, baselineWindow, numberDraft, outputConflict, reportWindow,
  tab, selectTab, parameters, setParameters, prices, setPrices, fieldError, clearFieldError }: Props) {
  const fieldId = useId();
  const [draftKeyCleared, setDraftKeyCleared] = useState(false);
  useLocale();
  const chatgpt = value.chatgptAccountId !== undefined;
  const reportedWindow = value.modelWindowReport?.tokens;
  const matchesReport = reportedWindow !== undefined && value.contextWindow === reportedWindow
    && numberDraft.values.contextWindow === undefined;
  const windowLabel = reportedWindow !== undefined
    ? matchesReport ? 'libraries.context_window_provider' : 'libraries.context_window_manual'
    : !id && !windowSource ? 'libraries.context_window_default' : 'libraries.context_window_unknown';
  const endpointError = fieldError?.field === 'endpoint' ? formatMessage(fieldError.localized) : undefined;
  const keyError = fieldError?.field === 'apiKey' ? formatMessage(fieldError.localized) : undefined;
  const endpointErrorId = `${fieldId}-endpoint-error`;
  const needsReplacementKey = savedKeyEndpointChanged && !removeKey && connectionSchema.shape.endpoint.safeParse(value.endpoint).success;
  const keyHelp = !removeKey && !apiKey && (needsReplacementKey ? t('libraries.key_for_changed_endpoint')
    : draftKeyCleared && !hasApiKey ? t('libraries.draft_key_cleared') : undefined);
  const keyHelpId = `${fieldId}-key-help`;
  const keyErrorId = `${fieldId}-key-error`;

  function replaceContextWindow(next: ConnectionRecord, source?: WindowSource, contextWindow = baselineWindow) {
    numberDraft.set('contextWindow', undefined);
    setWindowSource(source);
    change({ ...next, contextWindow });
  }
  function updatePrices(draft: PricingDraft) {
    if (fieldError?.field.startsWith('price.')) clearFieldError(fieldError.field);
    setPrices(draft);
  }
  function changeEndpoint(endpoint: string) {
    if (endpoint === value.endpoint) return;
    if (apiKey && providerBaseUrl(endpoint) !== providerBaseUrl(value.endpoint)) {
      setApiKey('');
      setDraftKeyCleared(true);
    }
    clearFieldError('endpoint');
    if (fieldError?.localized.key === 'errors.enter_an_api_key_for_the_changed_endpoint') clearFieldError('apiKey');
    if (providerBaseUrl(endpoint) !== providerBaseUrl(value.endpoint)) updatePrices(pricingDraft());
    const next = { ...value, endpoint, modelWindowReport: undefined, pricing: undefined };
    if (windowSource === 'provider') replaceContextWindow(next);
    else change(next);
  }
  function selectModel(model: DiscoveredModel) {
    clearFieldError('model');
    const modelChanged = model.id !== value.model;
    const modelWindowReport = model.contextWindow !== undefined
      ? { endpoint: value.endpoint, model: model.id, tokens: model.contextWindow }
      : modelChanged ? undefined : value.modelWindowReport;
    if (modelChanged) updatePrices(pricingDraft());
    const next = { ...value, model: model.id, modelWindowReport, reasoningReport: reasoningReport(value.chatgptAccountId, model), pricing: modelChanged ? undefined : value.pricing };
    if (!id && model.contextWindow !== undefined && (modelChanged || windowSource !== 'manual')) {
      replaceContextWindow(next, 'provider', model.contextWindow);
    } else if (modelChanged && windowSource === 'provider') {
      replaceContextWindow(next);
    } else {
      change(next);
    }
  }
  const conflict = outputConflict && (value.contextWindow === 1 ? t('libraries.context_window_too_small')
    : t('libraries.context_window_output_conflict', { tokens: value.contextWindow.toLocaleString(locale()) }));
  return <>
    <div className={accounts && !id ? 'library-editor-identity' : undefined}>
      <EditorNameField name="name" value={value.name} error={fieldError?.field === 'name' ? formatMessage(fieldError.localized) : undefined}
        change={name => { clearFieldError('name'); change({ ...value, name }); }} />
      {accounts && !id && <label>{t('chatgpt_ui.type')}
        <Dropdown aria-label={t('chatgpt_ui.type')} value={chatgpt ? 'chatgpt' : 'api'} disabled={busy || accounts.submitting || !!accounts.attempt}
          onChange={provider => switchProvider(provider === 'chatgpt')}
          options={[{ value: 'api', label: t('chatgpt_ui.compatible') }, { value: 'chatgpt', label: 'ChatGPT' }]} />
      </label>}
    </div>
    <EditorTabs id={fieldId} label={t('libraries.connection_editor_sections')} tabs={tabs}
      active={tab} select={selectTab} className="tabs library-editor-tabs" />
    <div id={`${fieldId}-settings-panel`} role="tabpanel" aria-labelledby={`${fieldId}-settings-tab`} hidden={tab !== 'settings'}
      onInvalid={event => revealInvalidField(event, () => selectTab('settings'))}>
      <section className="settings-section">
        <h3>{chatgpt ? 'ChatGPT' : t('libraries.provider')}</h3>
        <div className="connection-provider-fields">
          {chatgpt ? (accounts ? <ChatGPTAccountFields state={accounts} />
            : <p className="small muted">{t('chatgpt_ui.desktop')}</p>) : <>
            <label>{t('libraries.api_base_url')}<input name="endpoint" type="url" required value={value.endpoint}
              aria-label={t('libraries.api_base_url')} aria-invalid={endpointError ? true : undefined}
              aria-describedby={endpointError ? endpointErrorId : undefined} onChange={event => changeEndpoint(event.target.value)} />
              <EditorFieldError id={endpointErrorId} error={endpointError} />
            </label>
            <div className="connection-key-field">
              <label>{t('libraries.api_key')}<input name="apiKey" type="password" autoComplete="new-password" disabled={removeKey}
                required={needsReplacementKey} aria-label={t('libraries.api_key')} aria-invalid={keyError ? true : undefined}
                aria-describedby={keyError ? keyErrorId : keyHelp ? keyHelpId : undefined}
                placeholder={t(savedKeyEndpointChanged ? 'libraries.new_api_key' : hasApiKey ? 'libraries.saved_leave_blank_to_keep_it' : 'libraries.optional_for_endpoints_without_authentication')}
                value={apiKey} onChange={event => { clearFieldError('apiKey'); setDraftKeyCleared(false); setApiKey(event.target.value); }} />
                {keyHelp && !keyError && <small className="muted" id={keyHelpId}>{keyHelp}</small>}
                <EditorFieldError id={keyErrorId} error={keyError} />
              </label>
              {hasApiKey && <label className="checkbox"><input type="checkbox" checked={removeKey}
                onChange={event => { clearFieldError('apiKey'); setRemoveKey(event.target.checked); }} />{t('libraries.remove_the_saved_api_key')}</label>}
            </div>
          </>}
          <ModelField key={chatgpt ? accounts?.selected?.signedIn ? 'signed-in' : 'signed-out' : 'api'}
            chatgptAccountId={value.chatgptAccountId} onSignInRequired={accounts?.refresh} libraryRevision={libraryRevision} value={value.model} endpoint={value.endpoint} connectionId={id}
            error={fieldError?.field === 'model' ? formatMessage(fieldError.localized) : undefined}
            apiKey={chatgpt ? undefined : removeKey ? '' : apiKey || undefined} disabled={busy || accountUnavailable} change={selectModel} reportWindow={reportWindow} />
        </div>
      </section>
      <section className="settings-section">
        <h3>{t('libraries.token_limits')}</h3>
        <div className="connection-setting connection-limits">
          <label htmlFor={`${fieldId}-window`}>{t('libraries.model_context_window')}</label>
          <NumberInput id={`${fieldId}-window`} draftField="contextWindow" required value={value.contextWindow}
            aria-describedby={value.model ? `${fieldId}-window-source` : undefined} onEdit={() => setWindowSource('manual')}
            onChange={contextWindow => change({ ...value, contextWindow })} />
          <div className="connection-window-status">
            {value.model && <small className="muted" id={`${fieldId}-window-source`}>{t(windowLabel)}</small>}
            {reportedWindow !== undefined && !matchesReport && <button type="button" className="text-link"
              title={t('libraries.context_window_apply_reported')} onClick={() => replaceContextWindow(value, 'provider', reportedWindow)}>
              {t('libraries.context_window_restore', { tokens: reportedWindow.toLocaleString(locale()) })}
            </button>}
          </div>
          {!chatgpt && <>
            <label htmlFor={`${fieldId}-reserve`}>{t('libraries.reserved_output_tokens')}</label>
            <NumberInput id={`${fieldId}-reserve`} draftField="maxOutputTokens" required max={1_000_000} value={value.maxOutputTokens}
              aria-invalid={outputConflict || undefined} aria-describedby={outputConflict ? `${fieldId}-output-conflict` : undefined}
              onChange={maxOutputTokens => change({ ...value, maxOutputTokens })} />
            <small className="connection-output-status" id={`${fieldId}-output-conflict`} role={conflict ? 'alert' : undefined}>{conflict}</small>
          </>}
        </div>
      </section>
      {!chatgpt && <ConnectionPricingFields draft={prices} change={updatePrices} fieldError={fieldError} disabled={busy}
        initiallyOpen={openPricing} connectionName={value.name}
        model={value.model} endpoint={value.endpoint} connectionId={id} apiKey={removeKey ? '' : apiKey || undefined} />}
      {id && saved && <ConnectionCacheStatistics key={`${id}:${saved.revision}`} id={id} {...saved} />}
    </div>
    <div id={`${fieldId}-parameters-panel`} role="tabpanel" aria-labelledby={`${fieldId}-parameters-tab`} hidden={tab !== 'parameters'}>
      {conflict && <p className="small connection-error" role="alert">{conflict}{' '}
        <button type="button" className="text-link" onClick={() => selectTab('settings')}>{t('libraries.connection_settings')}</button>
      </p>}
      <ConnectionParameters planEfforts={chatgpt ? chatGPTReasoningEfforts(value.model, value.reasoningReport?.efforts) : undefined} draft={parameters} change={setParameters} disabled={busy}
        fieldError={fieldError} clearFieldError={clearFieldError} />
    </div>
  </>;
}
