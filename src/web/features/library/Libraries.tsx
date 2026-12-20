import { lazy, Fragment, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEventHandler } from 'react';
import { LibraryHeader, LibraryCreateButton, libraryIcons, libraryScroller } from './LibraryHeader';
import { type LibraryEditing, type LibraryEditorView, type LibraryRecord, type Run, type LibraryCategory, newEditor, savedEditor } from './library-editing';
import type { LibraryDestination, SetupParticipant } from './library-navigation';
import { LibraryEditor } from './LibraryEditor';
import { readImportedPrompt } from './presets/import-prompt';
import { useWorkspaceReads } from '../../workspace/sync/retained-reads';
import { actionShortcutProps } from '../../platform/input/action-shortcuts';
import { cardShortcutProps, sectionKeys, useLibraryShortcuts } from './library-shortcuts';
import { type LibrarySaveReceipt, StaleLibraryDraft } from './LibraryDraft';
import { parseLibraryJson } from './library-import-json';
import { LibraryImport, LibraryImportError } from '../../ui/files/LibraryImport';
import { ActionMenu } from '../../ui/controls/ActionMenu';
import { LibrarySearchField } from '../../ui/controls/LibrarySearchField';
import { type MessageText, LocalizedError, errorText, t, message as msg, useLocale, locale, currentPack } from '../../localization/localization';
import { newLibraryLabel, searchLibraryLabel, sortLibraryLabel, libraryLabel } from '../../localization/localization-labels';
import { librarySortSchema, readLibrarySort, sortLibraryItems, sortLibraryRecords, sortOptions } from './library-sorting';
import { chatGroupId, preferredBranch } from '../../workspace/chat-selection';
import { ChatCardActivity } from './ChatCardActivity';
import type { ChatPreviewAppearance } from '../../ui/text/ChatTextPreview';
import { newId } from '../../platform/uuid';
import { Icon } from '../../ui/Icon';
import type { ChatDefaultsStatus, ChatDefaultKind } from '../../../shared/chat-defaults';
import { useConfirmation } from '../../ui/dialogs/Confirmation';
import { LibraryDeletionDialog, readDeletionRetry, type LibraryDeletionTarget } from './LibraryDeletionDialog';
import { WarningActions, WarningDialog } from '../../ui/dialogs/WarningDialog';
import { CharacterAvatar, PictureSquare } from '../../ui/files/Pictures';
import { PresetUpdateDot } from '../../ui/PresetUpdateDot';
import { LibraryCard } from './LibraryCard';
import { characterLabel, type ChatSummary, type LibraryKind, type LibrarySnapshot, type Saved } from '../../../shared/library';
import { TranscriptImport } from '../chat-setup/TranscriptImport';
import { CharacterImport } from './characters/CharacterImport';
import { ConnectionFileDialog, type ConnectionFileAction } from './connections/ConnectionFileDialog';
import { CharacterEditor } from './characters/CharacterEditor';
import { EditorActionsTarget } from '../../ui/editors/EditorActions';
import type { LeaveEditor } from '../../ui/editors/EditorLeaveGuard';
import { TagChips, TagFilterMenu } from './characters/Tags';
import { characterTagIndex, matchesCharacterTags } from '../../../shared/tags';
import { api, ApiError, datasetEpoch } from '../../platform/api';
import { Dropdown, FadingLabel } from '../../ui/controls/Controls';
import type { LoreDiagnostic } from '../../../shared/lorebook';
import { LorebookEditor, LorebookImport, LoreDiagnostics } from './lorebooks/LorebookEditor';
import type { LibraryDraft, SetupReturn } from './library-draft';

const ConnectionEditor = lazy(() => import('./connections/ConnectionEditor').then(module => ({ default: module.ConnectionEditor })));

function libraryCardDescription(section: LibraryKind, item: LibraryRecord): string {
  if ('model' in item) return item.model;
  const description = 'description' in item ? item.description : '';
  return section === 'personas' && !description.trim() ? t('libraries.no_description') : description;
}

function libraryCardDetails(item: LibraryRecord, promptTextTokens: number | undefined): string | undefined {
  if ('entries' in item) {
    const total = item.entries.length;
    const enabled = item.entries.filter(entry => entry.enabled).length;
    return enabled === total
      ? t('libraries.entry_count', { count: total })
      : t('libraries.entries_enabled', { length: total, length2: enabled });
  }
  if ('blocks' in item) {
    const count = item.blocks.length;
    return promptTextTokens === undefined
      ? t('libraries.block_count', { count })
      : t('libraries.prompt_card_count', { count, tokens: promptTextTokens.toLocaleString(locale()) });
  }
  if ('minTail' in item) return t(item.minTailTokens === undefined ? 'libraries.minimum_tail_batch' : 'libraries.minimum_token_tail_batch', { minTail: item.minTailTokens ?? item.minTail, batchSize: item.batchSize });
}

const libraryCategories = ['chats', 'characters', 'personas', 'lorebooks', 'prompts', 'connections', 'contexts'] as const satisfies readonly LibraryCategory[];

function lastLibrarySection(): LibraryCategory {
  try {
    const value = localStorage.getItem('roleplay-library-section');
    return libraryCategories.find(category => category === value) ?? 'chats';
  } catch { return 'chats'; }
}
function download(value: unknown, name: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function matchesSearch(value: string, query: string): boolean {
  return value.normalize('NFC').toLowerCase().includes(query);
}
function matchesLibraryRecord(record: LibraryRecord, query: string): boolean {
  if (!query || matchesSearch(record.name, query)) return true;
  const matches = (value: string) => matchesSearch(value, query);
  if ('titleComment' in record && record.titleComment && matches(record.titleComment)) return true;
  if ('description' in record && matches(record.description)) return true;
  if ('model' in record && matches(record.model)) return true;
  return 'entries' in record && record.entries.some(entry => matches(entry.name) || matches(entry.comment) || matches(entry.content) || entry.keys.some(matches) || entry.secondaryKeys.some(matches));
}
export function Libraries({ desktop, library, defaults, appearance, currentBranchId, branchSelections, busy, run, openChat, openNewChat, initialTarget, recoveredDraft, leaveEditor, clearDraft, setupFinished }: {
  desktop: boolean;
  library: LibrarySnapshot;
  defaults: ChatDefaultsStatus;
  appearance: ChatPreviewAppearance;
  currentBranchId: string | null;
  branchSelections: ReadonlyMap<string, string>;
  busy: boolean;
  run: Run;
  openChat: (id: string, destination?: 'story' | 'settings') => void;
  openNewChat: () => void;
  initialTarget?: LibraryDestination | null;
  recoveredDraft: LibraryDraft | null;
  leaveEditor: LeaveEditor;
  clearDraft: () => void;
  setupFinished: (destination: SetupReturn, participant?: SetupParticipant) => void;
}) {
  useLocale();
  const [recovery, setRecovery] = useState(recoveredDraft);
  const [section, setSection] = useState<LibraryCategory>(recovery?.editor.kind ?? initialTarget?.kind ?? lastLibrarySection);
  useEffect(() => {
    try { localStorage.setItem('roleplay-library-section', section); }
    catch { /* Navigation still works when browser storage is unavailable. */ }
  }, [section]);
  const [sorts, setSorts] = useState(() => ({
    chats: readLibrarySort('chats'), personas: readLibrarySort('personas'), characters: readLibrarySort('characters'),
    lorebooks: readLibrarySort('lorebooks'), prompts: readLibrarySort('prompts'), connections: readLibrarySort('connections'), contexts: readLibrarySort('contexts'),
  }));
  const sort = sorts[section];
  function changeSort(value: string) {
    const result = librarySortSchema.safeParse(value);
    if (!result.success || !sortOptions(section).some(option => option.value === result.data)) return;
    setSorts(previous => ({ ...previous, [section]: result.data }));
    try { localStorage.setItem(`roleplay-library-sort-${section}`, result.data); }
    catch { /* Keep the current choice for this visit if storage is unavailable. */ }
  }
  const confirmAction = useConfirmation(section);
  const [editing, setEditing] = useState<LibraryEditing | null>(() => {
    if (recovery) {
      const { kind, id, revision } = recovery.editor;
      if (recovery.epoch !== datasetEpoch() || revision !== library.revision) return null;
      const returnTo = 'returnTo' in recovery.editor ? recovery.editor.returnTo : undefined;
      if (id) return savedEditor(library, kind, id, returnTo);
      return { ...newEditor(kind, revision), returnTo };
    }
    if (!initialTarget) return null;
    if ('id' in initialTarget) {
      const returnTo = 'returnTo' in initialTarget ? initialTarget.returnTo : undefined;
      return savedEditor(library, initialTarget.kind, initialTarget.id, returnTo);
    }
    if (initialTarget.action === 'create') return { ...newEditor(initialTarget.kind, library.revision), returnTo: initialTarget.returnTo };
    return null;
  });
  const staleRecovery = !editing && recovery;
  const editorOpen = Boolean(editing || staleRecovery);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [keptSave, setKeptSave] = useState<{ editor: LibraryEditing; receipt: LibrarySaveReceipt; view?: LibraryEditorView } | null>(null);
  const [editorVisit, setEditorVisit] = useState(0);
  useLayoutEffect(() => {
    if (!keptSave || editing !== keptSave.editor) return;
    if (library.revision < keptSave.receipt.libraryRevision) return;
    const saved = savedEditor(library, editing.kind, keptSave.receipt.id, editing.returnTo);
    setKeptSave(null);
    if (!saved) return;
    clearDraft();
    setRecovery(null);
    setEditorVisit(visit => visit + 1);
    setEditing({ ...saved, listScrollTop: editing.listScrollTop, view: keptSave.view });
  }, [keptSave, editing, library, clearDraft]);
  function closeEditor() {
    if (!mounted.current) return;
    clearDraft();
    setRecovery(null);
    setEditing(null);
    setKeptSave(null);
  }
  function finishEditor(participant?: SetupParticipant) {
    if (!mounted.current) return;
    closeEditor();
    const destination = editing?.returnTo ?? (recovery && 'returnTo' in recovery.editor ? recovery.editor.returnTo : undefined);
    if (destination) setupFinished(destination, participant);
  }
  const cancelEditor: MouseEventHandler<HTMLButtonElement> = event => leaveEditor(() => finishEditor(), { returnFocus: event.currentTarget });
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null);
  const layout = useRef<HTMLElement>(null);
  useLibraryShortcuts(layout, editorOpen);
  const panel = useRef<HTMLElement>(null);
  const categoryTrigger = useRef<HTMLButtonElement>(null);
  const previousEditor = useRef(editing);
  const previousSection = useRef(section);
  useLayoutEffect(() => {
    const closedEditor = previousEditor.current;
    const changedSection = previousSection.current !== section;
    previousEditor.current = editing;
    previousSection.current = section;
    if (!closedEditor || editing) {
      if (changedSection) libraryScroller(panel.current)?.scrollTo({ left: 0, top: 0, behavior: 'instant' });
      return;
    }
    const scroller = libraryScroller(panel.current);
    if (!scroller) return;
    const top = closedEditor.kind === section ? closedEditor.listScrollTop ?? 0 : 0;
    const overflow = scroller.style.overflow;
    // Stop editor momentum for one frame before restoring the list. Keep
    // classic scrollbar gutters during that frame: clip would discard them.
    scroller.style.overflow = scroller.offsetWidth > scroller.clientWidth ? 'hidden' : 'clip';
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        scroller.style.overflow = overflow;
        scroller.scrollTo({ left: 0, top, behavior: 'instant' });
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      scroller.style.overflow = overflow;
    };
  }, [editing, section]);
  const [deletion, setDeletion] = useState<LibraryDeletionTarget | null>(() => readDeletionRetry()?.target ?? null);
  const [connectionFile, setConnectionFile] = useState<ConnectionFileAction | null>(null);
  const [diagnostics, setDiagnostics] = useState<LoreDiagnostic[]>([]);
  const browsing = useWorkspaceReads();
  const [searches, setSearches] = useState(browsing.searches);
  const search = searches[section] ?? '';
  function setSearch(value: string) {
    browsing.searches = { ...browsing.searches, [section]: value };
    setSearches(browsing.searches);
  }
  const [warning, setWarning] = useState<{ message: MessageText; returnFocus?: HTMLElement | null } | null>(null);
  const [importFailure, setImportFailure] = useState<{ section: LibraryCategory; message: MessageText } | null>(null);
  async function importFile<T>(read: () => Promise<T>, commit: (value: T) => Promise<void>) {
    setImportFailure(null);
    let committed = false;
    const refreshed = await run(async () => {
      let value: T;
      try { value = await read(); }
      catch (error) { setImportFailure({ section, message: errorText(error) }); return; }
      try {
        await commit(value);
        committed = true;
      }
      catch (error) {
        if (!(error instanceof ApiError) || (error.status !== 400 && error.status !== 422)) throw error;
        setImportFailure({ section, message: errorText(error) });
      }
    });
    return committed && refreshed;
  }
  const presetImportTrigger = useRef<HTMLButtonElement>(null);
  const [pendingBook, setPendingBook] = useState<string | null>(null);
  const [filters, setFilters] = useState(browsing.characterFilters);
  useLayoutEffect(() => { browsing.characterFilters = filters; }, [browsing, filters]);
  function changeSection(kind: LibraryCategory, returnFocus?: HTMLElement) {
    leaveEditor(() => {
      setSection(kind);
      setImportFailure(null);
      closeEditor();
      setDiagnostics([]);
    }, { returnFocus });
  }
  const pictureIndex = useMemo(() => new Map(library.characterPictures.map(picture => [picture.characterId, picture])), [library.characterPictures]);
  const tagCatalog = useMemo(() => new Map(library.tags.map(tag => [tag.id, tag])), [library.tags]);
  const tagIndex = useMemo(() => characterTagIndex(library.characterTags), [library.characterTags]);
  useEffect(() => { const ids = new Set(library.tags.map(tag => tag.id)); setFilters(previous => previous.filter(id => ids.has(id))); }, [library.tags]);
  const query = search.normalize('NFC').toLowerCase();
  const visibleChats = useMemo(() => {
    const groups = new Map<string, ChatSummary[]>();
    for (const branch of library.chats) {
      const id = chatGroupId(branch);
      const siblings = groups.get(id);
      if (siblings) siblings.push(branch);
      else groups.set(id, [branch]);
    }
    const cards = [];
    for (const [id, branches] of groups) {
      const branch = preferredBranch(branches, branchSelections.get(id));
      if (!branch || !matchesSearch(branch.title, query)) continue;
      const lastMessageAt = branches.reduce<string | null>((latest, item) =>
        item.lastMessageAt && (!latest || item.lastMessageAt > latest) ? item.lastMessageAt : latest, null);
      cards.push({ id, branch, branches, lastMessageAt, running: branches.some(item => item.running) });
    }
    return sortLibraryItems(cards, sort, card => card.branch.title, card => ({
      createdAt: card.branch.createdAt, updatedAt: card.branch.updatedAt, lastMessageAt: card.lastMessageAt,
    }));
  }, [library.chats, branchSelections, query, sort]);
  const displayLanguage = currentPack();
  const chatDateFormat = useMemo(() => new Intl.DateTimeFormat(displayLanguage.locale, {
    dateStyle: 'medium', timeStyle: 'short',
  }), [displayLanguage.locale]);
  const visibleRecords = useMemo<Saved<LibraryRecord>[]>(() => {
    if (section === 'chats') return [];
    return sortLibraryItems(library[section].filter(record => matchesLibraryRecord(record, query)
      && (section !== 'characters' || matchesCharacterTags(tagIndex.get(record.id), filters))), sort, record => characterLabel(record), record => library.dates[record.id]);
  }, [section, library, query, tagIndex, filters, sort, displayLanguage]);
  useEffect(() => {
    if (!pendingBook) return;
    const book = library.lorebooks.find(item => item.id === pendingBook);
    if (!book) return;
    const { id, revision: _revision, ...data } = book;
    setSection('lorebooks'); setEditing({ kind: 'lorebooks', id, revision: library.revision, data }); setPendingBook(null);
  }, [pendingBook, library]);
  function openBook(id: string, returnFocus: HTMLElement) {
    const book = savedEditor(library, 'lorebooks', id);
    if (!book) { setWarning({ message: msg("libraries.the_lorebook_is_not_yet_loaded_reopen") }); return; }
    leaveEditor(() => {
      setRecovery(null);
      setSection('lorebooks');
      setEditing(book);
    }, { returnFocus });
  }
  function create() {
    if (section !== 'chats') setEditing(newEditor(section, library.revision));
  }
  function editRecord(id: string) {
    if (section === 'chats') return;
    const editor = savedEditor(library, section, id);
    if (!editor) return;
    setEditing({ ...editor, listScrollTop: libraryScroller(panel.current)?.scrollTop });
  }
  function renderEditor(initial: LibraryEditing) {
    const recovered = recovery?.editor;
    const hold = busy || keptSave?.editor === initial;
    const saveComplete = (receipt: LibrarySaveReceipt, keepOpen: boolean, participant?: SetupParticipant, view?: LibraryEditorView) => {
      if (keepOpen) setKeptSave({ editor: initial, receipt, view });
      else finishEditor(participant);
    };
    if (initial.kind === 'characters' && 'personality' in initial.data) {
      return <CharacterEditor key={(initial.id ?? 'new-character') + ':' + editorVisit} initial={{ ...initial, data: initial.data, startTab: initial.view?.kind === 'characters' ? initial.view.tab : undefined }}
        recovered={recovered?.kind === 'characters' ? recovered : undefined} library={library} appearance={appearance} busy={hold} run={run}
        close={cancelEditor} openBook={openBook}
        saved={(receipt, keepOpen, tab, savedTags) => {
          if (!keepOpen && !matchesCharacterTags(new Set(savedTags), filters)) setWarning({ message: msg('libraries.saved_character_hidden') });
          saveComplete(receipt, keepOpen, { kind: 'characters', id: receipt.id }, { kind: 'characters', tab });
        }}
        extracted={id => {
          closeEditor();
          setSection('lorebooks');
          setPendingBook(id);
        }} />;
    }
    if (initial.kind === 'lorebooks' && 'entries' in initial.data) {
      return <LorebookEditor key={(initial.id ?? 'new-lorebook') + ':' + editorVisit} initial={{ ...initial, data: initial.data, startView: initial.view?.kind === 'lorebooks' ? initial.view.view : undefined }}
        recovered={recovered?.kind === 'lorebooks' ? recovered : undefined} currentRevision={library.revision}
        busy={hold} run={run} close={cancelEditor} committed={(receipt, keepOpen, view) => saveComplete(receipt, keepOpen, undefined, { kind: 'lorebooks', view })} />;
    }
    if ('personality' in initial.data || 'entries' in initial.data) return null;
    const key = (initial.id ?? initial.kind) + ':' + editorVisit;
    const shared = { currentRevision: library.revision, busy: hold, run, close: cancelEditor };
    if ('endpoint' in initial.data) {
      return <Suspense fallback={<p role="status">{t('application_settings.loading_record')}</p>}>
        <ConnectionEditor {...shared} desktop={desktop} key={key} initial={{ ...initial, data: initial.data }}
          recovered={recovered?.kind === 'connections' ? recovered : undefined}
          committed={(receipt, keepOpen, view) => saveComplete(receipt, keepOpen, undefined, view)} />
      </Suspense>;
    }
    const restored = recovered?.kind === 'contexts' || recovered?.kind === 'prompts' || recovered?.kind === 'personas' ? recovered : undefined;
    return <LibraryEditor {...shared} key={key} initial={{ ...initial, data: initial.data }} recovered={restored} appearance={appearance}
      connections={initial.kind === 'contexts' ? sortLibraryRecords(library.connections, 'connections', library.dates) : []}
      committed={(receipt, keepOpen, view) => saveComplete(receipt, keepOpen,
        initial.kind === 'personas' ? { kind: 'personas', id: receipt.id } : undefined, view)} />;
  }
  async function duplicate(item: Saved<LibraryRecord>) {
    if (section === 'chats') return;
    if (section === 'characters' || section === 'connections') {
      await api(`/library/${section}/${item.id}/duplicate`, 'POST', { revision: library.revision });
    } else {
      const { id: _id, revision: _revision, ...data } = item;
      await api('/library', 'POST', { kind: section, revision: library.revision, data: {
        ...data, name: `${item.name.slice(0, 90)} copy`,
        ...('entries' in data ? { entries: data.entries.map(entry => ({ ...entry, id: newId() })) } : {}),
      } });
    }
    if (section === 'connections' && !('chatgptAccountId' in item)) {
      setWarning({ message: msg("libraries.connection_copied_add_its_api_key_in") });
    } else if (section === 'characters' && 'lorebookId' in item && item.lorebookId) {
      setWarning({ message: msg("libraries.character_copied_its_default_lorebook_is_shared") });
    }
  }
  function updatePreset(item: Saved<LibraryRecord>, returnFocus: HTMLButtonElement) {
    const preset = library.builtinPresets?.[item.id];
    if (!preset?.updateAvailable || !library.builtinPresetCatalog) return;
    const update = () => {
      void run(async () => {
        await api(`/library/builtin/${encodeURIComponent(item.id)}/update`, 'POST', {
          revision: library.revision, catalog: library.builtinPresetCatalog, confirmModified: preset.modified,
        });
      });
    };
    if (preset.modified) {
      confirmAction({
        title: msg('builtin_presets.update_title', { name: item.name }), message: msg('builtin_presets.update_warning'),
        actionLabel: msg('builtin_presets.update'), returnFocus, onConfirm: update,
      });
    } else update();
  }
  const categoryOptions = libraryCategories.map(kind => {
    const hasUpdate = (kind === 'prompts' || kind === 'contexts')
      && library[kind].some(item => library.builtinPresets?.[item.id]?.updateAvailable);
    return { value: kind, label: libraryLabel(kind), leading: libraryIcons[kind],
      description: hasUpdate ? t('builtin_presets.available') : undefined, trailing: hasUpdate ? <PresetUpdateDot /> : undefined };
  });
  const currentCategory = categoryOptions.find(option => option.value === section);
  const emptyGuide = library[section].length === 0 &&
    (section === 'characters' || section === 'personas' || section === 'lorebooks' || section === 'connections')
    ? `libraries.empty_${section}` as const : null;
  return <EditorActionsTarget.Provider value={actionsTarget}><div className="library-workspace"><main ref={layout} className="library-layout">
    <aside className="library-sidebar">
      <div className="library-navigation">
      <p className="eyebrow">{t("libraries.your_libraries")}</p>
      <nav className="library-tabs" aria-label={t("libraries.library_categories")}>
        {categoryOptions.map(({ value: kind, label, leading, description, trailing }) => <button
          type="button"
          {...actionShortcutProps(sectionKeys[kind])}
          aria-pressed={section === kind}
          aria-description={description}
          title={description}
          key={kind}
          disabled={busy && editorOpen}
          onClick={event => changeSection(kind, event.currentTarget.getClientRects().length ? event.currentTarget : categoryTrigger.current ?? undefined)}
        >{leading}<span>{label}{trailing}</span></button>)}
      </nav>
      </div>
      <div className="library-editor-target" ref={setActionsTarget} />
    </aside>
    {/* Keep the heading mounted so the picker retains focus when the category changes. */}
    <section ref={panel} className="document-panel library-panel" aria-labelledby="library-heading">
    <LibraryHeader editing={editorOpen}>
      <h1 id="library-heading" aria-label={libraryLabel(section)}>
        <span className="library-desktop-heading"><FadingLabel className="library-heading-label" label={libraryLabel(section)} />{currentCategory?.trailing}</span>
        <Dropdown presentation="heading" triggerRef={categoryTrigger} aria-label={t('libraries.library_categories')} minMenuWidth={280}
          value={section} disabled={busy && editorOpen}
          options={categoryOptions}
          onChange={value => {
            const kind = libraryCategories.find(category => category === value);
            if (kind && kind !== section) changeSection(kind, categoryTrigger.current ?? undefined);
          }} />
      </h1>
      <Fragment key={section}>
      {section === 'chats' && <div className="actions library-toolbar" role="group" aria-label={t("character_import.library_actions")}>
        <LibraryCreateButton label={newLibraryLabel(section)} disabled={busy} onClick={openNewChat} />
        <TranscriptImport libraryShortcut destination={{ kind: 'chat', library }} disabled={busy} created={id => openChat(id, 'settings')} />
      </div>}
      {!editorOpen && section !== 'chats' && section !== 'characters' && section !== 'lorebooks' && <div className="actions library-toolbar" role="group" aria-label={t("character_import.library_actions")}>
        <LibraryCreateButton label={newLibraryLabel(section)} disabled={busy} onClick={create} />
        {section === 'connections' && <LibraryImport libraryShortcut label={t('connection_files.import_button')} description={t('library_import.connection_description')} accept=".oreconnection,application/octet-stream" disabled={busy} onChange={event => {
          const file = event.target.files?.[0]; event.target.value = '';
          if (file) setConnectionFile({ kind: 'import', file, revision: library.revision });
        }} />}
        {(section === 'personas') && <LibraryImport libraryShortcut label={t("libraries.import_personas")} description={t('library_import.persona_description')} accept=".json" disabled={busy} onChange={async e => {
          const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
          await importFile(async () => {
            if (file.size > 2_000_000) throw new LocalizedError(msg("libraries.card_imports_are_limited_to_2_mb"));
            const bytes = new Uint8Array(await file.arrayBuffer()); let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte);
            return btoa(binary);
          }, async base64 => {
            const result = await api<{ diagnostics?: LoreDiagnostic[] }>('/library/import', 'POST', { revision: library.revision, requestId: newId(), kind: section, base64 });
            setDiagnostics(result.diagnostics ?? []);
          });
        }} />}
        {(section === 'prompts' || section === 'contexts') && <LibraryImport libraryShortcut
          label={t("libraries.import", { value: section === 'contexts' ? t("interface.context_preset") : t("interface.prompt_preset") })}
          description={t(section === 'contexts' ? 'library_import.context_description' : 'library_import.prompt_description')}
          accept=".json" disabled={busy} triggerRef={presetImportTrigger} onChange={async event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            const returnFocus = presetImportTrigger.current;
            let usedChatConnection = false;
            const saved = await importFile(async () => {
              if (file.size > 1_000_000) throw new LocalizedError(msg("libraries.preset_file_is_too_large"));
              const value = parseLibraryJson(await file.text());
              return section === 'prompts' ? readImportedPrompt(value) : value;
            }, async value => {
              if (section === 'prompts') {
                await api('/library', 'POST', { kind: section, revision: library.revision, data: value });
              } else {
                const result = await api<{ usedChatConnection: boolean }>('/library/contexts/import', 'POST', { revision: library.revision, data: value });
                usedChatConnection = result.usedChatConnection;
              }
            });
            if (saved && usedChatConnection) setWarning({ message: msg('library_import.context_connection_missing'), returnFocus });
          }} />}
      </div>}
      {!editorOpen && section === 'lorebooks' && <LorebookImport leadingAction={<LibraryCreateButton label={t('libraries.new_lorebook')} disabled={busy} onClick={create} />} revision={library.revision} busy={busy} run={run} />}
      {section === 'characters' && <CharacterImport hidden={editorOpen} leadingAction={<LibraryCreateButton label={t('libraries.new_character')} disabled={busy} onClick={create} />} revision={library.revision} busy={busy} run={run} imported={(result, missing) => {
        if (missing) setWarning({ message: msg("libraries.the_original_import_was_saved_but_its") });
        setDiagnostics(result.diagnostics);
      }} />}
      {!editorOpen && (!emptyGuide || section === 'characters') && <div className="library-browse-controls">
        {!emptyGuide && <LibrarySearchField label={searchLibraryLabel(section)} placeholder={t('libraries.search_short')} value={search} change={setSearch} />}
        {section === 'characters' && <TagFilterMenu library={library} busy={busy} run={run} selected={filters} change={setFilters} />}
        {!emptyGuide && <div className="library-sort"><Dropdown aria-label={sortLibraryLabel(section)} value={sort} onChange={changeSort} options={sortOptions(section)} fitOptionLabels compactIcon="SortDescending" /></div>}
      </div>}
      </Fragment>
    </LibraryHeader>
    <Fragment key={section}>
    {!editorOpen && emptyGuide && <p className="muted library-empty-guide">{t(emptyGuide)}</p>}
    <WarningActions><LoreDiagnostics diagnostics={diagnostics} /></WarningActions>
    {!editorOpen && importFailure?.section === section && <LibraryImportError message={importFailure.message} />}
    {warning && <WarningDialog {...warning} close={() => setWarning(null)} />}
    {section === 'chats' ? <>
      <div className="library-list chat-list">
        {visibleChats.map(({ id, branch, branches, lastMessageAt, running }, index) => {
          const isCurrent = currentBranchId === branch.id;
          const messageTime = lastMessageAt ? Date.parse(lastMessageAt) : NaN;
          return <article key={id} className="chat-card">
            <CharacterAvatar url={branch.characterId ? pictureIndex.get(branch.characterId)?.thumbnailUrl : undefined} />
            <div className="chat-card-text">
              <h2><button type="button" className="chat-card-open" {...cardShortcutProps(index)} aria-current={isCurrent || undefined}
                onClick={() => openChat(branch.id)}>{branch.title}</button></h2>
              <div className="chat-card-meta">
                <span>{t('counts.turns', { count: branch.turnCount })}</span>
                {isCurrent && <span className="chat-card-current">{t('chat_workspace.current_chat')}</span>}
                {running && <span>{t('branches.response_running')}</span>}
              </div>
            </div>
            {lastMessageAt && Number.isFinite(messageTime)
              ? <ChatCardActivity key={lastMessageAt} timestamp={lastMessageAt} messageTime={messageTime} dateFormat={chatDateFormat} />
              : branches.every(item => item.turnCount === 0) &&
                <span className="chat-card-activity">{t('libraries.chat_no_messages')}</span>}
            <div className="chat-card-actions">
              <ActionMenu label={t('libraries.actions_for', { name: branch.title })} disabled={busy || running} revision={branch.revision}>
                <button type="button" className="secondary" role="menuitem" tabIndex={-1} aria-haspopup="dialog" onClick={() => {
                  confirmAction({
                    confirmOnEnter: true, title: msg('libraries.delete_chat'),
                    message: msg(branches.length > 1 ? 'branches.delete_chat' : 'libraries.delete_and_all_its_turns_and_requests', { title: branch.title }),
                    actionLabel: msg('libraries.delete_chat_2'),
                    onConfirm: () => { void run(() => api(`/chats/${branch.id}`, 'DELETE', {
                      revision: branch.revision, branches: branches.map(({ id, revision }) => ({ id, revision })),
                    })); },
                  });
                }}><Icon name="TrashOutline" />{t('libraries.delete_chat_2')}</button>
              </ActionMenu>
            </div>
          </article>;
        })}
        {library.chats.length === 0 && <p className="muted">{t("libraries.create_a_chat_to_start_your_next")}</p>}
        {query && visibleChats.length === 0 && library.chats.length > 0 && <p className="muted" role="status">{t("libraries.no_chats_match_your_search")}</p>}
      </div>
    </> : <>
      {staleRecovery ? <StaleLibraryDraft draft={staleRecovery} close={cancelEditor} /> : editing ? renderEditor(editing) : <>
      {section === 'characters' && !emptyGuide && filters.length > 0 && <div className="character-active-filters" aria-label={t("libraries.active_tag_filters")} role="group">
        <TagChips tags={library.tags} catalog={tagCatalog} selected={filters} remove={id => setFilters(filters.filter(value => value !== id))} />
        <button type="button" className="quiet" onClick={() => setFilters([])}>{t("libraries.clear_filters")}</button>
        <span className="small muted" role="status">{t("libraries.of_characters", { length: visibleRecords.length, length2: library.characters.length })}</span>
      </div>}
      <div className={`library-list ${section === 'characters' || section === 'personas' ? 'participant-card-list' : 'soft-card-list'}`}>
        {visibleRecords.map((item, index) => <LibraryCard shortcutIndex={index} key={item.id} title={item}
          picture={section === 'characters' ? <PictureSquare url={pictureIndex.get(item.id)?.thumbnailUrl} /> : undefined}
          disabled={busy} open={() => editRecord(item.id)}
          description={libraryCardDescription(section, item)}
          details={libraryCardDetails(item, library.promptTextTokens?.[item.id])}
          titleAction={library.builtinPresets?.[item.id]?.updateAvailable &&
            <button type="button" className="quiet" disabled={busy}
              aria-haspopup={library.builtinPresets[item.id].modified ? 'dialog' : undefined}
              onClick={event => updatePreset(item, event.currentTarget)}>{t('builtin_presets.update')}</button>}
          tokenEstimate={section === 'characters' || section === 'personas' ? library.participantTextTokens?.[item.id] : undefined}
          tools={<>
            {(section === 'prompts' || section === 'connections' || section === 'contexts') && <DefaultBookmark kind={section} item={item} defaults={defaults} libraryRevision={library.revision} busy={busy} run={run} />}
            <ActionMenu label={t('libraries.actions_for', { name: characterLabel(item) })} disabled={busy} revision={library.revision}>
              <button className="secondary" role="menuitem" tabIndex={-1} aria-label={section === 'characters' ? t("libraries.duplicate", { value: characterLabel(item) }) : undefined} disabled={busy} onClick={() => void run(() => duplicate(item))}><Icon name="CopyOutline" />{t("libraries.duplicate_2")}</button>
              {section === 'connections' ? <button type="button" className="secondary" role="menuitem" tabIndex={-1} disabled={busy} aria-haspopup="dialog" onClick={() => {
                setConnectionFile({ kind: 'export', id: item.id, name: item.name, chatgpt: 'chatgptAccountId' in item });
              }}><Icon name="Upload" />{t('connection_files.export_button')}</button> : <button className="secondary" role="menuitem" tabIndex={-1} aria-label={section === 'characters' ? t("libraries.export_json", { value: characterLabel(item) }) : undefined} onClick={() => void run(async () => download(await api(`/library/${section}/${item.id}/export`), `${item.name.replace(/[^a-z0-9_-]/gi, '_')}.json`))}><Icon name="Upload" />{section === 'characters' ? t("libraries.export_json_2") : t("libraries.export")}</button>}
              <button type="button" className="secondary" role="menuitem" tabIndex={-1}
                  aria-label={section === 'characters' ? t('libraries.delete', { value: characterLabel(item) }) : undefined}
                  aria-haspopup="dialog" disabled={busy} onClick={() => setDeletion({ kind: section, id: item.id })}>
                  <Icon name="TrashOutline" />{t('libraries.delete_2')}
              </button>
            </ActionMenu>
          </>} />)}
        {!emptyGuide && library[section].length === 0 && <p className="muted">{t("libraries.empty_section")}</p>}
        {section !== 'characters' && query && visibleRecords.length === 0 && library[section].length > 0 && <p className="muted" role="status">{t("libraries.no_match_your_search", { value: libraryLabel(section).toLowerCase() })}</p>}
      </div>
      {section === 'characters' && library.characters.length > 0 && visibleRecords.length === 0 && <p role="status">{query ? filters.length ? t("libraries.no_characters_match_your_search_and_selected") : t("libraries.no_characters_match_your_search") : t("libraries.no_characters_match_all_selected_tags_clear")}</p>}
      </>}
    </>}
    </Fragment>
    </section>
  </main>{deletion && <LibraryDeletionDialog target={deletion}
    name={library[deletion.kind].find(item => item.id === deletion.id)?.name}
    dates={library.dates} busy={busy} run={run} cancel={() => setDeletion(null)} complete={() => {
      setDeletion(null);
    }} />}{connectionFile && <ConnectionFileDialog desktop={desktop} action={connectionFile} cancel={() => setConnectionFile(null)} complete={kind => {
    setConnectionFile(null);
    if (kind === 'import') void run(async () => {});
  }} />}</div></EditorActionsTarget.Provider>;
}
function DefaultBookmark({ kind, item, defaults, libraryRevision, busy, run }: {
  kind: ChatDefaultKind; item: { id: string; name: string }; defaults: ChatDefaultsStatus;
  libraryRevision: number; busy: boolean; run: Run;
}) {
  useLocale();
  const selected = defaults.settings[kind] === item.id;
  const label = t(selected ? 'libraries.clear_default' : 'libraries.set_default', { name: item.name });
  return <button type="button" className="quiet library-default" aria-label={label} title={label} aria-pressed={selected} disabled={busy}
    onClick={() => void run(() => api('/application/chat-defaults', 'PUT', {
      revision: defaults.revision, libraryRevision, kind, id: selected ? null : item.id,
    }))}><Icon name={selected ? 'Bookmark' : 'BookmarkOutline'} /></button>;
}
