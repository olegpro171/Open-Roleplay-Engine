import { FadingLabel } from '../../../ui/controls/FadingLabel';
import { LibrarySearchField } from '../../../ui/controls/LibrarySearchField';
import { ReadFailure } from '../../../ui/InlineNotice';
import { RecentReads, useWorkspaceReads } from '../../../workspace/sync/retained-reads';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { connectionSchema, modelDiscoverySchema, type DiscoveredModel } from '../../../../shared/contracts';
import { api, ApiError } from '../../../platform/api';
import { usePickerDialog } from '../../../ui/dialogs/usePickerDialog';
import { dismissModalWithEscape } from '../../../ui/dialogs/dialog-focus';
import { DialogActions } from '../../../ui/dialogs/DialogActions';
import { ModalDialog } from '../../../ui/dialogs/ModalDialog';
import { PickerHeading, PickerSymbol } from '../../../ui/dialogs/PickerParts';
import { Icon } from '../../../ui/Icon';
import { EditorFieldError } from '../../../ui/editors/LibraryEditorFields';
import { errorText, locale, LocalizedError, message, t, useLocale, type MessageText } from '../../../localization/localization';

type ModelSource = { endpoint: string; onSignInRequired?: () => void; chatgptAccountId?: string; connectionId?: string; apiKey?: string };
export async function discoverModels({ endpoint, connectionId, chatgptAccountId, apiKey }: ModelSource, signal: AbortSignal) {
  const result = modelDiscoverySchema.safeParse(await api<unknown>('/models', 'POST', {
    endpoint, chatgptAccountId, ...(connectionId ? { connectionId } : {}), ...(apiKey !== undefined ? { apiKey } : {}),
  }, signal));
  if (!result.success) throw new LocalizedError(message('libraries.could_not_fetch_models_check_the_api'));
  return result.data.models;
}
type Discovery = { kind: 'loading' } | { kind: 'ready'; models: DiscoveredModel[] } | { kind: 'failed'; error: MessageText };
type ReportWindow = (endpoint: string, model: DiscoveredModel) => void;
const pageSize = 100;

export function ModelField({ libraryRevision, value, change, reportWindow, disabled, error, ...source }: ModelSource & {
  libraryRevision: number; value: string; change: (model: DiscoveredModel) => void; reportWindow: ReportWindow; disabled: boolean; error?: string;
}) {
  useLocale();
  const id = useId();
  const workspace = useWorkspaceReads();
  const cache = useMemo(() => new RecentReads<DiscoveredModel[]>(),
    [workspace, source.endpoint, source.connectionId, source.chatgptAccountId, source.apiKey, libraryRevision]);
  const [open, setOpen] = useState(false);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  return <div className="full model-field">
    <label htmlFor={id}>{t('libraries.model_identifier')}</label>
    <button id={id} name="model" type="button" className="select-trigger" disabled={disabled} aria-haspopup="dialog"
      aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}
      onClick={() => setOpen(true)}>
      <FadingLabel className={value ? 'select-label' : 'model-placeholder'} label={value || t('model_picker.select')} />
      <Icon name="ArrowShortBottom" />
    </button>
    <EditorFieldError id={`${id}-error`} error={error} />
    {open && !disabled && <ModelPicker cache={cache} {...source} value={value} reportWindow={reportWindow} cancel={() => setOpen(false)} select={model => {
      change(model);
      setOpen(false);
    }} />}
  </div>;
}

function ModelPicker({ cache, value, onSignInRequired, endpoint, connectionId, chatgptAccountId, apiKey, cancel, select, reportWindow }: ModelSource & {
  cache: RecentReads<DiscoveredModel[]>; value: string; cancel: () => void; select: (model: DiscoveredModel) => void; reportWindow: ReportWindow;
}) {
  useLocale();
  const title = useId();
  const dialog = usePickerDialog(600, 620);
  const entryId = useId();
  const manualTrigger = useRef<HTMLButtonElement>(null);
  const [manualId, setManualId] = useState<string | null>(null);
  const manual = manualId === null ? null : connectionSchema.shape.model.safeParse(manualId);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const [attempt, setAttempt] = useState(0);
  const [refreshed, setRefreshed] = useState(false);
  const [discovery, setDiscovery] = useState<Discovery>({ kind: 'loading' });
  const models = discovery.kind === 'ready' ? discovery.models : undefined;
  // An API connection can use a literal ID outside the catalog. Keep it
  // visible without recording it as a provider report or caching it.
  const unlisted = useMemo(() => Boolean(models && !chatgptAccountId && value && !models.some(model => model.id === value)),
    [models, chatgptAccountId, value]);
  const options: DiscoveredModel[] | undefined = models && unlisted ? [{ id: value }, ...models] : models;
  const filter = (manualId ?? query).trim().toLowerCase();
  const matches = filter ? options?.filter(model => model.id.toLowerCase().includes(filter) || model.displayName?.toLowerCase().includes(filter)) : options;
  const language = locale();
  const compact = useMemo(() => new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 3 }), [language]);

  useLayoutEffect(() => {
    const controller = new AbortController();
    const saved = cache.get('models');
    if (saved) {
      setDiscovery({ kind: 'ready', models: saved });
      const selected = saved.find(model => model.id === value);
      if (selected) reportWindow(endpoint, selected);
      return;
    }
    setDiscovery({ kind: 'loading' });
    void (async () => {
      try {
        const models = await discoverModels({ endpoint, connectionId, chatgptAccountId, apiKey }, controller.signal);
        if (controller.signal.aborted) return;
        cache.save('models', models);
        setDiscovery({ kind: 'ready', models });
        const selected = models.find(model => model.id === value);
        if (selected) reportWindow(endpoint, selected);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.localized?.key === 'chatgpt.sign_in_required') onSignInRequired?.();
        setDiscovery({ kind: 'failed', error: errorText(error, message('libraries.could_not_fetch_models_check_the_api')) });
      }
    })();
    return () => controller.abort();
  }, [cache, endpoint, connectionId, chatgptAccountId, apiKey, attempt, value, reportWindow, onSignInRequired]);

  useEffect(() => {
    if (!attempt || !models) { setRefreshed(false); return; }
    setRefreshed(true);
    const timer = window.setTimeout(() => setRefreshed(false), 1400);
    return () => window.clearTimeout(timer);
  }, [attempt, models]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[data-model]') ?? []);
    const index = buttons.indexOf(event.currentTarget);
    if (event.key === 'ArrowUp' && index === 0) {
      event.preventDefault();
      dialog.current?.querySelector<HTMLInputElement>('.picker-search input')?.focus();
      return;
    }
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : event.key === 'ArrowDown' ? Math.min(index + 1, buttons.length - 1)
      : event.key === 'ArrowUp' ? Math.max(0, index - 1) : null;
    if (next === null) return;
    event.preventDefault();
    buttons[next]?.focus({ preventScroll: true });
    buttons[next]?.scrollIntoView({ block: 'nearest' });
  }

  function backToSearch() {
    flushSync(() => setManualId(null));
    manualTrigger.current?.focus({ preventScroll: true });
  }

  function resetResults() {
    setLimit(pageSize);
    if (list.current) list.current.scrollTop = 0;
  }

  return createPortal(<ModalDialog ref={dialog} className="search-picker model-picker" aria-labelledby={title}
    onDismiss={reason => reason === 'escape' && manual ? backToSearch() : cancel()}>
    <div className="picker-content">
      <PickerHeading id={title} title={t('model_picker.select')} count={options?.length} closeLabel={t('reasoning.close')} close={cancel}>
        <button type="button" className="quiet picker-action" aria-label={t('model_picker.refresh')} disabled={!models} onClick={() => {
          cache.forget('models');
          setAttempt(current => current + 1);
        }}><Icon name={refreshed ? 'Check' : 'Refresh'} /><span aria-live="polite">{t(refreshed ? 'model_picker.refreshed' : 'model_picker.refresh')}</span></button>
      </PickerHeading>
      <div className="picker-search" onKeyDown={event => {
        // A native search field consumes the first Escape when a filter is set.
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          dismissModalWithEscape(dialog.current, manual ? backToSearch : cancel);
          return;
        }
        if (event.key !== 'ArrowDown') return;
        const first = list.current?.querySelector<HTMLButtonElement>('[data-model]');
        if (first) { event.preventDefault(); first.focus({ preventScroll: true }); first.scrollIntoView({ block: 'nearest' }); }
      }}>
        {manualId === null ? <>
          <LibrarySearchField label={t('model_picker.search')} placeholder={t('model_picker.short_search')}
            value={query} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={200}
            change={text => { setQuery(text); resetResults(); }} />
          {!chatgptAccountId && <button type="button" className="quiet model-picker-manual" ref={manualTrigger}
            aria-label={t('model_picker.manual')} onClick={() => { setManualId(query.trim() || value); resetResults(); }}>
            <Icon name="Code" />
            <span>{t('model_picker.manual')}</span>
            <span>{t('model_picker.manual_short')}</span>
          </button>}
        </> : <form id={entryId} onSubmit={event => {
          // Portals bubble through React. Selecting an ID must not save the Connection.
          event.preventDefault();
          event.stopPropagation();
          if (manual?.success) select(models?.find(model => model.id === manual.data) ?? { id: manual.data });
        }}>
          <label className="model-picker-id">ID
            <input autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={200}
              aria-label={t('libraries.model_identifier')} value={manualId}
              onChange={event => { setManualId(event.target.value); resetResults(); }} />
          </label>
        </form>}
      </div>
      <div ref={list} className="model-picker-list" role="region" aria-label={t('model_picker.models')} aria-busy={discovery.kind === 'loading'}>
        {discovery.kind === 'loading' && <p className="small" role="status">{t('model_picker.loading')}</p>}
        {discovery.kind === 'failed' && <ReadFailure message={discovery.error} label={t('model_picker.retry')}
          retry={() => setAttempt(current => current + 1)} />}
        {matches && matches.length > 0 && <>
          <div className="model-picker-columns"><span>{t('model_picker.model')}</span><span>{t('model_picker.window')}</span></div>
          {matches.slice(0, limit).map(model => {
            const current = model.id === value;
            const name = model.displayName ?? model.id;
            const detail = current && unlisted ? t('model_picker.unlisted') : name === model.id ? null : model.id;
            const tokens = model.contextWindow;
            const exact = tokens?.toLocaleString(language);
            const windowLabel = exact ? t('chatgpt.window', { tokens: exact }) : t('libraries.context_window_unknown');
            return <button key={model.id} type="button" className="quiet model-picker-option" data-model
              aria-label={name} aria-description={detail ? `${detail}, ${windowLabel}` : windowLabel}
              aria-pressed={current} onKeyDown={navigate} onClick={() => select(model)}>
              <PickerSymbol selected={current} icon="Cube" />
              <span className="model-picker-info">
                <span><strong>{name}</strong>{current && <span className="picker-current">{t('model_picker.current')}</span>}</span>
                {detail && <small>{detail}</small>}
              </span>
              <span className="model-picker-window" title={windowLabel}>
                {tokens && tokens % 1000 === 0 ? compact.format(tokens) : exact ?? '—'}
              </span>
            </button>;
          })}
          {matches.length > limit && <button type="button" className="secondary" onClick={() => setLimit(current => current + pageSize)}>{t('model_picker.more')}</button>}
        </>}
        {models?.length === 0 && <p className="small muted" role="status">{t(chatgptAccountId
          ? 'chatgpt_ui.no_models' : 'libraries.the_provider_returned_an_empty_model_list')}</p>}
        {models && models.length > 0 && matches?.length === 0 && <p className="small muted" role="status">{t(manual ? 'model_picker.unlisted' : 'model_picker.no_matches')}</p>}
      </div>
      <DialogActions className="model-picker-footer" cancel={
        <button type="button" className="secondary" onClick={manual ? backToSearch : cancel}>{t('character_import.cancel')}</button>
      }>
        {manual && <button type="submit" form={entryId} disabled={!manual.success}>{t('model_picker.submit')}</button>}
      </DialogActions>
    </div>
  </ModalDialog>, document.body);
}
