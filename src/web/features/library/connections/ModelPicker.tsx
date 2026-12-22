import { FadingLabel } from '../../../ui/controls/FadingLabel';
import { LibrarySearchField } from '../../../ui/controls/LibrarySearchField';
import { ReadFailure } from '../../../ui/InlineNotice';
import { RecentReads, useWorkspaceReads } from '../../../workspace/sync/retained-reads';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { connectionSchema, modelDiscoverySchema, type DiscoveredModel } from '../../../../shared/contracts';
import { api, ApiError } from '../../../platform/api';
import { dismissModalWithEscape, openModal } from '../../../ui/dialogs/dialog-focus';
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
  const dialog = useRef<HTMLDialogElement>(null);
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
  const filter = query.trim().toLowerCase();
  const matches = filter ? options?.filter(model => model.id.toLowerCase().includes(filter) || model.displayName?.toLowerCase().includes(filter)) : options;
  const language = locale();
  const compact = useMemo(() => new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 3 }), [language]);

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const viewport = window.visualViewport;
    const resize = () => {
      // The entire picker occupies the visible area above the keyboard. Its
      // input and footer stay in flow; only the model list gives up space.
      const viewportWidth = viewport?.width ?? innerWidth;
      const viewportHeight = viewport?.height ?? innerHeight;
      const availableHeight = Math.max(0, viewportHeight - 16);
      const height = viewportWidth <= 800 ? availableHeight : Math.min(1000, availableHeight);
      const width = Math.max(0, Math.min(600, viewportWidth - 16));
      node.style.width = `${width}px`;
      node.style.height = `${height}px`;
      node.style.left = `${(viewport?.offsetLeft ?? 0) + (viewportWidth - width) / 2}px`;
      node.style.top = `${(viewport?.offsetTop ?? 0) + (viewportHeight - height) / 2}px`;
    };
    resize();
    const closeModal = openModal(node);
    viewport?.addEventListener('resize', resize);
    viewport?.addEventListener('scroll', resize);
    window.addEventListener('resize', resize);
    return () => {
      viewport?.removeEventListener('resize', resize);
      viewport?.removeEventListener('scroll', resize);
      window.removeEventListener('resize', resize);
      closeModal?.();
    };
  }, []);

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
      dialog.current?.querySelector<HTMLInputElement>('input[type=search]')?.focus();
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

  return createPortal(<ModalDialog ref={dialog} className="model-picker" aria-labelledby={title} onDismiss={cancel}>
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
          dismissModalWithEscape(dialog.current, cancel);
          return;
        }
        if (event.key !== 'ArrowDown') return;
        const first = list.current?.querySelector<HTMLButtonElement>('[data-model]');
        if (first) { event.preventDefault(); first.focus({ preventScroll: true }); first.scrollIntoView({ block: 'nearest' }); }
      }}>
        <LibrarySearchField label={t('model_picker.search')} value={query} autoComplete="off" autoCapitalize="none"
          spellCheck={false} maxLength={200} change={text => {
            setQuery(text); setLimit(pageSize);
            if (list.current) list.current.scrollTop = 0;
          }} />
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
        {models && models.length > 0 && matches?.length === 0 && <p className="small muted" role="status">{t('model_picker.no_matches')}</p>}
      </div>
      <div className="model-picker-footer">
        {chatgptAccountId ? <button type="button" className="quiet" onClick={cancel}>{t('character_import.cancel')}</button>
          : <ManualModelEntry initial={query.trim() || value} cancel={cancel} choose={id => select(models?.find(model => model.id === id) ?? { id })} />}
      </div>
    </div>
  </ModalDialog>, document.body);
}

function ManualModelEntry({ initial, cancel, choose }: { initial: string; cancel: () => void; choose: (id: string) => void }) {
  useLocale();
  const [draft, setDraft] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  if (draft === null) return <>
    <button type="button" className="quiet model-picker-manual" ref={trigger} onClick={() => setDraft(initial)}>
      <Icon name="Code" />{t('model_picker.manual')}
    </button>
    <button type="button" className="quiet" onClick={cancel}>{t('character_import.cancel')}</button>
  </>;
  const manual = connectionSchema.shape.model.safeParse(draft);
  function back() {
    flushSync(() => setDraft(null));
    trigger.current?.focus({ preventScroll: true });
  }
  return <form onKeyDown={event => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    back();
  }} onSubmit={event => {
    // The portal belongs to the Connection editor in React's event tree.
    // Submitting a manual ID must never save that outer editor.
    event.preventDefault();
    event.stopPropagation();
    if (manual.success) choose(manual.data);
  }}>
    <label>{t('libraries.model_identifier')}
      <input autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={200}
        value={draft} onChange={event => setDraft(event.target.value)} />
    </label>
    <button type="button" className="quiet" onClick={back}>{t('character_import.cancel')}</button>
    <button type="submit" disabled={!manual.success}>{t('model_picker.submit')}</button>
  </form>;
}
