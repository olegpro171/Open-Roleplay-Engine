import type { RunCommand } from '../../../workspace/sync/useWorkspaceCommands';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { WorkspaceLibrary } from '../../../../shared/library';
import { canonicalTagName, normalizeTagName, tagLimits, type Tag } from '../../../../shared/tags';
import { api, ApiError, datasetChanged, NetworkError } from '../../../platform/api';
import { ConfirmationDialog } from '../../../ui/dialogs/Confirmation';
import { Dropdown } from '../../../ui/controls/Dropdown';
import { openModal } from '../../../ui/dialogs/dialog-focus';
import { Icon } from '../../../ui/Icon';
import { LibrarySearchField } from '../../../ui/controls/LibrarySearchField';
import { errorText, locale, message, t, useLocale, useTextState } from '../../../localization/localization';
import { ModalDialog } from '../../../ui/dialogs/ModalDialog';
import { DialogActions } from '../../../ui/dialogs/DialogActions';
import { popupInput } from '../../../platform/input/popup-input';
import { TagPagination } from '../../../workspace/library/TagPagination';

export type TagCommit = (before: number, after: number, snapshot: WorkspaceLibrary, deletedIds?: ReadonlySet<string>) => void;
type Props = {
  library: WorkspaceLibrary; busy: boolean; run: RunCommand;
  committed?: TagCommit; close: () => void;
};
type NameDraft = { name: string; target?: { id: string; revision: number } };
type DeletionReview = { revision: number; ids: string[]; names: string[]; characters: number };
const previewLimit = 5;

export function TagManager({ library, busy, run, committed, close }: Props) {
  useLocale();
  const titleId = useId(), language = locale();
  const dialog = useRef<HTMLDialogElement>(null), catalog = useRef<HTMLDivElement>(null);
  const pageCheckbox = useRef<HTMLInputElement>(null), nameInput = useRef<HTMLInputElement>(null);
  const nameOpener = useRef<HTMLButtonElement | null>(null);
  const [search, setSearch] = useState(''), [usage, setUsage] = useState('all'), [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState<NameDraft | null>(null);
  const [review, setReview] = useState<DeletionReview | null>(null);
  const [pending, setPending] = useState(false), [error, setError] = useTextState(''), [status, setStatus] = useTextState('');
  const sorted = useMemo(() => {
    const collator = new Intl.Collator(language);
    return [...library.tags].sort((a, b) => collator.compare(a.name, b.name) || a.id.localeCompare(b.id));
  }, [library.tags, language]);
  const query = canonicalTagName(search);
  const matches = useMemo(() => sorted.filter(tag => canonicalTagName(tag.name).includes(query)
    && (usage === 'all' || tag.usageCount === (usage === 'unused' ? 0 : 1))), [sorted, query, usage]);
  const last = Math.max(0, Math.ceil(matches.length / tagLimits.page) - 1), shown = Math.min(page, last);
  const visible = matches.slice(shown * tagLimits.page, (shown + 1) * tagLimits.page);
  const chosen = sorted.filter(tag => selected.has(tag.id));
  const selectedTag = chosen.length === 1 ? chosen[0] : undefined;
  const selectedHere = visible.filter(tag => selected.has(tag.id)).length, offPage = chosen.length - selectedHere;
  const pageChecked = visible.length > 0 && selectedHere === visible.length;
  const locked = busy || pending, editing = draft !== null, selectionLocked = locked || editing;
  const staleReview = review !== null && review.revision !== library.revision;
  const staleName = draft?.target !== undefined && draft.target.revision !== library.revision;
  useLayoutEffect(() => openModal(dialog.current), []);
  useLayoutEffect(() => { catalog.current?.scrollTo({ top: 0 }); }, [shown, query, usage]);
  useLayoutEffect(() => {
    if (pageCheckbox.current) pageCheckbox.current.indeterminate = selectedHere > 0 && !pageChecked;
  }, [selectedHere, pageChecked]);
  useLayoutEffect(() => {
    if (editing) {
      if (popupInput() === 'keyboard') nameInput.current?.select();
    } else if (nameOpener.current) {
      if (popupInput() === 'keyboard') nameOpener.current.focus({ preventScroll: true });
      nameOpener.current = null;
    }
  }, [editing]);

  function selectTags(tags: Tag[], checked: boolean) {
    setStatus(''); setReview(null);
    setSelected(previous => {
      const next = new Set(previous);
      for (const tag of tags) {
        if (checked) next.add(tag.id);
        else next.delete(tag.id);
      }
      return next;
    });
  }
  function clearSelection() {
    setSelected(new Set()); setReview(null); setStatus('');
    if (popupInput() === 'keyboard') dialog.current?.querySelector('h2')?.focus({ preventScroll: true });
  }
  function edit(opener: HTMLButtonElement, tag?: Tag) {
    nameOpener.current = opener;
    setError(''); setStatus(''); setReview(null);
    setDraft(tag ? { name: tag.name, target: { id: tag.id, revision: library.revision } } : { name: '' });
  }
  function reviewDeletion() {
    setStatus(''); setError('');
    const characters = new Set<string>();
    for (const link of library.characterTags) {
      if (selected.has(link.tagId)) characters.add(link.characterId);
    }
    setReview({ revision: library.revision, ids: chosen.map(tag => tag.id),
      names: chosen.slice(0, previewLimit).map(tag => tag.name), characters: characters.size });
  }
  async function mutate(method: string, path: string, body: { revision: number; name?: string; tagIds?: string[] }) {
    if (locked) return false;
    setPending(true); setError(''); setStatus('');
    const deletedIds = body.tagIds && new Set(body.tagIds);
    try {
      let rejected = false;
      const refreshed = await run(async () => {
        try {
          const result = await api<{ revision: number }>(path, method, body);
          if (committed) {
            const snapshot = await api<WorkspaceLibrary>('/library?view=index');
            committed(body.revision, result.revision, snapshot, deletedIds);
          }
        } catch (cause) {
          if (deletedIds && (cause instanceof NetworkError || (cause instanceof ApiError && cause.status >= 500))) {
            // A lost response can follow a committed batch. Verify its complete effect
            // at the single expected revision before advancing an open character draft.
            const snapshot = await api<WorkspaceLibrary>('/library?view=index').catch(() => null);
            if (!datasetChanged() && snapshot?.revision === body.revision + 1
              && snapshot.tags.length === library.tags.length - deletedIds.size
              && snapshot.tags.every(tag => !deletedIds.has(tag.id))) {
              committed?.(body.revision, snapshot.revision, snapshot, deletedIds);
              return;
            }
          }
          setError(deletedIds && cause instanceof ApiError && cause.code === 'revision_conflict'
            ? message('tags.review_changed') : errorText(cause, message('tags.could_not_save_tags')));
          rejected = true;
        }
      });
      return refreshed && !rejected;
    } finally { setPending(false); }
  }
  async function saveName() {
    if (!draft || staleName) return;
    const target = draft.target;
    if (await mutate(target ? 'PUT' : 'POST', target ? `/library/tags/${encodeURIComponent(target.id)}` : '/library/tags', {
      revision: target?.revision ?? library.revision, name: draft.name,
    })) {
      setStatus(message(target ? 'tags.renamed' : 'tags.created', { name: normalizeTagName(draft.name) }));
      setDraft(null);
    }
  }
  async function deleteReviewed() {
    if (!review || staleReview) return;
    setReview(null);
    if (await mutate('POST', '/library/tags/delete', { revision: review.revision, tagIds: review.ids })) {
      setSelected(new Set()); setStatus(message('tags.deleted', { count: review.ids.length }));
      if (popupInput() === 'keyboard') dialog.current?.querySelector('h2')?.focus({ preventScroll: true });
    }
  }

  return <ModalDialog ref={dialog} className="catalog-dialog tag-manager" aria-labelledby={titleId}
    onDismiss={reason => {
      if (pending) return;
      if (reason === 'escape' && editing) { setDraft(null); setError(''); }
      else close();
    }}>
    <header className="catalog-dialog-heading">
      <div className="tag-manager-title"><h2 id={titleId}>{t('character_editor.manage_tags')}</h2>
        <span className="small muted">{t('tags.catalog_count', { count: sorted.length })}</span></div>
      <button type="button" className="quiet" aria-label={t('tags.close_tag_manager')} disabled={pending} onClick={close}><Icon name="Close" /></button>
    </header>
    <div className="tag-manager-controls">
      <div className="tag-manager-tools">
        <LibrarySearchField label={t('tags.search_catalog')} value={search} change={value => { setSearch(value); setPage(0); }} />
        <Dropdown aria-label={t('tags.filter_usage')} value={usage} onChange={value => { setUsage(value); setPage(0); }}
          options={[{ value: 'all', label: t('tags.all_usage') }, { value: 'unused', label: t('tags.unused') }, { value: 'once', label: t('tags.used_once') }]} />
        <button type="button" className="secondary" disabled={selectionLocked} onClick={event => edit(event.currentTarget)}>{t('tags.new_tag')}</button>
      </div>
      {draft && <form className="tag-name-form" onSubmit={event => { event.preventDefault(); void saveName(); }}>
        <label>{t(draft.target ? 'tags.rename_tag' : 'tags.new_tag_name')}
          <input ref={nameInput} required disabled={pending} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
        <DialogActions cancel={<button type="button" className="quiet" disabled={pending} onClick={() => { setDraft(null); setError(''); }}>{t('character_import.cancel')}</button>}>
          <button disabled={locked || staleName}>{t(draft.target ? 'tags.save_tag_name' : 'tags.create_tag')}</button>
        </DialogActions>
        {staleName && <p role="status">{t('tags.the_catalog_changed_your_draft_remains_here')}</p>}
      </form>}
      {error && <p role="alert">{error}</p>}
      {staleReview && <p role="status">{t('tags.review_changed')}</p>}
    </div>
    <div className="tag-manager-page">
      <label className="checkbox"><input ref={pageCheckbox} type="checkbox" checked={pageChecked} disabled={selectionLocked || !visible.length}
        onChange={event => selectTags(visible, event.target.checked)} />{t('tags.select_page')}</label>
      {last > 0 && <button type="button" className="quiet"
        disabled={selectionLocked || !pageChecked || matches.every(tag => selected.has(tag.id))}
        onClick={() => {
          selectTags(matches, true);
          if (popupInput() === 'keyboard') pageCheckbox.current?.focus({ preventScroll: true });
        }}>{t('tags.select_all_matches', { count: matches.length })}</button>}
      <span className="small muted">{t('tags.characters_per_tag')}</span>
    </div>
    <div className="tag-catalog" ref={catalog}><div className="tag-catalog-grid">
      {visible.map(tag => <label className="checkbox tag-catalog-row" key={tag.id}>
        <input type="checkbox" aria-label={tag.name} aria-description={t('tags.character_count', { count: tag.usageCount })}
          checked={selected.has(tag.id)} disabled={selectionLocked} onChange={event => selectTags([tag], event.target.checked)} />
        <span>{tag.name}</span><small aria-hidden="true">{tag.usageCount}</small>
      </label>)}
    </div>
      {!matches.length && <p className="muted tag-manager-empty">{t(sorted.length ? 'tags.no_matches' : 'tags.no_tags_yet_create_your_first_tag')}</p>}
    </div>
    <footer className="tag-manager-footer">
      <div className="tag-manager-selection">
        <span role="status">{t('tags.selected', { count: chosen.length })}{offPage > 0 && <> ({t('tags.off_page', { count: offPage })})</>}</span>
      </div>
      {sorted.length > 0 && <div className="tag-manager-actions">
        <button type="button" className="quiet" disabled={selectionLocked || !chosen.length} onClick={clearSelection}>{t('tags.clear')}</button>
        <button type="button" className="secondary" disabled={selectionLocked || !selectedTag}
          onClick={event => { if (selectedTag) edit(event.currentTarget, selectedTag); }}>{t('tags.rename_2')}</button>
        <button type="button" className="secondary tag-delete-action" disabled={selectionLocked || !chosen.length}
          aria-label={chosen.length ? t('tags.delete_count', { count: chosen.length }) : undefined} onClick={reviewDeletion}>
          <Icon name="TrashOutline" />{t('libraries.delete_2')}
        </button>
      </div>}
      {(query || usage !== 'all' || last > 0) && <div className="tag-manager-results">
        {(query || usage !== 'all') && <span className="small muted">{t('tags.found_count', { count: matches.length })}</span>}
        <TagPagination shown={shown} last={last} disabled={pending} change={setPage} />
      </div>}
      {status && <span className="small muted tag-manager-status" role="status">{status}</span>}
    </footer>
    {review && !staleReview && <ConfirmationDialog cancel={() => setReview(null)} confirm={() => { void deleteReviewed(); }}
      request={{
        title: message('tags.confirm_delete', { count: review.ids.length }),
        message: review.characters ? message('tags.delete_impact', { count: review.characters }) : message('tags.delete_unused'),
        actionLabel: message('tags.delete_count', { count: review.ids.length }), confirmOnEnter: true,
        details: <ul className="tag-delete-preview">{review.names.map(name => <li key={name}>{name}</li>)}
          {review.ids.length > review.names.length && <li className="muted">{t('tags.and_more', { count: review.ids.length - review.names.length })}</li>}
        </ul>,
      }} />}
  </ModalDialog>;
}
