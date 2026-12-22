import type { RunCommand } from '../../../workspace/sync/useWorkspaceCommands';
import { DisclosureSummary } from '../../../ui/DisclosureSummary';
import { LibrarySearchField } from '../../../ui/controls/LibrarySearchField';
import { TagManager } from './TagManager';
import { TagPagination } from '../../../workspace/library/TagPagination';
import { formatMessage, t, useLocale } from '../../../localization/localization';
import { Icon } from '../../../ui/Icon';
import { WarningDetails } from '../../../ui/dialogs/WarningDialog';
import { popupInput, restorePopupFocusAfterEscape, type PopupInput } from '../../../platform/input/popup-input';
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { LibrarySnapshot } from '../../../../shared/library';
import { canonicalTagName, tagLimits, type Tag, type TagPolicy, type TagReview } from '../../../../shared/tags';


export function TagChips({ tags, selected, remove, catalog }: { catalog?: ReadonlyMap<string, Tag>; tags: Tag[]; selected: readonly string[]; remove?: (id: string) => void }) {
  useLocale();
  const byId = useMemo(() => catalog ?? new Map(tags.map(tag => [tag.id, tag])), [tags, catalog]);
  return <div className="tag-chips">{selected.map(id => <span className="tag-chip" key={id}>{byId.get(id)?.name ?? t("tags.unavailable_tag")}{remove && <button type="button" className="quiet" aria-label={t("tags.remove", { value: byId.get(id)?.name ?? t("interface.unavailable_tag") })} onClick={() => remove(id)}><Icon name="Close" /></button>}</span>)}</div>;
}
export function TagChooser({ tags, selected, change, label, disabled = false, showSelected = true, variant = 'assignment', onSearchChange, onPageChange }: { tags: Tag[]; selected: string[]; change: (ids: string[]) => void; label: string; disabled?: boolean; showSelected?: boolean; variant?: 'assignment' | 'filter'; onSearchChange?: (search: string) => void; onPageChange?: () => void }) {
  useLocale();
  const [search, setSearch] = useState(''), [page, setPage] = useState(0);
  const results = useRef<HTMLDivElement>(null);
  const pageScroll = useRef<{ element: HTMLElement; top: number }[]>([]);
  const [resultsMinHeight, setResultsMinHeight] = useState<number>();
  const query = canonicalTagName(search), chosen = useMemo(() => new Set(selected), [selected]);
  const matches = useMemo(() => tags.filter(tag => canonicalTagName(tag.name).includes(query)).sort((a, b) => a.name.localeCompare(b.name)), [tags, query]);
  const last = Math.max(0, Math.ceil(matches.length / tagLimits.page) - 1), shown = Math.min(page, last);
  useLayoutEffect(() => {
    // WebKit can move scrolling ancestors when the old checkbox rows disappear,
    // even when the reserved result area keeps exactly the same dimensions.
    const positions = pageScroll.current;
    pageScroll.current = [];
    for (const { element, top } of positions) element.scrollTo({ top, behavior: 'instant' });
  }, [shown]);
  const controls = <>
    {showSelected && <TagChips tags={tags} selected={selected} remove={id => change(selected.filter(value => value !== id))} />}
    <div className="tag-chooser-search">
      <LibrarySearchField label={t('tags.search_tags')} value={search} disabled={disabled} showLabel={variant === 'assignment'}
        change={next => {
          // Rows, empty notices and pagination share one reserved area during search,
          // so filtering cannot shrink the page and clamp its scroll position.
          if (variant === 'assignment') setResultsMinHeight(next ? results.current?.getBoundingClientRect().height : undefined);
          onSearchChange?.(next);
          setSearch(next); setPage(0);
        }} />
    </div>
    <div className="tag-chooser-results" ref={results} style={{ minHeight: resultsMinHeight }}>
      <div className="tag-options" key={variant === 'filter' ? shown : undefined}>{matches.slice(shown * tagLimits.page, (shown + 1) * tagLimits.page).map(tag => <label className="checkbox" key={tag.id}><input type="checkbox" disabled={disabled} checked={chosen.has(tag.id)} onChange={event => change(event.target.checked ? [...selected, tag.id] : selected.filter(id => id !== tag.id))} /><span className="tag-option-name">{tag.name}</span></label>)}</div>
      {!matches.length && <p className="small muted">{tags.length ? t("tags.no_tags_match_your_search") : t("tags.no_tags_yet_create_one_in_manage")}</p>}
      <TagPagination shown={shown} last={last} disabled={disabled} change={next => {
        const positions: { element: HTMLElement; top: number }[] = [];
        for (let element = results.current?.parentElement; element; element = element.parentElement) {
          if (element.scrollTop > 0) positions.push({ element, top: element.scrollTop });
        }
        pageScroll.current = positions;
        if (variant === 'assignment') setResultsMinHeight(results.current?.getBoundingClientRect().height);
        onPageChange?.();
        setPage(next);
      }} />
    </div>
  </>;
  return variant === 'filter'
    ? <div className="tag-chooser" role="group" aria-label={label} aria-disabled={disabled || undefined}><div className="tag-chooser-title">{label}</div>{controls}</div>
    : <fieldset className="tag-chooser" disabled={disabled}><legend>{label}</legend>{controls}</fieldset>;
}
export function TagFilterMenu({ library, busy, run, selected, change }: { library: LibrarySnapshot; busy: boolean; run: RunCommand; selected: string[]; change: (ids: string[]) => void }) {
  useLocale();
  const [open, setOpen] = useState(false), [manager, setManager] = useState(false);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const openedWith = useRef<PopupInput>('keyboard');
  const [reservedHeight, setReservedHeight] = useState<number>();
  const [position, setPosition] = useState({ left: 0, top: 0, width: 380, maxHeight: 624 });
  const panelId = useId();
  useLayoutEffect(() => {
    if (!open) {
      setReservedHeight(undefined);
      return;
    }
    const row = root.current?.parentElement;
    const workspace = root.current?.closest('.library-workspace');
    if (!row || !workspace) return;
    const mobile = window.matchMedia('(max-width: 800px)');
    const viewport = window.visualViewport;
    const place = () => {
      const topEdge = viewport?.offsetTop ?? 0;
      const leftEdge = viewport?.offsetLeft ?? 0;
      const viewportWidth = viewport?.width ?? innerWidth;
      const bottom = topEdge + (viewport?.height ?? innerHeight);
      const anchor = row.getBoundingClientRect();
      const width = Math.max(0, Math.min(380, mobile.matches ? viewportWidth - 24 : anchor.width));
      const top = mobile.matches ? Math.max(topEdge, workspace.getBoundingClientRect().top) + 12 : anchor.bottom + 8;
      const next = {
        left: mobile.matches ? leftEdge + viewportWidth - width - 12 : anchor.right - width,
        top, width,
        maxHeight: Math.max(0, Math.min(624, bottom - top - 12)),
      };
      setPosition(previous => previous.left === next.left && previous.top === next.top && previous.width === next.width && previous.maxHeight === next.maxHeight ? previous : next);
    };
    const observer = new ResizeObserver(place);
    observer.observe(row);
    observer.observe(workspace);
    place();
    mobile.addEventListener('change', place);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    return () => {
      observer.disconnect();
      mobile.removeEventListener('change', place);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!open || manager) return;
    const interceptOutside = (event: Event) => {
      if (!(event.target instanceof Node) || root.current?.contains(event.target) || panel.current?.contains(event.target)) return;
      // Consume activation before controls receive it, retaining the guard until
      // click completes. Leaving wheel/touch-move events alone preserves native scrolling.
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'click') {
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
      }
    };
    const dismissAfterTab = (event: KeyboardEvent) => {
      if (event.key === 'Tab' && !root.current?.contains(document.activeElement) && !panel.current?.contains(document.activeElement)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      setOpen(false);
      restorePopupFocusAfterEscape(trigger.current, openedWith.current);
    };
    document.addEventListener('pointerdown', interceptOutside, true);
    document.addEventListener('pointerup', interceptOutside, true);
    document.addEventListener('click', interceptOutside, true);
    document.addEventListener('keydown', escape);
    document.addEventListener('keyup', dismissAfterTab);
    return () => {
      document.removeEventListener('pointerdown', interceptOutside, true);
      document.removeEventListener('pointerup', interceptOutside, true);
      document.removeEventListener('click', interceptOutside, true);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('keyup', dismissAfterTab);
    };
  }, [open, manager]);
  return <div className="tag-filter-menu" ref={root} onKeyDown={event => {
    // The panel stays in one portal across viewport changes. Connect its first
    // control to the trigger in both directions without trapping keyboard focus.
    if (event.key === 'Tab' && open && !manager) {
      const first = panel.current?.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)');
      if (!event.shiftKey && event.target === trigger.current && first) {
        event.preventDefault(); first.focus({ preventScroll: true });
      } else if (event.shiftKey && event.target === first) {
        event.preventDefault(); trigger.current?.focus({ preventScroll: true });
      }
    }
  }}>
    <button type="button" className="tag-filter-trigger" ref={trigger} aria-expanded={open} aria-controls={panelId} onClick={() => {
      if (!open) openedWith.current = popupInput();
      setOpen(!open);
    }}>
      {t("character_editor.tags")}{selected.length > 0 && <span className="tag-filter-count">{selected.length}</span>}<Icon name="ArrowShortBottom" />
    </button>
    {open && createPortal(<div id={panelId} ref={panel} className="tag-filter-panel" style={{ ...position, minHeight: reservedHeight === undefined ? undefined : Math.min(reservedHeight, position.maxHeight) }}>
        <TagChooser label={t("tags.filter_characters_by_tags")} tags={library.tags} selected={selected} change={change} showSelected={false} variant="filter" onSearchChange={search => {
          // Reserve the popup rather than its rows: broader searches may grow,
          // while a shorter viewport can still shrink the list around its controls.
          setReservedHeight(search ? panel.current?.getBoundingClientRect().height : undefined);
        }} onPageChange={() => setReservedHeight(panel.current?.getBoundingClientRect().height)} />
        <div className="tag-filter-footer"><button type="button" className="quiet" onClick={() => setManager(true)}>{t("character_editor.manage_tags")}</button></div>
        <button type="button" className="quiet tag-filter-close" aria-label={t("tags.close_filters")} title={t("tags.close_filters")} onClick={() => {
          setOpen(false); trigger.current?.focus({ preventScroll: true });
        }}><Icon name="Close" /></button>
    </div>, document.body)}
    {manager && <TagManager library={library} busy={busy} run={run} close={() => setManager(false)} />}
  </div>;
}
export function TagImportOptions({ review, policy, change, disabled }: { review: TagReview; policy: TagPolicy; change: (policy: TagPolicy) => void; disabled?: boolean }) {
  useLocale();
  const [page, setPage] = useState(0);
  const groupName = useId();
  const candidates = [
    ...review.existing.map(tag => ({ ...tag, statusKey: 'tags.status_existing' as const, eligible: true })),
    ...review.newTags.map(tag => ({ ...tag, statusKey: 'tags.status_new' as const })),
  ];
  const last = Math.max(0, Math.ceil(candidates.length / tagLimits.page) - 1), shown = Math.min(page, last);
  return <div className="tag-import-options">
    <fieldset className="tag-import-policy" disabled={disabled}><legend>{t("tags.import_tags")}</legend>
      <div className="tag-import-modes">{(['all', 'existing', 'none'] as const).map(mode => {
        const label = t(`tags.import_${mode}`);
        const { blocked, blockedMessage } = review.modes[mode];
        const reasonId = `${groupName}-${mode}-blocked`;
        return <label className="radio-option" key={mode}>
          <input type="radio" name={groupName} aria-label={label} checked={policy === mode} disabled={Boolean(blocked)}
            aria-describedby={blocked ? reasonId : undefined} onChange={() => change(mode)} />
          <span>{label}</span>
          {blocked && <small id={reasonId}>{formatMessage(blockedMessage ?? blocked)}</small>}
        </label>;
      })}</div>
    </fieldset>
    {candidates.length > 0 && <details className="tag-review-list"><DisclosureSummary>{t("tags.review_tags")}</DisclosureSummary>
      <table className="tag-review-table" aria-label={t("tags.embedded_tags")}><colgroup><col className="tag-review-name-column" /><col /></colgroup><thead><tr><th scope="col">{t("tags.tag")}</th><th scope="col">{t("tags.status")}</th></tr></thead><tbody>
        {candidates.slice(shown * tagLimits.page, (shown + 1) * tagLimits.page).map(tag => <tr key={tag.sourceIndexes[0]}>
          <td><span className="tag-review-name" title={tag.name} tabIndex={0}>{tag.name}</span></td><td>{t(tag.statusKey)}{!tag.eligible && <small>{t("tags.exceeds_local_limit")}</small>}</td>
        </tr>)}
      </tbody></table>
      {last > 0 && <div className="actions"><button type="button" disabled={!shown} onClick={() => setPage(shown - 1)}>{t("tags.previous_candidates")}</button><span>{shown + 1} / {last + 1}</span><button type="button" disabled={shown === last} onClick={() => setPage(shown + 1)}>{t("tags.next_candidates")}</button></div>}
    </details>}
    {review.notices.length > 0 && <WarningDetails label={t("tags.tag_compatibility_notices", { value: review.notices.length + review.omittedNotices })}>
      <ul className="warning-messages">{review.notices.map((notice, i) => <li key={i}>{formatMessage(review.noticeMessages?.[i] ?? notice)}</li>)}</ul>
      {review.omittedNotices > 0 && <p>{t("tags.additional_notices_omitted", { omittedNotices: review.omittedNotices })}</p>}
    </WarningDetails>}
  </div>;
}

function tagImportSummary({ assign, create, blocked }: TagReview['modes'][TagPolicy]) {
  if (blocked) return t('tags.choose_available_option');
  if (!assign) return t('tags.no_tags_added');
  if (!create) return t('tags.assign_existing', { count: assign });
  if (assign === create) return t('tags.create_and_assign', { count: create });
  return t('tags.assign_and_create', { count: assign - create, create });
}

export function TagImportActions({ effect, children }: { effect: TagReview['modes'][TagPolicy] | null; children: ReactNode }) {
  useLocale();
  return <div className="tag-import-footer">
    <div className="actions">{children}</div>
    {effect && <p className="small" role="status">{tagImportSummary(effect)}</p>}
  </div>;
}
