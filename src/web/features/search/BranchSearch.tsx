import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { branchSearchPageSize, branchSearchQueryLimit, type BranchSearchHit, type BranchSearchPage } from '../../../shared/branch-search';
import { api, ApiError, datasetChanged } from '../../platform/api';
import { BranchSearchMap } from './BranchSearchMap';
import { searchTurnRange } from './TurnMap';
import { Dropdown } from '../../ui/controls/Dropdown';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { dismissModalFromAction, openModal } from '../../ui/dialogs/dialog-focus';
import { Icon } from '../../ui/Icon';
import { ReadFailure } from '../../ui/InlineNotice';
import { LibrarySearchField } from '../../ui/controls/LibrarySearchField';
import { formatMessage, locale, message, errorText, t, useLocale, type MessageText } from '../../localization/localization';
import { ModalDialog } from '../../ui/dialogs/ModalDialog';
import { PageSelector } from '../../ui/controls/PageSelector';
import { type BranchSearchView, useBranchReads } from '../../workspace/sync/retained-reads';
import './branch-search.css';

const scopes = { all: 'search.all_sources', turns: 'memory_timeline.turns', summaries: 'search.summaries' } as const;
const statuses = { all: 'search.all_statuses', active: 'search.active', archived: 'search.archived', retained: 'search.retained' } as const;
const matchModes = [
  { key: 'matchCase', label: 'search.match_case', short: 'search.case_short', symbol: 'Aa' },
  { key: 'wholeWord', label: 'search.whole_word', short: 'search.word_short', symbol: 'ab' },
  { key: 'regex', label: 'search.regex', short: 'search.regex_short', symbol: '.*' },
] as const;
const statusLabels = { active: 'search.status_active', archived: 'search.status_archived', retained: 'search.status_retained' } as const;

type Read = { key: string; requestedOffset: number } & ({ page: BranchSearchPage } | { error: MessageText; queryError: boolean });

export function BranchSearch({ branch, revision, locked, close, refresh, openResult }: {
  branch: string; revision: number; locked: boolean; close: () => void; refresh: () => Promise<unknown>;
  openResult: (result: BranchSearchHit, action: 'jump' | 'edit', branchRevision: number) => Promise<void>;
}) {
  useLocale();
  const retained = useBranchReads();
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const title = useId();
  const errorId = useId();
  const [view, setView] = useState(retained.search);
  const [mapBins, setMapBins] = useState(0);
  const [read, setRead] = useState<Read>();
  const [overview, setOverview] = useState<BranchSearchPage>();
  const [reload, setReload] = useState(0);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<MessageText>('');
  const pendingAction = useRef(false);
  const reveal = useRef<'map' | 'result' | null>(null);
  const alive = useRef(false);
  const lastQuery = useRef('');
  const { query, matchCase, wholeWord, regex, includeHistorical, scope, status } = view;
  const offset = view.revision === revision ? view.offset : 0;
  const selected = view.revision === revision ? view.selected : null;
  const validQuery = query.length > 0 && query.length <= branchSearchQueryLimit;
  const key = JSON.stringify([branch, revision, query, matchCase, wholeWord, regex, includeHistorical, scope, status, mapBins, reload]);
  const current = read?.key === key ? read : undefined;
  const page = current && 'page' in current ? current.page : undefined;
  const mapPage = page ?? (overview?.revision === revision ? overview : undefined);
  const ready = current?.requestedOffset === offset ? page : undefined;
  const failedRead = current?.requestedOffset === offset && 'error' in current ? current : undefined;

  useLayoutEffect(() => {
    const node = dialog.current;
    const column = results.current;
    if (!node || !column) return;
    alive.current = true;
    const dismiss = openModal(node);
    if (window.matchMedia('(pointer: fine)').matches) node.querySelector<HTMLInputElement>('input[type=search]')?.focus({ preventScroll: true });
    const resize = () => setMapBins(Math.max(1, Math.min(24, Math.floor((column.clientWidth - 88) / 56))));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(column);
    return () => { alive.current = false; observer.disconnect(); dismiss?.(); };
  }, []);

  useEffect(() => {
    if (!mapBins) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      lastQuery.current = query;
      void api<BranchSearchPage>(`/chats/${encodeURIComponent(branch)}/search`, 'POST',
        { query: validQuery ? query : '', matchCase, wholeWord, regex, includeHistorical, scope, status, revision, offset, mapBins }, controller.signal).then(result => {
        if (!controller.signal.aborted && !datasetChanged()) {
          setOverview(result);
          setRead({ key, requestedOffset: offset, page: result });
        }
      }).catch(error => {
        if (!controller.signal.aborted && !datasetChanged()) {
          const queryError = error instanceof ApiError && (error.code === 'invalid_search_regex' || error.code === 'search_regex_timeout');
          setRead({ key, requestedOffset: offset, error: errorText(error, message('search.failed')), queryError });
        }
      });
    }, query === lastQuery.current ? 0 : 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [branch, key, matchCase, wholeWord, regex, includeHistorical, mapBins, offset, query, revision, scope, status, validQuery]);

  useLayoutEffect(() => {
    if (!ready || !body.current) return;
    if (reveal.current && selected !== null) {
      const onMap = reveal.current === 'map';
      reveal.current = null;
      const target = body.current.querySelector<HTMLElement>(onMap ? '[data-current-location]' : `[data-hit="${selected}"]`);
      target?.focus({ preventScroll: true });
      const section = onMap ? target?.closest('section') : null;
      const scroller = body.current;
      if (section && section.getBoundingClientRect().bottom + scroller.scrollTop <= scroller.getBoundingClientRect().bottom) {
        scroller.scrollTop = 0;
      } else {
        (section && section.clientHeight <= scroller.clientHeight ? section : target)?.scrollIntoView({ block: 'nearest' });
      }
    } else {
      body.current.scrollTop = view.revision === revision ? retained.searchScrollTop : 0;
    }
  }, [ready, selected, retained, revision, view]);

  useLayoutEffect(() => {
    if (openError || failedRead) body.current?.scrollTo(0, 0);
  }, [openError, failedRead]);

  function updateView(next: Partial<BranchSearchView>) {
    const updated = { ...view, offset, selected, revision, ...next };
    retained.search = updated;
    setView(updated);
  }
  function filter(next: Partial<BranchSearchView>) {
    reveal.current = null;
    retained.searchScrollTop = 0;
    setOpenError('');
    updateView({ ...next, offset: 0, selected: null });
    body.current?.scrollTo(0, 0);
  }
  function goTo(index: number, fromMap: boolean) {
    if (pendingAction.current) return;
    const nextOffset = Math.floor(index / branchSearchPageSize) * branchSearchPageSize;
    retained.searchScrollTop = 0;
    reveal.current = fromMap ? 'result' : null;
    setOpenError('');
    updateView({ offset: nextOffset, selected: fromMap ? index : null });
  }
  async function open(hit: BranchSearchHit, index: number, action: 'jump' | 'edit') {
    if (pendingAction.current || !ready || datasetChanged() || (action === 'edit' && locked)) return;
    pendingAction.current = true;
    setOpening(true);
    setOpenError('');
    updateView({ selected: index });
    try { await openResult(hit, action, ready.revision); }
    catch (error) {
      if (alive.current) setOpenError(errorText(error, message('search.open_failed')));
    } finally {
      pendingAction.current = false;
      if (alive.current) setOpening(false);
    }
  }
  async function retry() {
    setOpenError('');
    try { await refresh(); }
    catch (error) {
      if (alive.current) setOpenError(errorText(error, message('search.failed')));
      return;
    }
    if (alive.current) setReload(value => value + 1);
  }

  const scopeLabels = [
    scope !== 'all' && t(scopes[scope]),
    status !== 'all' && t(statuses[status]),
    includeHistorical && scope !== 'turns' && t('search.include_historical'),
  ].filter(Boolean);
  const hasFilters = scopeLabels.length > 0 || matchCase || wholeWord || regex;
  const pages = page ? Math.ceil(page.total / branchSearchPageSize) : 0;
  const activeHit = ready && selected !== null ? ready.hits[selected - ready.offset] : undefined;
  const navigationOffset = ready?.offset ?? offset;
  const failure = openError || (failedRead?.queryError ? null : failedRead?.error);
  const queryError = query.length > branchSearchQueryLimit ? t('search.over_limit', { limit: branchSearchQueryLimit })
    : failedRead?.queryError ? formatMessage(failedRead.error) : '';
  return createPortal(<ModalDialog ref={dialog} className="catalog-dialog branch-search-dialog" aria-labelledby={title} onDismiss={close}>
    <header className="catalog-dialog-heading">
      <h2 id={title}>{t('search.title')}</h2>
      <button type="button" className="quiet" aria-label={t('reasoning.close')}
        onClick={() => dismissModalFromAction(dialog.current, close)}><Icon name="Close" /></button>
    </header>
    <div className="branch-search-body" ref={body} onScroll={event => { if (ready) retained.searchScrollTop = event.currentTarget.scrollTop; }}>
      <div className="branch-search-controls">
        <div className="branch-search-bar">
          <div className="branch-search-query">
            <LibrarySearchField label={t('search.field')} placeholder={t('search.placeholder')} value={query} disabled={opening}
              aria-invalid={queryError ? true : undefined} aria-describedby={queryError ? errorId : undefined}
              change={value => filter({ query: value })} />
            {queryError && <p className="search-query-error" role="alert" id={errorId}>{queryError}</p>}
          </div>
          <div className="branch-search-modes" role="group" aria-label={t('search.match_options')}>
            {matchModes.map(({ key, label, short, symbol }) =>
              <button key={key} type="button" className="quiet" aria-pressed={view[key]} disabled={opening}
                title={t(label)} onClick={() => filter({ [key]: !view[key] })}>
                <span className={key === 'wholeWord' ? 'whole-word-symbol' : undefined} aria-hidden="true">{symbol}</span>
                {t(short)}
              </button>)}
          </div>
        </div>
        <details className="branch-search-filter-panel">
          <DisclosureSummary>
            <span>{t('search.filters')}</span>
            {scopeLabels.length > 0 && <small>{scopeLabels.join(', ')}</small>}
          </DisclosureSummary>
          <div className="branch-search-filters">
            <Dropdown aria-label={t('search.scope')} value={scope} disabled={opening}
              options={Object.entries(scopes).map(([value, name]) => ({ value, label: t(name) }))}
              onChange={value => {
                if (value === 'all' || value === 'turns' || value === 'summaries') filter({ scope: value, status: value === 'turns' && status === 'retained' ? 'all' : status });
              }} />
            <Dropdown aria-label={t('search.status')} value={status} disabled={opening}
              options={Object.entries(statuses).map(([value, name]) => ({ value, label: t(name), disabled: value === 'retained' && scope === 'turns' }))}
              onChange={value => {
                if (value === 'all' || value === 'active' || value === 'archived' || value === 'retained') filter({ status: value });
              }} />
            <label className="checkbox"><input type="checkbox" checked={includeHistorical} disabled={opening || scope === 'turns'}
              onChange={event => filter({ includeHistorical: event.target.checked })} />{t('search.include_historical')}</label>
          </div>
        </details>
      </div>
      <div className="branch-search-content" ref={results}>
        {failure && <ReadFailure message={failure} retry={retry} />}
        {page && page.total > 0 && <button type="button" className="quiet branch-search-skip" disabled={!ready || opening}
          onClick={() => goTo(page.offset, true)}>{t('search.skip_map')}</button>}
        {mapPage && <BranchSearchMap page={mapPage} showMatches={Boolean(page?.total)} selected={activeHit} disabled={opening} choose={index => goTo(index, true)} />}
        {!failedRead && !queryError && <>
          {ready && ready.total > 0 ? <ol className="branch-search-results" aria-label={t('search.results')} start={ready.offset + 1}>
            {ready.hits.map((hit, localIndex) => {
              const index = ready.offset + localIndex;
              const label = hit.kind === 'summary' ? t('search.summary', { level: hit.level, revision: hit.revision })
                : t(hit.part === 'user' ? 'search.turn_user' : 'search.turn_assistant', { turn: hit.firstTurn });
              const previous = ready.hits[localIndex - 1];
              const startsGroup = previous?.kind !== hit.kind || (hit.kind === 'summary' && previous?.kind === 'summary' && previous.level !== hit.level);
              return <li key={index} data-hit={index} tabIndex={-1} aria-current={selected === index || undefined}>
                {startsGroup && <h3 className="branch-search-group">{hit.kind === 'turn' ? t('memory_timeline.turns') : t('search.level_group', { level: hit.level })}</h3>}
                <div className="branch-search-hit-heading">
                  <h4>{label}</h4>
                  <span className="branch-search-status" data-status={hit.status}>{t(statusLabels[hit.status])}</span>
                  {hit.kind === 'summary' && <>
                    <span>{searchTurnRange(hit.firstTurn, hit.lastTurn)}</span>
                    {!hit.latest && <span>{t('search.historical')}</span>}
                  </>}
                </div>
                <p className="branch-search-excerpt">{hit.before}<mark>{hit.match}</mark>{hit.after}</p>
                <div className="branch-search-actions">
                  <button className="quiet" type="button" disabled={opening} onClick={() => void open(hit, index, 'jump')}>
                    <Icon name="ArrowShortForward" />{t('search.jump')}
                  </button>
                  {(hit.kind === 'turn' || hit.latest) && <button className="quiet" type="button" disabled={locked || opening}
                    onClick={() => void open(hit, index, 'edit')}><Icon name="Edit" />{t('search.edit')}</button>}
                  <button className="quiet" type="button" disabled={opening}
                    onClick={() => { reveal.current = 'map'; updateView({ selected: index }); }}>{t('search.locate')}</button>
                </div>
              </li>;
            })}
          </ol> : <div className="branch-search-state">
            <p role="status">{!query ? t('search.initial') : ready ? t('search.empty', { query }) : t('search.loading')}</p>
            {ready?.total === 0 && hasFilters && <button type="button" className="quiet" onClick={() => filter({ scope: 'all', status: 'all', matchCase: false, wholeWord: false, regex: false, includeHistorical: false })}>
              {t('libraries.clear_filters')}
            </button>}
          </div>}
        </>}
      </div>
    </div>
    <footer className="branch-search-footer">
      {page && page.total > 0 && <div role="status">{t('search.matches', { count: page.total })}
        {pages > 1 && <small>{t('search.range', { first: (navigationOffset + 1).toLocaleString(locale()),
          last: Math.min(page.total, navigationOffset + branchSearchPageSize).toLocaleString(locale()), total: page.total.toLocaleString(locale()) })}</small>}
      </div>}
      {pages > 1 && <PageSelector page={Math.floor(navigationOffset / branchSearchPageSize) + 1} total={pages}
        groupLabel={t('search.results')} pageLabel={t('search.page')} selectionIdentity={key}
        choose={number => goTo((number - 1) * branchSearchPageSize, false)} />}
    </footer>
  </ModalDialog>, document.body);
}
