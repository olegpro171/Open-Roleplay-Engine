import { FadingLabel } from '../../../ui/controls/FadingLabel';
import { ReadFailure } from '../../../ui/InlineNotice';
import { RecentReads, useWorkspaceReads } from '../../../workspace/sync/retained-reads';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { connectionSchema, modelDiscoverySchema, type DiscoveredModel } from '../../../../shared/contracts';
import { api, ApiError } from '../../../platform/api';
import { openModal } from '../../../ui/dialogs/dialog-focus';
import { ModalDialog } from '../../../ui/dialogs/ModalDialog';
import { Icon } from '../../../ui/Icon';
import { EditorFieldError } from '../../../ui/editors/LibraryEditorFields';
import { errorText, LocalizedError, message, t, useLocale, type MessageText } from '../../../localization/localization';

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
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const [attempt, setAttempt] = useState(0);
  const [discovery, setDiscovery] = useState<Discovery>({ kind: 'loading' });
  const manual = connectionSchema.shape.model.safeParse(query);
  const search = t(chatgptAccountId ? 'chatgpt_ui.search' : 'model_picker.search');
  const filter = query.toLowerCase();
  const matches = discovery.kind === 'ready'
    ? discovery.models.filter(model => model.id.toLowerCase().includes(filter) || model.displayName?.toLowerCase().includes(filter)) : [];

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const viewport = window.visualViewport;
    const resize = () => {
      // The entire picker occupies the visible area above the keyboard. Its
      // input and footer stay in flow; only the model list gives up space.
      const viewportWidth = viewport?.width ?? innerWidth;
      const availableHeight = (viewport?.height ?? innerHeight) - 16;
      const width = Math.max(0, Math.min(560, viewportWidth - 16));
      node.style.width = `${width}px`;
      node.style.height = `${Math.max(0, viewportWidth <= 800 ? availableHeight : Math.min(640, availableHeight))}px`;
      node.style.left = `${(viewport?.offsetLeft ?? 0) + (viewportWidth - width) / 2}px`;
      node.style.top = `${(viewport?.offsetTop ?? 0) + 8}px`;
    };
    resize();
    // There is no visible title row. Focus the dialog itself from the start,
    // before showModal can focus the search field and raise a phone keyboard.
    node.autofocus = true;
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

  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[data-model]') ?? []);
    const index = buttons.indexOf(event.currentTarget);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : event.key === 'ArrowDown' ? Math.min(index + 1, buttons.length - 1)
      : event.key === 'ArrowUp' ? Math.max(0, index - 1) : null;
    if (next === null) return;
    event.preventDefault();
    buttons[next]?.focus({ preventScroll: true });
    buttons[next]?.scrollIntoView({ block: 'nearest' });
  }

  return createPortal(<ModalDialog ref={dialog} className="model-picker" aria-label={t('model_picker.select')} tabIndex={-1}
    onDismiss={cancel}>
    <form onSubmit={event => {
      // The portal still belongs to the Connection editor in React's event
      // tree. Submitting a model must never submit/save that outer editor.
      event.preventDefault();
      event.stopPropagation();
      if (!chatgptAccountId && manual.success) {
        const id = manual.data;
        const model = discovery.kind === 'ready' ? discovery.models.find(model => model.id === id) : undefined;
        select(model ?? { id });
      }
    }}>
      <div className="model-picker-search">
        <input aria-label={search} placeholder={search} autoComplete="off" autoCapitalize="none"
          spellCheck={false} maxLength={200} value={query} onChange={event => {
            setQuery(event.target.value); setLimit(pageSize);
            if (list.current) list.current.scrollTop = 0;
          }} onKeyDown={event => {
            if (event.key !== 'ArrowDown') return;
            const first = list.current?.querySelector<HTMLButtonElement>('[data-model]');
            if (first) { event.preventDefault(); first.focus({ preventScroll: true }); first.scrollIntoView({ block: 'nearest' }); }
          }} />
      </div>
      <div ref={list} className="model-picker-list" role="region" aria-label={t('model_picker.models')} aria-busy={discovery.kind === 'loading'}>
        {discovery.kind === 'loading' && <p className="small" role="status">{t('model_picker.loading')}</p>}
        {discovery.kind === 'failed' && <ReadFailure message={discovery.error} label={t('model_picker.retry')}
          retry={() => setAttempt(current => current + 1)} />}
        {discovery.kind === 'ready' && (matches.length ? <>
          {matches.slice(0, limit).map(model => <button key={model.id} type="button" className="quiet model-picker-option" data-model
            aria-pressed={model.id === value} onKeyDown={navigate} onClick={() => select(model)}>
            <span>{model.displayName ?? model.id}</span>{model.id === value && <Icon name="Check" />}
          </button>)}
          {matches.length > limit && <button type="button" className="secondary" onClick={() => setLimit(current => current + pageSize)}>{t('model_picker.more')}</button>}
        </> : <p className="small muted" role="status">{t(chatgptAccountId
          ? discovery.models.length ? 'chatgpt_ui.no_matches' : 'chatgpt_ui.no_models'
          : discovery.models.length ? 'model_picker.no_matches' : 'libraries.the_provider_returned_an_empty_model_list')}</p>)}
      </div>
      <div className="model-picker-footer">
        {discovery.kind === 'ready' && <button type="button" className="quiet" onClick={() => {
          cache.forget('models');
          setAttempt(current => current + 1);
        }}>{t('model_picker.refresh')}</button>}
        <button type="button" className="secondary" onClick={cancel}>{t('character_import.cancel')}</button>
        {!chatgptAccountId && <button type="submit" disabled={!manual.success}>{t('model_picker.submit')}</button>}
      </div>
    </form>
  </ModalDialog>, document.body);
}
