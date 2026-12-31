import { InlineNotice, ReadFailure } from '../../ui/InlineNotice';
import { useBranchReads } from '../../workspace/sync/retained-reads';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { RequestEstimate } from '../../../shared/contracts';
import { requestInputLimit } from '../../../shared/memory-mode';
import type { PinList } from '../../../shared/transcript';
import { api, datasetChanged } from '../../platform/api';
import { openModal } from '../../ui/dialogs/dialog-focus';
import { ModalDialog } from '../../ui/dialogs/ModalDialog';
import { PickerHeading } from '../../ui/dialogs/PickerParts';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { Icon } from '../../ui/Icon';
import { LibrarySearchField } from '../../ui/controls/LibrarySearchField';
import { errorText, locale, message, t, useLocale, type MessageText } from '../../localization/localization';
import { allocationBuckets, AllocationLegend, InputMeter, limitLabel } from '../../workspace/context/PromptPeek';
import { TurnActionButton } from './transcript/TurnActionButton';

type Row = PinList['turns'][number];
type PinChange = { row: Row; pinned: boolean };
type Failure = { message: MessageText; change?: PinChange };

export function saveTurnPin(branch: string, turn: string, revision: number, pinned: boolean) {
  return api<{ revision: number; pinned: boolean }>(
    `/chats/${encodeURIComponent(branch)}/turns/${encodeURIComponent(turn)}/pin`, 'PUT', { revision, pinned },
  );
}

const normalize = (value: string) => value.normalize('NFC').toLowerCase();
const pageSize = 30;
const excerpt = (text: string) => text.length > 240 ? `${text.slice(0, 240)}…` : text;

function PinnedBudget({ estimate, busy }: { estimate: RequestEstimate; busy: boolean }) {
  useLocale();
  const { inputTokens, memoryMode } = estimate.budget;
  const { limit, kind } = requestInputLimit(estimate.budget);
  const buckets = allocationBuckets(estimate);
  return <details className="pinned-budget" aria-busy={busy}>
    <DisclosureSummary title={t('chat_workspace.input_breakdown')}>
      <span className="pinned-total">
        <span>{t('pins.estimated_input', { input: inputTokens.toLocaleString(locale()), limit: limit.toLocaleString(locale()) })}</span>
        <span className="pinned-allocation"><i className="allocation pinned" />
          {t('pins.pinned_input', { tokens: (estimate.allocations.pinned ?? 0).toLocaleString(locale()) })}
        </span>
        <InputMeter input={inputTokens} limit={limit} kind={kind} memoryMode={memoryMode} buckets={buckets} />
      </span>
    </DisclosureSummary>
    <div className="pinned-details">
      <span className="input-limit-label">{limitLabel(kind, memoryMode)} — {limit.toLocaleString(locale())}</span>
      <AllocationLegend buckets={buckets} compact />
    </div>
  </details>;
}

export function PinnedTurns({ branch, revision, estimate, estimateCurrent, estimateError, retryEstimate, locked, close, refresh, jump }: {
  branch: string;
  revision: number;
  estimate: RequestEstimate | null;
  estimateCurrent: boolean;
  estimateError: MessageText;
  retryEstimate: () => void;
  locked: boolean;
  close: () => void;
  refresh: () => Promise<void>;
  jump: (turnId: string, revision: number) => Promise<void>;
}) {
  useLocale();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const alive = useRef(false);
  const cache = useBranchReads().pins;
  const [list, setList] = useState<PinList | null>(() => cache.get(String(revision)) ?? null);
  const [retained, setRetained] = useState<{ revision: number; rows: Row[] } | null>(null);
  const [search, setSearch] = useState('');
  const [visibleRows, setVisibleRows] = useState(pageSize);
  const [reload, setReload] = useState(0);
  const [readError, setReadError] = useState<MessageText>('');
  const [failure, setFailure] = useState<Failure | null>(null);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);

  useLayoutEffect(() => {
    alive.current = true;
    const closeModal = openModal(dialog.current);
    return () => {
      alive.current = false;
      closeModal?.();
    };
  }, []);
  useEffect(() => {
    setReadError('');
    const saved = cache.get(String(revision));
    if (saved) { setList(saved); return; }
    const controller = new AbortController();
    void api<PinList>(`/chats/${encodeURIComponent(branch)}/pins`, 'GET', undefined, controller.signal).then(value => {
      if (controller.signal.aborted || datasetChanged()) return;
      cache.save(String(value.revision), value);
      setList(current => current && current.revision > value.revision ? current : value);
    }).catch(error => {
      if (!controller.signal.aborted) setReadError(errorText(error, message('pins.loading_failed')));
    });
    return () => controller.abort();
  }, [cache, branch, revision, reload]);

  function reloadList() {
    cache.forget(String(revision));
    setReload(value => value + 1);
  }

  async function perform(action: () => Promise<void>, fallback: MessageText, change?: PinChange) {
    if (inFlight.current || datasetChanged()) return;
    inFlight.current = true;
    setPending(true);
    setFailure(null);
    try { await action(); }
    catch (error) {
      if (alive.current) {
        setFailure({ message: errorText(error, fallback), change });
        reloadList();
      }
      await refresh();
    } finally {
      inFlight.current = false;
      if (alive.current) setPending(false);
    }
  }
  function changePin(change: PinChange) {
    if (locked || !list || list.revision < revision || readError) return;
    void perform(async () => {
      const saved = await saveTurnPin(branch, change.row.id, list.revision, change.pinned);
      if (!alive.current || datasetChanged()) return;
      const row = change.row;
      setRetained(current => {
        const rows = current?.revision === list.revision ? current.rows.filter(turn => turn.id !== row.id) : [];
        return { revision: saved.revision, rows: saved.pinned ? rows : [...rows, row] };
      });
      setList(current => current && current.revision <= saved.revision ? {
        ...current, revision: saved.revision,
        turns: [...current.turns.filter(turn => turn.id !== row.id), ...(saved.pinned ? [row] : [])],
      } : current);
      await refresh();
    }, message('pins.change_failed'), change);
  }

  const rows = useMemo(() => {
    const active = new Set(list?.turns.map(turn => turn.id));
    // A later branch edit can change the text or remove an unpinned turn.
    const recent = retained && retained.revision === list?.revision && retained.revision >= revision ? retained.rows : [];
    return [...(list?.turns ?? []), ...recent.filter(turn => !active.has(turn.id))]
      .sort((a, b) => a.ordinal - b.ordinal)
      .map(turn => ({ turn, pinned: active.has(turn.id), searchable: normalize(`${turn.ordinal}\n${turn.user}\n${turn.assistant}`) }));
  }, [list, retained, revision]);
  const retryRow = failure?.change && rows.find(row => row.turn.id === failure.change?.row.id && row.pinned !== failure.change.pinned);
  const query = normalize(search.trim());
  const matches = rows.filter(row => row.searchable.includes(query));
  const listCurrent = Boolean(list && list.revision >= revision && !readError);

  function dismiss() {
    if (!inFlight.current) close();
  }

  return createPortal(<ModalDialog ref={dialog} className="catalog-dialog pins-dialog" aria-labelledby={title}
    onDismiss={dismiss}>
    <div className="branch-manager-content picker-content">
      <PickerHeading id={title} title={t('pins.title')} count={list?.turns.length} closeLabel={t('pins.close')}
        disabled={pending} close={dismiss} />
      <div className="picker-search">
        <LibrarySearchField label={t('pins.search')} value={search} change={value => { setSearch(value); setVisibleRows(pageSize); }} />
      </div>
      <div className="branch-manager-results">
        {readError ? <ReadFailure message={readError} retry={reloadList} /> : !list && <p className="pins-empty" role="status">{t('pins.loading')}</p>}
        {failure && <InlineNotice message={failure.message}>
          {failure.change && retryRow && <button type="button" className="secondary" disabled={locked || pending || !listCurrent}
            onClick={() => { if (failure.change) changePin({ row: retryRow.turn, pinned: failure.change.pinned }); }}>{t('settings.retry')}</button>}
        </InlineNotice>}
        {list && matches.length === 0 && <p className="pins-empty" role="status">
          {t(query ? 'pins.no_matches' : 'pins.empty')}
        </p>}
        <div className="pinned-rows">{matches.slice(0, visibleRows).map(({ turn, pinned }) => {
          const status = !list?.markerEnabled ? 'pins.omitted'
            : !turn.hasModelText ? 'pins.no_text' : !list.hasConnection ? 'pins.no_connection' : null;
          const label = t('app.turn', { ordinal: turn.ordinal });
          return <article className={`library-card pinned-row${pinned ? '' : ' unpinned'}`} key={turn.id}>
            <div className="pinned-row-header">
              <h3><button type="button" className="library-card-open" aria-disabled={pending || !listCurrent}
                onClick={() => { if (listCurrent && list) void perform(() => jump(turn.id, list.revision), message('pins.jump_failed')); }}>
                {label}<Icon name="ArrowLongTop" />
              </button></h3>
              {!pinned && <span className="small">{t('pins.unpinned')}</span>}
              <TurnActionButton action={pinned ? 'unpin' : 'pin'} label={t(pinned ? 'pins.unpin_short' : 'pins.pin_short')}
                aria-description={label} aria-disabled={pending || locked || !listCurrent}
                onClick={() => changePin({ row: turn, pinned: !pinned })} />
            </div>
            {pinned && status && <p className="small muted">{t(status)}</p>}
            {turn.user && <p className="pin-excerpt pin-user">{excerpt(turn.user)}</p>}
            {turn.assistant && <p className="pin-excerpt">{excerpt(turn.assistant)}</p>}
          </article>;
        })}</div>
        {visibleRows < matches.length && <button type="button" className="secondary" onClick={() => setVisibleRows(visibleRows + pageSize)}>{t('pins.show_more')}</button>}
      </div>
      {list?.hasConnection && <footer className="pinned-footer">
        {estimate && <PinnedBudget estimate={estimate} busy={!estimateError && (!estimateCurrent || list.revision > revision)} />}
        {estimateError ? <ReadFailure message={estimateError} retry={retryEstimate} label={t('app.retry_preview')} />
          : !estimate && <p role="status">{t('app.counting_current_input')}</p>}
      </footer>}
    </div>
  </ModalDialog>, document.body);
}
