import { Fragment, useMemo, useState, type RefObject } from 'react';
import { canonicalTagName, tagLimits, type Tag } from '../../../shared/tags';
import { locale, t, useLocale } from '../../localization/localization';
import { LibrarySearchField } from '../../ui/controls/LibrarySearchField';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { Icon } from '../../ui/Icon';
import { TagPagination } from './TagPagination';

export function ParticipantTags({ disclosure, tags, selected, change }: {
  disclosure: RefObject<HTMLDetailsElement | null>;
  tags: Tag[];
  selected: string[];
  change: (ids: string[]) => void;
}) {
  useLocale();
  const language = locale();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const chosen = useMemo(() => new Set(selected), [selected]);
  const sorted = useMemo(() => [...tags].sort((a, b) => a.name.localeCompare(b.name, language)), [tags, language]);
  const query = canonicalTagName(search);
  const matches = query ? sorted.filter(tag => canonicalTagName(tag.name).includes(query)) : sorted;
  const last = Math.max(0, Math.ceil(matches.length / tagLimits.page) - 1);
  const shown = Math.min(page, last);
  const options = matches.slice(shown * tagLimits.page, (shown + 1) * tagLimits.page);
  const applied = sorted.filter(tag => chosen.has(tag.id));
  // Keep active filters reachable even when the tag search or page hides their options.
  const other = applied.filter(tag => !options.includes(tag));
  const toggle = (id: string) => change(chosen.has(id) ? selected.filter(active => active !== id) : [...selected, id]);
  const focusToggle = () => disclosure.current?.querySelector('summary')?.focus({ preventScroll: true });
  const clear = <button type="button" className="quiet participant-clear" onClick={() => {
    change([]);
    setSearch('');
    setPage(0);
    if (open) disclosure.current?.querySelector('input')?.focus({ preventScroll: true });
    else focusToggle();
  }}>{t('participants.clear_tags')}</button>;

  return <>
    <details ref={disclosure} className="participant-tags-toggle" onToggle={event => {
      setOpen(event.currentTarget.open);
      setSearch('');
      setPage(0);
    }}>
      <DisclosureSummary aria-label={t('character_editor.tags')} aria-description={t('tags.selected', { count: selected.length })}>
        <span className="participant-tags-label">
          <Icon name="TagOutline" /><span>{t('character_editor.tags')}</span>
          {!!selected.length && <span className="participant-tag-count">{selected.length}</span>}
        </span>
      </DisclosureSummary>
      {open && <div className="participant-tags" role="group" aria-label={t('participants.all_tags')}>
        <div className="participant-tag-search" onKeyDown={event => {
          if (event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)) return;
          if (event.key === 'Enter' && matches.length === 1) {
            event.preventDefault();
            toggle(matches[0].id);
          } else if (event.key === 'Escape' && search) {
            event.preventDefault();
            setSearch('');
            setPage(0);
          }
        }}>
          <LibrarySearchField label={t('tags.search_tags')} clearLabel={t('participants.clear_tag_search')}
            value={search} change={text => { setSearch(text); setPage(0); }} autoComplete="off"
            autoCapitalize="none" spellCheck={false} maxLength={tagLimits.name} />
          {!!selected.length && clear}
        </div>
        <div className="participant-chips" key={query + '/' + shown}>
          {[...other, ...options].map(tag => <button type="button" key={tag.id} className="participant-chip"
            aria-pressed={chosen.has(tag.id)} onClick={() => {
              toggle(tag.id);
              if (!options.includes(tag)) disclosure.current?.querySelector('input')?.focus();
            }}>
            {chosen.has(tag.id) && <Icon name="Check" />}{tag.name}
          </button>)}
          {!matches.length && <span className="small muted" role="status">{t('tags.no_tags_match_your_search')}</span>}
        </div>
        <TagPagination shown={shown} last={last} change={setPage} />
      </div>}
    </details>
    {!open && !!applied.length && <div className="participant-applied">
      <div className="participant-chips">
        {applied.map(tag => <button type="button" key={tag.id} className="participant-chip"
          aria-label={t('participants.remove_tag', { name: tag.name })} onClick={() => { toggle(tag.id); focusToggle(); }}>
          {tag.name}<Icon name="Close" />
        </button>)}
      </div>
      {applied.length > 1 && clear}
    </div>}
  </>;
}

export function RowTags({ assigned, catalog, selected }: {
  assigned?: ReadonlySet<string>;
  catalog: ReadonlyMap<string, Tag>;
  selected: readonly string[];
}) {
  if (!assigned?.size) return null;
  const tags = Array.from(assigned).flatMap(id => catalog.get(id) ?? []);
  if (!tags.length) return null;
  return <span className="participant-row-tags">
    <Icon name="TagOutline" />
    <span>{tags.map((tag, index) => <Fragment key={tag.id}>
      {index > 0 && ', '}{selected.includes(tag.id) ? <b>{tag.name}</b> : tag.name}
    </Fragment>)}</span>
  </span>;
}
