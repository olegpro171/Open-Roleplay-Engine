import { createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { characterLabel, personaLabel, type WorkspaceLibrary } from '../../../shared/library';
import { characterTagIndex, matchesCharacterTags } from '../../../shared/tags';
import { locale, t, useLocale } from '../../localization/localization';
import { popupInput } from '../../platform/input/popup-input';
import { LibrarySearchField } from '../../ui/controls/LibrarySearchField';
import { PageSelector } from '../../ui/controls/PageSelector';
import { DialogActions } from '../../ui/dialogs/DialogActions';
import { ModalDialog } from '../../ui/dialogs/ModalDialog';
import { PickerHeading, PickerSymbol } from '../../ui/dialogs/PickerParts';
import { usePickerDialog } from '../../ui/dialogs/usePickerDialog';
import { CharacterAvatar } from '../../ui/files/Pictures';
import { Icon } from '../../ui/Icon';
import { PersonaIcon } from '../../ui/PersonaIcon';
import { sortLibraryRecords } from './library-sorting';
import { ParticipantTags, RowTags } from './ParticipantTags';

// Shared by New chat, settings and transcript import. A picker needs
// descriptions for search even when the underlying screen only needs names.
export const ParticipantPickerContext = createContext<((open: boolean) => void) | null>(null);
const pageSize = 50;

export function ParticipantPicker({ kind, library, value, initialSearch, opener, required, select, close }: {
  kind: 'characters' | 'personas';
  library: WorkspaceLibrary;
  value: string | null;
  initialSearch: string;
  required: boolean;
  opener: HTMLButtonElement | null;
  select: (id: string | null) => void;
  close: () => void;
}) {
  useLocale();
  const language = locale();
  const title = useId();
  const character = kind === 'characters';
  const setPicking = useContext(ParticipantPickerContext);
  useLayoutEffect(() => {
    setPicking?.(true);
    return () => setPicking?.(false);
  }, [setPicking]);
  const loading = library.view !== 'participants';
  const records = library[kind];
  const label = character ? characterLabel : personaLabel;
  const sorted = useMemo(() => sortLibraryRecords(records, kind, library.dates, label),
    [records, kind, library.dates, label, language]);
  const pictures = useMemo(() => character ? new Map(library.characterPictures.map(picture => [picture.characterId, picture.thumbnailUrl])) : undefined,
    [character, library.characterPictures]);
  const assignments = useMemo(() => character ? characterTagIndex(library.characterTags) : undefined,
    [character, library.characterTags]);
  const catalog = useMemo(() => new Map((character ? library.tags : []).map(tag => [tag.id, tag])), [character, library.tags]);
  const [tagIds, setTagIds] = useState<string[]>([]);
  // A concurrent catalog edit can rename or remove a filter while the dialog is open.
  const filters = useMemo(() => tagIds.filter(id => catalog.has(id)), [tagIds, catalog]);
  const [search, setSearch] = useState(initialSearch);
  const query = search.trim().normalize('NFC').toLowerCase();
  const filtered = !!query || filters.length > 0;
  const results = useMemo(() => {
    if (!filtered) return sorted;
    const matches = (text: string) => text.normalize('NFC').toLowerCase().includes(query);
    return sorted.filter(item => matchesCharacterTags(assignments?.get(item.id), filters)
      && (!query || matches(label(item)) || matches(item.description ?? '')));
  }, [sorted, label, assignments, filters, filtered, query]);
  const [page, setPage] = useState(() => {
    const current = initialSearch ? -1 : sorted.findIndex(item => item.id === value);
    return current < 0 ? 1 : Math.floor(current / pageSize) + 1;
  });
  const total = Math.max(1, Math.ceil(results.length / pageSize));
  const shown = Math.min(page, total);
  const rows = loading ? [] : results.slice((shown - 1) * pageSize, shown * pageSize);
  const list = useRef<HTMLDivElement>(null);
  const mainSearch = useRef<HTMLDivElement>(null);
  const disclosure = useRef<HTMLDetailsElement>(null);
  // Reserve space from the unfiltered library so typing never moves the search field.
  const height = Math.min(880, Math.max(catalog.size ? 560 : 440, 210 + records.length * (character ? 120 : 90)));
  const dialog = usePickerDialog(680, height, opener);
  const [shortPlaceholder, setShortPlaceholder] = useState(false);

  function focusSearch() {
    mainSearch.current?.querySelector('input')?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (popupInput() === 'keyboard') focusSearch();
    const observer = new ResizeObserver(([entry]) => setShortPlaceholder(entry.contentRect.width < 330));
    if (mainSearch.current) observer.observe(mainSearch.current);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!loading) list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [loading]);

  function showPage(next: number) {
    setPage(next);
    if (list.current) list.current.scrollTop = 0;
  }
  function changeSearch(text: string) {
    setSearch(text);
    showPage(1);
  }
  function changeTags(ids: string[]) {
    setTagIds(ids);
    showPage(1);
  }
  function navigate(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      if (disclosure.current?.open) {
        event.preventDefault();
        disclosure.current.open = false;
        disclosure.current.querySelector('summary')?.focus();
      } else if (search) {
        event.preventDefault();
        changeSearch('');
        focusSearch();
      }
      return;
    }
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const searching = target instanceof HTMLInputElement && mainSearch.current?.contains(target);
    if (searching && event.key === 'Enter') {
      event.preventDefault();
      if (rows.length) select(rows[0].id);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.participant-row, .participant-none:enabled'));
    const index = buttons.findIndex(button => button === target);
    if (searching ? event.key !== 'ArrowDown' : index < 0) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : event.key === 'ArrowUp' ? index - 1 : Math.min(index + 1, buttons.length - 1);
    if (next < 0) focusSearch();
    else buttons[next]?.focus();
  }

  const searchLabel = t('participants.search');
  return createPortal(<ModalDialog ref={dialog} className="search-picker participant-picker" aria-labelledby={title}
    onDismiss={close} onKeyDown={navigate}>
    <div className="picker-content">
      <PickerHeading id={title} title={t(character ? 'participants.character' : 'participants.persona')}
        count={loading ? undefined : filtered ? `${results.length} / ${records.length}` : records.length} close={close}
        closeLabel={t(character ? 'participants.close_character' : 'participants.close_persona')} />
      <div className="picker-search participant-tools">
        <div ref={mainSearch} className="participant-search">
          <LibrarySearchField label={searchLabel} placeholder={shortPlaceholder ? t('libraries.search_short') : searchLabel}
            value={search} change={changeSearch} autoComplete="off" autoCapitalize="none" spellCheck={false} />
        </div>
        {catalog.size > 0 && <ParticipantTags disclosure={disclosure} tags={library.tags} selected={filters} change={changeTags} />}
      </div>
      <div className="participant-results" ref={list} role="region" aria-label={t('search.results')}>
        {rows.map((item, index) => {
          const current = item.id === value;
          const preview = (item.description ?? '').trim().slice(0, 500);
          const detail = `${title}-detail-${index}`;
          return <button type="button" key={item.id} className="quiet participant-row" aria-label={label(item)}
            aria-describedby={detail} aria-current={current} onClick={() => select(item.id)}>
            {pictures ? <CharacterAvatar url={pictures.get(item.id)} /> : <span className="participant-mask"><PersonaIcon /></span>}
            <span className="participant-copy">
              <span className="participant-name"><strong>{label(item)}</strong>
                {current && <span className="picker-current">{t(character ? 'participants.current_character' : 'participants.current_persona')}</span>}
              </span>
              <span id={detail} className="participant-detail">
                {preview && <span className="participant-preview">{preview}</span>}
                {assignments && <RowTags assigned={assignments.get(item.id)} catalog={catalog} selected={filters} />}
              </span>
            </span>
            {current && <PickerSymbol selected icon="Check" />}
          </button>;
        })}
        {loading && <p className="participant-loading" role="status">{t('application_settings.loading_records')}</p>}
        {!loading && !rows.length && <div className="participant-empty muted">
          <p role="status">{t(character ? 'participants.no_characters' : 'participants.no_personas')}</p>
          {filtered && <button type="button" className="quiet" onClick={() => {
            if (disclosure.current) disclosure.current.open = false;
            changeSearch('');
            changeTags([]);
            focusSearch();
          }}>{t(character && catalog.size ? 'participants.reset' : 'interface.clear_search')}</button>}
        </div>}
      </div>
      {!loading && total > 1 && <PageSelector page={shown} total={total} groupLabel={t('search.results')} pageLabel={t('search.page')}
        selectionIdentity={JSON.stringify([query, filters])} choose={showPage} />}
      <footer className="participant-footer">
        <DialogActions cancel={<button className="quiet" type="button" onClick={close}>{t('reasoning.close')}</button>}>
          <button className="quiet participant-none" type="button" disabled={required && !value} aria-current={!required && value === null} onClick={() => select(null)}>
            {!required && value === null ? <Icon name="Check" /> : <svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true">
              <g stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9" /><path d="M6 6l12 12" /></g>
            </svg>}
            {t(required ? 'participants.clear_selection' : character ? 'participants.none_character' : 'participants.none_persona')}
          </button>
        </DialogActions>
      </footer>
    </div>
  </ModalDialog>, document.body);
}
