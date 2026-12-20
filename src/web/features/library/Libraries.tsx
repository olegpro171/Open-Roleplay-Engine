import { chatGPTEndpoint, chatGPTReasoningEfforts, reasoningReport, requestWireBody } from '../../../shared/chatgpt';
import { useChatGPTAccounts } from './connections/ChatGPTAccounts';
import { providerBaseUrl } from '../../../shared/provider-endpoint';
import { InlineNotice } from '../../ui/InlineNotice';
import { ZodError } from 'zod';
import { useWorkspaceReads } from '../../workspace/sync/retained-reads';
import { actionShortcutProps } from '../../platform/input/action-shortcuts';
import { cardShortcutProps, sectionKeys, useLibraryShortcuts } from './library-shortcuts';
import type { LibrarySaveReceipt } from './LibraryDraft';
import { SaveInPlaceShortcut, savesInPlace } from '../../ui/editors/SaveInPlaceShortcut';
import { finishEditorFieldOnEnter } from '../../ui/editors/editor-field-keys';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { moveListItem, useListReorder } from '../../ui/editors/useListReorder';
import { parseLibraryJson } from './library-import-json';
import { LibraryImport, LibraryImportError } from '../../ui/files/LibraryImport';
import { ActionMenu } from '../../ui/controls/ActionMenu';
import { LibrarySearchField } from '../../ui/controls/LibrarySearchField';
import type { MessageText } from '../../localization/localization';
import { libraryEditorTitle, newLibraryLabel, searchLibraryLabel, sortLibraryLabel } from '../../localization/localization-labels';
import { LocalizedError, formatMessage, useTextState, errorText, t, message as msg, useLocale, locale, currentPack } from '../../localization/localization';
import { libraryLabel, characterFieldLabel, markerLabel as localizedMarkerLabel, shortMarkerLabel, stateLabel } from '../../localization/localization-labels';
import { librarySortSchema, readLibrarySort, sortLibraryItems, sortLibraryRecords, sortOptions } from './library-sorting';
import { defaultRegenerationInstructions, defaultContinuationInstruction, defaultImpersonateInstruction, defaultOpeningInstruction } from '../../../shared/default-prompt';
import { chatGroupId, preferredBranch } from '../../workspace/chat-selection';
import { ChatCardActivity } from './ChatCardActivity';
import { SpeechColorSelector } from './characters/SpeechColorSelector';
import type { ChatPreviewAppearance } from '../../ui/text/ChatTextPreview';
import { newId } from '../../platform/uuid';
import { Icon } from '../../ui/Icon';
import { PersonaIcon } from '../../ui/PersonaIcon';
import type { ChatDefaultsStatus, ChatDefaultKind } from '../../../shared/chat-defaults';
import { useConfirmation } from '../../ui/dialogs/Confirmation';
import { LibraryDeletionDialog, readDeletionRetry, type LibraryDeletionTarget } from './LibraryDeletionDialog';
import { ConditionWarning, WarningActions, WarningDialog } from '../../ui/dialogs/WarningDialog';
import { saveMemoryCleanupCopy, useMemoryCleanup } from '../../workspace/context/MemoryCleanupReview';
import { CharacterAvatar, PictureSquare } from '../../ui/files/Pictures';
import { PresetUpdateDot } from '../../ui/PresetUpdateDot';
import { LibraryCard } from './LibraryCard';
import { Fragment, lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type MouseEventHandler, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { connectionSchema, connectionSettings, outputFitsContextWindow, saveSettingsSchema, type Connection, type ConnectionRecord, type ConnectionDiagnostic, type DiscoveredModel } from '../../../shared/contracts';
import { validationMessage } from '../../../shared/localization-validation';
import { characterLabel, personaLabel, characterFields, defaultPrompt, impersonateBlockIds, singlePromptMarkers, markers, markerLabel, type ChatSummary, type LibraryCharacter, type LibraryPersona, type LibraryKind, type LibrarySnapshot, type PromptBlock, type PromptPreset, type Saved } from '../../../shared/library';
import { upgradePrompt } from '../../../core/prompt-upgrade';
import { TranscriptImport } from '../chat-setup/TranscriptImport';
import { CharacterImport } from './characters/CharacterImport';
import { ConnectionFileDialog, type ConnectionFileAction } from './connections/ConnectionFileDialog';
import type { ConnectionTab } from './connections/ConnectionFields';
import { ConnectionFieldError, connectionParameterDraft, parseConnectionParameters, recoverConnectionParameters, type ConnectionField, type ConnectionParameterDraft } from './connections/connection-parameter-draft';
import { parsePricing, pricingDraft } from './connections/connection-pricing-draft';
import { CharacterEditor, type CharacterTab } from './characters/CharacterEditor';
import { EditorActions, EditorActionsTarget } from '../../ui/editors/EditorActions';
import type { LeaveEditor } from '../../ui/editors/EditorLeaveGuard';
import { ContextPresetFields } from './presets/ContextPresetFields';
import { EditorNameField, EstimatedEditorTextarea, revealFieldDisclosures } from '../../ui/editors/LibraryEditorFields';
import { EditorTokenCount, EditorTokenEstimates, EditorTokenLabel, useEditorTokenEstimate } from '../../ui/editors/EditorTokenEstimate';
import { MarkerOptionDescription, PromptMarkerTools, type MarkerRepair } from './presets/PromptMarkerTools';
import { markerOccupied, otherActivePlacements, promptMarkerSources, type MarkerSource } from './presets/prompt-marker-coverage';
import { EditorTabs } from '../../ui/editors/EditorTabs';
import { EditorTextarea } from '../../ui/editors/EditorTextarea';
import { TagChips, TagFilterMenu } from './characters/Tags';
import { characterTagIndex, matchesCharacterTags } from '../../../shared/tags';
import { api, ApiError, datasetEpoch } from '../../platform/api';
import { Dropdown, FadingLabel, NumberDraftContext, useNumberDraft } from '../../ui/controls/Controls';
import type { ContextPreset } from '../../../shared/context';
import { newContextPresetDefaults } from '../../../shared/default-context-preset';
import { newLorebook, type Lorebook, type LoreDiagnostic } from '../../../shared/lorebook';
import { LorebookEditor, LorebookImport, LoreDiagnostics, type LorebookView } from './lorebooks/LorebookEditor';
import { CopyLibraryDraft, LibraryDraftNotice, StaleLibraryDraft, useLibraryEditorDraft } from './LibraryDraft';
import { sameDraftValue, type DraftOf, type LibraryDraft, type LibraryEditorDraft, type SetupReturn } from './library-draft';

function readImportedPrompt(value: unknown): PromptPreset {
  try {
    return upgradePrompt(value);
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    const issue = error.issues[0];
    const field = issue?.path.join('.');
    if (field) throw new LocalizedError(msg('library_import.invalid_prompt_field', { field }));
    if (issue?.code === 'custom') throw new LocalizedError(validationMessage(issue));
    throw new LocalizedError(msg('library_import.invalid_prompt'));
  }
}

const ConnectionFields = lazy(() => import('./connections/ConnectionFields').then(module => ({ default: module.ConnectionFields })));

export const defaultConnection: Connection = { name: 'My Connection', endpoint: 'https://api.openai.com/v1', model: '', contextWindow: 128_000, maxOutputTokens: 8196, customParameters: {} };

function newPrompt(): PromptPreset {
  const sourceMarkers = defaultPrompt.blocks.filter(block => block.kind === 'marker')
    .map(block => ({ ...structuredClone(block), name: markerLabel(block.marker) }));
  return {
    name: newLibraryLabel('prompts'),
    blocks: [
      { id: 'pre-history-instructions', name: t('libraries.pre_history_instructions'), enabled: true, kind: 'text', role: 'system', text: '' },
      ...sourceMarkers,
      { id: 'post-history-instructions', name: t('libraries.post_history_instructions'), enabled: true, kind: 'text', role: 'system', text: '' },
    ],
  };
}
type Run = (action: () => Promise<unknown>) => Promise<boolean>;
type LibraryRecord = LibraryCharacter | LibraryPersona | PromptPreset | ConnectionRecord | ContextPreset | Lorebook;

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

type LibraryCategory = LibraryKind | 'chats';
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
const libraryIcons: Record<LibraryCategory, ReactNode> = {
  chats: <Icon name="ChatOutline" />,
  personas: <PersonaIcon />,
  characters: <Icon name="Profile" />,
  lorebooks: <Icon name="FolderOutline" />,
  prompts: <Icon name="TextbookOutline" />,
  connections: <Icon name="Link" />,
  contexts: <Icon name="FilterOutline" />,
};

function useStickyLibraryHeader(active: boolean) {
  const header = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = header.current;
    const panel = element?.closest<HTMLElement>('.library-panel');
    const workspace = panel?.parentElement;
    if (!active || !element || !panel || !workspace) return;
    // Native keyboard/scroll-into-view navigation must leave focused actions
    // below the sticky controls, including translated or wrapped toolbar text.
    const measure = () => {
      const padding = getComputedStyle(element).position === 'sticky' ? `${element.offsetHeight + 12}px` : '';
      panel.style.scrollPaddingBlockStart = padding;
      workspace.style.scrollPaddingBlockStart = padding;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      panel.style.scrollPaddingBlockStart = '';
      workspace.style.scrollPaddingBlockStart = '';
    };
  }, [active]);
  return header;
}

function LibraryHeader({ editing, children }: { editing: boolean; children: ReactNode }) {
  const header = useStickyLibraryHeader(!editing);
  return <header ref={header} className={`library-list-header${editing ? ' is-editing' : ''}`}>{children}</header>;
}

function LibraryCreateButton({ label, disabled, onClick }: {
  label: string; disabled: boolean; onClick: () => void;
}) {
  return <button type="button" className="quiet" {...actionShortcutProps('N')} disabled={disabled}
    aria-label={label} title={label} onClick={onClick}>
    <Icon name="Plus" />
    <span>{t('libraries.new_short')}</span>
  </button>;
}

export type LibraryTarget = { kind: 'prompts' | 'characters' | 'lorebooks' | 'contexts'; id: string };
export type SetupLibrary = 'connections' | 'characters' | 'personas';
export type SetupParticipant = { kind: 'characters' | 'personas'; id: string };
export type LibraryDestination = LibraryTarget
  | { kind: LibraryKind | 'chats'; action: 'browse' }
  | { kind: SetupLibrary; action: 'create'; returnTo: SetupReturn }
  | { kind: 'connections'; id: string; action: 'pricing'; returnTo: 'memory' }
  | (SetupParticipant & { action: 'edit'; returnTo: 'story' });
type LibraryEditorView = { kind: 'characters'; tab: CharacterTab } | { kind: 'lorebooks'; view: LorebookView }
  | { kind: 'connections'; tab: ConnectionTab } | { kind: 'prompts'; tab: PromptEditorTab };
type LibraryEditing = {
  kind: LibraryKind; id?: string; recordRevision?: number; revision: number; data: LibraryRecord; hasApiKey?: boolean; returnTo?: SetupReturn;
  listScrollTop?: number; view?: LibraryEditorView;
};

function libraryScroller(panel: HTMLElement | null) {
  if (!panel) return null;
  // Phones scroll the heading and content together in the workspace.
  return getComputedStyle(panel).overflowY === 'visible' ? panel.parentElement : panel;
}

function savedEditor(library: LibrarySnapshot, kind: LibraryKind, id: string, returnTo?: SetupReturn): LibraryEditing | null {
  const record = library[kind].find(record => record.id === id);
  if (!record) return null;
  const { id: _id, revision: recordRevision, hasApiKey, ...data } = { ...record, hasApiKey: 'hasApiKey' in record && record.hasApiKey };
  return { kind, id, recordRevision, revision: library.revision, data, hasApiKey, returnTo };
}

function newEditor(kind: LibraryKind, revision: number): LibraryEditing {
  if (kind === 'contexts') {
    return { kind, revision, data: { ...structuredClone(newContextPresetDefaults), name: newLibraryLabel('contexts') } };
  }
  const data = kind === 'lorebooks' ? newLorebook() : kind === 'connections' ? defaultConnection : kind === 'prompts' ? newPrompt() : kind === 'personas' ? { name: '', titleComment: '', description: '' } : { name: '', titleComment: '', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', lorebookId: null };
  return { kind, revision, data };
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
    const restored = recovered?.kind !== 'characters' && recovered?.kind !== 'lorebooks' ? recovered : undefined;
    const editor = <LibraryEditor desktop={desktop} key={(initial.id ?? initial.kind) + ':' + editorVisit} initial={{ ...initial, data: initial.data }} recovered={restored}
      connections={initial.kind === 'contexts' ? sortLibraryRecords(library.connections, 'connections', library.dates) : []}
      currentRevision={library.revision} appearance={appearance} busy={hold} run={run}
      close={cancelEditor} committed={(receipt, keepOpen, view) => saveComplete(receipt, keepOpen, initial.kind === 'personas' ? { kind: 'personas', id: receipt.id } : undefined, view)} />;
    return initial.kind === 'connections'
      ? <Suspense fallback={<p role="status">{t('application_settings.loading_record')}</p>}>{editor}</Suspense>
      : editor;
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

type StandardDraft = Exclude<LibraryEditorDraft, { kind: 'characters' | 'lorebooks' }>;
type ContextWindowSource = DraftOf<'connections'>['contextWindowSource'];

function comparableLibraryFields(data: StandardDraft['data']) {
  if ('description' in data) return { ...data, titleComment: data.titleComment ?? '', speechColor: data.speechColor ?? null };
  return data;
}

function connectionFromDraft(connection: ConnectionRecord, parameters: ConnectionParameterDraft, apiKey?: string): ConnectionRecord {
  if (!connection.model.trim()) throw new ConnectionFieldError(msg(connection.chatgptAccountId ? 'chatgpt_ui.model_required' : 'model_picker.required'), 'model');
  const customParameters = parseConnectionParameters(parameters);
  if (connection.chatgptAccountId && customParameters.reasoning_effort
    && !chatGPTReasoningEfforts(connection.model, connection.reasoningReport?.efforts).includes(customParameters.reasoning_effort)) {
    throw new ConnectionFieldError(msg('chatgpt.reasoning_unsupported'), 'reasoning_effort');
  }
  const fields = [
    ['name', connectionSchema.shape.name, connection.name],
    ['endpoint', connectionSchema.shape.endpoint, connection.endpoint],
    ['model', connectionSchema.shape.model, connection.model],
    ['apiKey', saveSettingsSchema.shape.apiKey, apiKey],
  ] as const;
  for (const [field, schema, value] of fields) {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new ConnectionFieldError(validationMessage(parsed.error.issues[0]), field);
  }
  return { ...connection, model: connection.model.trim(), customParameters };
}

function LibraryEditor({ desktop, initial, recovered, connections, currentRevision, appearance, busy, run, close, committed }: { desktop: boolean; initial: LibraryEditing & { data: StandardDraft['data'] }; recovered?: StandardDraft; connections: Saved<Connection>[]; currentRevision: number; appearance: ChatPreviewAppearance; busy: boolean; run: Run; close: MouseEventHandler<HTMLButtonElement>; committed: (receipt: LibrarySaveReceipt, keepOpen: boolean, view?: LibraryEditorView) => void }) {
  useLocale();
  const formId = useId();
  const [data, setData] = useState(recovered?.data ?? initial.data);
  const connection = 'endpoint' in data ? data : undefined;
  const contextPreset = 'batchSize' in data ? data : undefined;
  const prompt = 'blocks' in data ? data : undefined;
  const persona = 'description' in data ? data : undefined;
  const baselineWindow = 'endpoint' in initial.data ? initial.data.contextWindow : defaultConnection.contextWindow;
  const [windowSource, setWindowSource] = useState<ContextWindowSource>(() => {
    if (recovered?.kind !== 'connections') return undefined;
    if (recovered.contextWindowSource) return recovered.contextWindowSource;
    if (recovered.data.contextWindow !== baselineWindow || recovered.numbers?.contextWindow !== undefined) return 'manual';
  });
  const [key, setKey] = useState('');
  const [removeKey, setRemoveKey] = useState(recovered?.kind === 'connections' && recovered.removeKey);
  const [baselineParameters] = useState(() => connectionParameterDraft('customParameters' in initial.data ? initial.data.customParameters : {}));
  const [parameters, setParameters] = useState(() => recovered?.kind === 'connections'
    ? recoverConnectionParameters(recovered.data.customParameters, recovered) : baselineParameters);
  const [baselinePricing] = useState(() => pricingDraft('endpoint' in initial.data ? initial.data.pricing : undefined));
  const [prices, setPrices] = useState(() => recovered?.kind === 'connections'
    ? recovered.pricingDraft ?? pricingDraft(recovered.data.pricing) : baselinePricing);
  const numberDraft = useNumberDraft(recovered?.numbers);
  const [connectionTab, setConnectionTab] = useState<ConnectionTab>(initial.view?.kind === 'connections' ? initial.view.tab : 'settings');
  const [promptTab, setPromptTab] = useState<PromptEditorTab>(initial.view?.kind === 'prompts' ? initial.view.tab : 'main');
  const outputConflict = connection !== undefined && numberDraft.values.contextWindow === undefined && numberDraft.values.maxOutputTokens === undefined
    && !outputFitsContextWindow(connection);
  const savedKeyEndpointChanged = Boolean(initial.hasApiKey && connection && 'endpoint' in initial.data
    && providerBaseUrl(connection.endpoint) !== providerBaseUrl(initial.data.endpoint));
  const chatgpt = connection?.chatgptAccountId !== undefined;
  const keyOmitted = !chatgpt && !removeKey && key !== '';
  const draft = useMemo<StandardDraft>(() => {
    const target = { id: initial.id, revision: initial.revision, numbers: numberDraft.values };
    if ('endpoint' in data) return { ...target, kind: 'connections', returnTo: initial.returnTo, data: { ...data, pricing: undefined },
      ...parameters, pricingDraft: prices, removeKey, keyOmitted, contextWindowSource: windowSource };
    if ('blocks' in data) return { ...target, kind: 'prompts', data };
    if ('batchSize' in data) return { ...target, kind: 'contexts', data };
    return { ...target, kind: 'personas', returnTo: initial.returnTo, data };
  }, [initial.id, initial.revision, initial.returnTo, data, parameters, prices, removeKey, keyOmitted, numberDraft.values, windowSource]);
  const dataChanged = useMemo(() => data !== initial.data && !sameDraftValue(comparableLibraryFields(data), comparableLibraryFields(initial.data)), [data, initial.data]);
  const dirty = dataChanged || !sameDraftValue(parameters, baselineParameters) || !sameDraftValue(prices, baselinePricing)
    || removeKey || key !== '' || numberDraft.dirty;
  const storageError = useLibraryEditorDraft(draft, dirty);
  const [fieldError, setFieldError] = useState<ConnectionFieldError>();
  const stale = initial.revision !== currentRevision;
  const reviewMemoryCleanup = useMemoryCleanup(run, initial.id);
  const rememberModelWindow = useCallback((endpoint: string, model: DiscoveredModel) => {
    setData(current => {
      if (!('endpoint' in current) || current.endpoint !== endpoint || current.model !== model.id) return current;
      const report = reasoningReport(current.chatgptAccountId, model);
      if (current.modelWindowReport?.tokens === model.contextWindow && sameDraftValue(current.reasoningReport, report)) return current;
      return { ...current, reasoningReport: report, modelWindowReport: model.contextWindow === undefined ? undefined
        : { endpoint, model: model.id, tokens: model.contextWindow } };
    });
  }, []);
  function clearFieldError(field: ConnectionField) {
    setFieldError(current => current?.field === field ? undefined : current);
  }
  function revealFieldError(form: HTMLFormElement, error: ConnectionFieldError) {
    const { field } = error;
    flushSync(() => {
      if (field === 'model' || field === 'apiKey' || field === 'endpoint' || field.startsWith('price.')) setConnectionTab('settings');
      else if (field !== 'name') setConnectionTab('parameters');
      setFieldError(field === 'customParameters' ? undefined : error);
    });
    const control = field === 'reasoning_effort' ? form.querySelector<HTMLButtonElement>('[data-reasoning-effort] [role="combobox"]')
      : field === 'customParameters' ? form.querySelector<HTMLButtonElement>('.connection-json-error')
      : form.elements.namedItem(field);
    if (!(control instanceof HTMLElement)) return;
    revealFieldDisclosures(control);
    if (field === 'customParameters') control.click();
    else control.focus();
  }
  const draftApiKey = chatgpt ? undefined : removeKey ? '' : key || undefined;
  // Keep each provider's unsaved controls separate while choosing a new Connection type.
  const alternate = useRef<{ data: ConnectionRecord; parameters: ConnectionParameterDraft; prices: ReturnType<typeof pricingDraft>;
    windowSource: ContextWindowSource; numbers: Record<string, string> }>(undefined);
  function switchProvider(usePlan: boolean) {
    if (!connection || initial.id || usePlan === chatgpt) return;
    const next = alternate.current;
    alternate.current = { data: connection, parameters, prices, numbers: numberDraft.values, windowSource };
    const defaults = usePlan ? { ...defaultConnection, endpoint: chatGPTEndpoint, chatgptAccountId: '', maxOutputTokens: 0 } : defaultConnection;
    setData({ ...(next?.data ?? defaults), name: connection.name });
    setParameters(next?.parameters ?? connectionParameterDraft({}));
    setPrices(next?.prices ?? pricingDraft());
    setWindowSource(next?.windowSource);
    for (const field of ['contextWindow', 'maxOutputTokens']) numberDraft.set(field, next?.numbers[field]);
    setFieldError(undefined);
  }
  const accounts = useChatGPTAccounts(desktop && chatgpt, connection?.chatgptAccountId, id => {
    if (!connection || connection.chatgptAccountId === id) return;
    clearFieldError('model');
    const restoreWindow = windowSource === 'provider';
    if (restoreWindow) setWindowSource(undefined);
    setData({ ...connection, chatgptAccountId: id, model: '', modelWindowReport: undefined, reasoningReport: undefined,
      contextWindow: restoreWindow ? baselineWindow : connection.contextWindow });
  });
  const accountBusy = chatgpt && (accounts.submitting || !!accounts.attempt);
  const accountUnavailable = chatgpt && (!connection.chatgptAccountId || accountBusy || (desktop && !accounts.selected?.signedIn));
  const saveDisabled = busy || stale || outputConflict || accountBusy || connection?.chatgptAccountId === ''
    || (!initial.id && accountUnavailable);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const keepOpen = savesInPlace(e);
    if (saveDisabled || (keepOpen && initial.id && !dirty)) return;
    setFieldError(undefined);
    let value = data;
    if ('endpoint' in data) {
      try {
        value = connectionFromDraft(data, parameters, draftApiKey);
        value = { ...value, pricing: parsePricing(prices, value.endpoint, value.model) };
      } catch (error) {
        if (!(error instanceof ConnectionFieldError)) throw error;
        revealFieldError(e.currentTarget, error);
        return;
      }
    }
    let receipt: LibrarySaveReceipt | undefined;
    const saved = () => {
      if (receipt) committed(receipt, keepOpen,
        connection ? { kind: 'connections', tab: connectionTab } : prompt ? { kind: 'prompts', tab: promptTab } : undefined);
    };
    if (initial.kind === 'contexts' && initial.id && 'batchSize' in value && 'batchSize' in initial.data
      && (value.batchSize !== initial.data.batchSize || value.promotionGroup !== initial.data.promotionGroup)) {
      const id = initial.id;
      const body = { revision: initial.revision, data: value };
      await reviewMemoryCleanup({
        path: `/library/contexts/${id}/impact`, body, copy: saveMemoryCleanupCopy(), alwaysConfirm: true,
        commit: async memoryImpactToken => { receipt = await api<LibrarySaveReceipt>(`/library/${id}`, 'PUT', { ...body, kind: 'contexts', memoryImpactToken }); },
        saved,
      });
      return;
    }
    if (await run(async () => {
      receipt = await api<LibrarySaveReceipt>(initial.id ? `/library/${initial.id}` : '/library', initial.id ? 'PUT' : 'POST', {
        revision: initial.revision, kind: initial.kind, data: value,
        ...(initial.kind === 'connections' && draftApiKey !== undefined ? { apiKey: draftApiKey } : {}),
      });
    })) saved();
  }
  return <NumberDraftContext.Provider value={numberDraft}><form id={formId} onKeyDown={finishEditorFieldOnEnter} onSubmit={e => void save(e)}><SaveInPlaceShortcut formId={formId} enabled={!saveDisabled && (!initial.id || dirty)} /><LibraryDraftNotice recovered={recovered} storageError={storageError} /><fieldset disabled={busy} className={persona ? 'persona-editor' : 'tabbed-library-editor'}>
    <legend className="sr-only">{libraryEditorTitle(initial.kind, Boolean(initial.id))}</legend>
    {contextPreset ? <ContextPresetFields value={contextPreset} change={setData} connections={connections} /> : connection ? <>
      <ConnectionFields accounts={desktop ? accounts : undefined} accountUnavailable={accountUnavailable} switchProvider={switchProvider} libraryRevision={currentRevision} value={connection} change={setData} id={initial.id} hasApiKey={initial.hasApiKey}
        openPricing={initial.returnTo === 'memory'}
        saved={!stale && initial.recordRevision !== undefined && 'endpoint' in initial.data
          ? { revision: initial.recordRevision, name: initial.data.name, model: initial.data.model } : undefined}
        savedKeyEndpointChanged={savedKeyEndpointChanged} apiKey={key} setApiKey={setKey} removeKey={Boolean(removeKey)} setRemoveKey={setRemoveKey}
        windowSource={windowSource} setWindowSource={setWindowSource} baselineWindow={baselineWindow}
        numberDraft={numberDraft} outputConflict={outputConflict} busy={busy} prices={prices} setPrices={setPrices}
        reportWindow={rememberModelWindow} tab={connectionTab} selectTab={setConnectionTab} parameters={parameters} setParameters={setParameters}
        fieldError={fieldError} clearFieldError={clearFieldError} />
      <ConnectionTools connection={connection} parameters={parameters} connectionId={initial.id}
        apiKey={draftApiKey} onSignInRequired={accounts.refresh} disabled={stale || outputConflict || accountUnavailable} revealFieldError={revealFieldError} />
    </> : prompt ? <PromptEditor value={prompt} change={setData} activeTab={promptTab} setActiveTab={setPromptTab} /> :
    persona && <EditorTokenEstimates>
      <div className="library-editor-identity">
        <EditorNameField estimateTokens value={persona.name} change={name => setData({ ...persona, name })}
          help={t('libraries.persona_name_help', { user: '{{user}}' })} />
        <label>{t('character_editor.title_comment')}
          <input aria-label={t('character_editor.title_comment')} aria-describedby={`${formId}-title-help`}
            maxLength={200} value={persona.titleComment ?? ''} onChange={event => setData({ ...persona, titleComment: event.target.value })} />
          <small id={`${formId}-title-help`}>{t('libraries.an_optional_label_useful_for_distinguishing_between')}</small>
        </label>
      </div>
      <EstimatedEditorTextarea className="persona-description" label={t('libraries.persona_description')} help={t('libraries.persona_description_help')}
        maxLength={100_000} value={persona.description} onChange={event => setData({ ...persona, description: event.target.value })} />
      <SpeechColorSelector speaker="persona" appearance={appearance} value={persona.speechColor}
        change={speechColor => setData({ ...persona, speechColor })} disabled={busy} />
    </EditorTokenEstimates>}</fieldset>
    {stale && <ConditionWarning deferred={busy} message={msg('libraries.the_library_changed_close_this_editor_and')} />}
    {stale && !busy && dirty && <CopyLibraryDraft editor={draft} />}
    <EditorActions formId={formId} disabled={saveDisabled} cancelDisabled={busy} close={close} />
  </form></NumberDraftContext.Provider>;
}
function ConnectionTools({ connection, parameters, connectionId, apiKey, disabled, revealFieldError, onSignInRequired }: {
  onSignInRequired: () => void;
  connection: ConnectionRecord; parameters: ConnectionParameterDraft; connectionId?: string; apiKey?: string; disabled: boolean;
  revealFieldError: (form: HTMLFormElement, error: ConnectionFieldError) => void;
}) {
  useLocale();
  const [result, setResult] = useState<ConnectionDiagnostic | null>(null), [error, setError] = useTextState('');
  const [testing, setTesting] = useState(false);
  const attempt = useRef(0);
  const signature = JSON.stringify([connection, parameters, connectionId, apiKey]);
  useEffect(() => {
    attempt.current++; setResult(null); setError(''); setTesting(false);
  }, [signature]);
  useEffect(() => () => { attempt.current++; }, []);
  async function diagnose(action: 'check' | 'test', form: HTMLFormElement | null) {
    // Validate the visible draft before using the last parsed numeric values for a test request.
    if (form?.querySelector('[role="tabpanel"] input:invalid') && !form.reportValidity()) return;
    const id = ++attempt.current; setTesting(true); setResult(null); setError('');
    try {
      const input = connectionSettings(connectionFromDraft(connection, parameters, apiKey));
      const value = await api<ConnectionDiagnostic>('/connections/diagnose', 'POST', { action, connection: input, connectionId, apiKey });
      if (attempt.current === id) setResult(value);
    } catch (error) {
      if (attempt.current !== id) return;
      if (error instanceof ApiError && error.localized?.key === 'chatgpt.sign_in_required') onSignInRequired();
      if (form && error instanceof ConnectionFieldError) revealFieldError(form, error);
      else if (form && error instanceof ApiError && error.code === 'saved_key_endpoint_changed') {
        revealFieldError(form, new ConnectionFieldError(error.localized ?? msg('errors.enter_an_api_key_for_the_changed_endpoint'), 'apiKey'));
      }
      else setError(errorText(error, msg('libraries.connection_test_failed')));
    }
    finally { if (attempt.current === id) setTesting(false); }
  }
  return <section className="settings-section connection-tools">
    <h3>{t('libraries.connection_diagnostics')}</h3>
    <div className="actions"><button type="button" className="secondary" disabled={disabled || testing} onClick={event => void diagnose('check', event.currentTarget.form)}>{t("libraries.check_connection")}</button><button type="button" className="secondary" disabled={disabled || testing} onClick={event => void diagnose('test', event.currentTarget.form)}>{t("libraries.send_test_message")}</button></div>
    {connection.chatgptAccountId === undefined && <p className="small muted connection-help">{t("libraries.enter_your_provider_s_api_key_above")}</p>}
    {testing && <p className="small" role="status">{t("libraries.testing_connection")}</p>}
    {error && <InlineNotice message={error} />}
    {result && <div className="connection-test-result" role="status"><p className="small connection-success">{formatMessage(result.localized ?? result.message)}</p>{result.request && <><p className="small">{result.usage ? t("libraries.token_usage_input_output", { value: result.usage.inputTokens.toLocaleString(locale()), value2: result.usage.outputTokens.toLocaleString(locale()) }) : t("libraries.token_usage_unavailable")}</p><details><DisclosureSummary>{t("libraries.test_request_and_response")}</DisclosureSummary><pre>{JSON.stringify({ request: { ...result.request, body: requestWireBody(result.request) }, response: result.response, usage: result.usage }, null, 2)}</pre></details></>}</div>}
  </section>;
}
function PromptActionSection({ title, custom, children }: { title: string; custom: boolean; children: ReactNode }) {
  useLocale();
  const [open, setOpen] = useState(false);
  return <details className="editor-disclosure library-editor-disclosure prompt-action" open={open}
    onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>
      <span>{title}</span>
      <small className="muted">{t(custom ? 'libraries.prompt_instruction_custom' : 'libraries.prompt_instruction_default')}</small>
    </DisclosureSummary>
    {open && <div className="prompt-action-fields">{children}</div>}
  </details>;
}

function PromptInstructionField({ label, help, value, change }: {
  label: string; help: string; value: string; change: (text: string) => void;
}) {
  const id = useId();
  return <div className="prompt-instruction-field">
    <div>
      <label htmlFor={id}><EditorTokenLabel id={`${id}-tokens`} label={label} value={value}
        options={{ omitBlank: true, visibleOnly: true }} /></label>
      <small className="muted" id={`${id}-help`}>{help}</small>
    </div>
    <EditorTextarea id={id} aria-label={label} aria-describedby={`${id}-help ${id}-tokens`} maxLength={100_000}
      value={value} onChange={event => change(event.target.value)} />
  </div>;
}

function RegenerationFields({ value, change }: { value: PromptPreset; change: (value: PromptPreset) => void }) {
  useLocale();
  const instructions = value.regenerationInstructions;
  const custom = Object.values(instructions ?? {}).some(text => text?.trim());
  return <PromptActionSection title={t('turn_controls.regenerate')} custom={custom}>
    {(['before', 'after', 'guidance'] as const).map(key => <PromptInstructionField key={key}
      label={t(`regenerate.${key}`)}
      help={key === 'guidance' ? t('regenerate.help', { variable: '{{guidance}}' }) : t(`regenerate.${key}_help`)}
      value={instructions?.[key] ?? defaultRegenerationInstructions[key]}
      change={text => change({ ...value, regenerationInstructions: { ...instructions, [key]: text } })} />)}
    <details className="editor-disclosure regeneration-reference">
      <DisclosureSummary>{t('libraries.how_prompt_is_assembled')}</DisclosureSummary>
      <div className="regeneration-reference-body">
        <p>{t('regenerate.assembly_sources')}</p>
        <dl>
          <dt>{t('regenerate.with_previous')}</dt><dd>{t('regenerate.assembly_placement')}</dd>
          <dt>{t('regenerate.without_previous')}</dt><dd>{t('regenerate.assembly_options')}</dd>
        </dl>
      </div>
    </details>
  </PromptActionSection>;
}

function ImpersonateBlocks({ value, change }: { value: PromptPreset; change: (value: PromptPreset) => void }) {
  const selected = impersonateBlockIds(value.blocks);
  function toggle(block: PromptBlock, checked: boolean) {
    const blocks = value.blocks.map(other => {
      if (other.id === block.id) return { ...block, impersonate: checked };
      if (block.kind === 'marker' && singlePromptMarkers.has(block.marker) && other.kind === 'marker' && other.marker === block.marker) {
        return { ...other, impersonate: false };
      }
      return other;
    });
    change({ ...value, blocks });
  }
  return <details className="editor-disclosure impersonate-blocks" aria-label={t('impersonate.blocks')}>
    <DisclosureSummary>{t('impersonate.blocks')}</DisclosureSummary>
    <div className="editor-disclosure-content">
      <small className="muted">{t('impersonate.blocks_help')}</small>
      {value.blocks.map(block => <label key={block.id} className="checkbox">
        <input type="checkbox" checked={selected.has(block.id)} onChange={event => toggle(block, event.target.checked)} />
        {block.name.trim() || t('libraries.block_name')}
      </label>)}
      <label className="checkbox">
        <input type="checkbox" checked={value.includeImpersonateInstruction ?? true}
          onChange={event => change({ ...value, includeImpersonateInstruction: event.target.checked })} />
        {t('impersonate.instruction')}
      </label>
    </div>
  </details>;
}

const promptEditorTabs = [
  ['main', 'libraries.main_prompt'],
  ['instructions', 'libraries.action_instructions'],
] as const;
type PromptEditorTab = (typeof promptEditorTabs)[number][0];

function PromptEditor({ value, change, activeTab, setActiveTab }: { value: PromptPreset; change: (value: PromptPreset) => void; activeTab: PromptEditorTab; setActiveTab: (tab: PromptEditorTab) => void }) {
  useLocale();
  const id = useId();
  const header = useStickyLibraryHeader(true);
  const [revealId, setRevealId] = useState<string>();
  const finishReveal = useCallback(() => setRevealId(undefined), []);
  const sources = useMemo(() => promptMarkerSources(value.blocks), [value.blocks]);
  const atLimit = value.blocks.length >= 100;
  function reveal(id: string) {
    setActiveTab('main');
    setRevealId(id);
  }
  function append(block: PromptBlock) {
    if (atLimit) return;
    change({ ...value, blocks: [...value.blocks, block] });
    return block.id;
  }
  function repairMarker(command: MarkerRepair) {
    if (command.kind === 'enable') {
      change({ ...value, blocks: value.blocks.map(block => block.id === command.id ? { ...block, enabled: true } : block) });
      return command.id;
    }
    const { marker, fields } = command;
    return append({ id: newId(), kind: 'marker', name: markerLabel(marker), marker, ...(fields ? { fields } : {}), enabled: true, role: 'system' });
  }
  return <EditorTokenEstimates>
    <EditorNameField value={value.name} change={name => change({ ...value, name })} />
    <header className="prompt-editor-header" ref={header}>
      <EditorTabs id={id} label={t('libraries.prompt_editor_sections')} tabs={promptEditorTabs}
        active={activeTab} select={setActiveTab} className="tabs library-editor-tabs" />
      <div className="prompt-editor-tools">
        {activeTab === 'main' && <button type="button" className="quiet" aria-label={t('libraries.add_text_block')}
          disabled={atLimit} onClick={() => {
            const id = append({ id: newId(), name: 'Text', enabled: true, kind: 'text', role: 'system', text: '' });
            if (id) reveal(id);
          }}>
          <Icon name="Plus" />{t('libraries.text_block')}
        </button>}
        <PromptMarkerTools main={activeTab === 'main'} sources={sources} repair={repairMarker} goTo={reveal} atLimit={atLimit} />
      </div>
    </header>
    <div role="tabpanel" id={`${id}-main-panel`} aria-labelledby={`${id}-main-tab`} hidden={activeTab !== 'main'}
      onInvalid={() => {
        // Reveal invalid block fields before the browser moves focus to the first one.
        if (activeTab !== 'main') flushSync(() => setActiveTab('main'));
      }}>
      <PromptBlocks value={value} change={change} sources={sources} revealId={revealId} finishReveal={finishReveal} />
    </div>
    <div role="tabpanel" id={`${id}-instructions-panel`}
      aria-labelledby={`${id}-instructions-tab`} hidden={activeTab !== 'instructions'}>
      <RegenerationFields value={value} change={change} />
      <PromptActionSection title={t('continue.action')} custom={Boolean(value.continuationInstruction?.trim())}>
        <PromptInstructionField label={t('continue.instruction')} help={t('continue.instruction_help')}
          value={value.continuationInstruction ?? defaultContinuationInstruction}
          change={continuationInstruction => change({ ...value, continuationInstruction })} />
      </PromptActionSection>
      <PromptActionSection title={t('impersonate.action')} custom={Boolean(value.impersonateInstruction?.trim())}>
        <PromptInstructionField label={t('impersonate.instruction')} help={t('impersonate.help', { variable: '{{draft}}' })}
          value={value.impersonateInstruction ?? defaultImpersonateInstruction}
          change={impersonateInstruction => change({ ...value, impersonateInstruction })} />
        <ImpersonateBlocks value={value} change={change} />
      </PromptActionSection>
      <PromptActionSection title={t('libraries.opening_scene')} custom={Boolean(value.openingInstruction?.trim())}>
        <PromptInstructionField label={t('opening.instruction')} help={t('opening.instruction_help')}
          value={value.openingInstruction ?? defaultOpeningInstruction}
          change={openingInstruction => change({ ...value, openingInstruction })} />
      </PromptActionSection>
    </div>
  </EditorTokenEstimates>;
}

function PromptBlocks({ value, change, sources, revealId, finishReveal }: {
  value: PromptPreset; change: (value: PromptPreset) => void; sources: MarkerSource[]; revealId?: string; finishReveal: () => void;
}) {
  useLocale();
  const listId = useId();
  const roleOptions = (['system', 'user', 'assistant'] as const).map(role => ({ value: role, label: stateLabel(role) }));
  const confirm = useConfirmation();
  function updateBlock(next: PromptBlock, index: number) {
    const previous = value.blocks[index];
    const blocks = value.blocks.map((block, i) => i === index ? next : block);
    if (next.kind === 'marker' && next.enabled &&
      (!previous.enabled || previous.kind !== 'marker' || previous.marker !== next.marker)) {
      const active = otherActivePlacements(sources, next);
      if (active.length) {
        confirm({
          tone: 'warning',
          title: msg('marker_picker.switch_title', { target: `#${index + 1} ${next.name}`, source: shortMarkerLabel(next.marker) }),
          message: msg('marker_picker.switch_detail', { current: active.map(p => `#${p.position} ${p.block.name}`).join(', ') }),
          actionLabel: msg('marker_picker.switch_action'),
          onConfirm: () => change({ ...value, blocks: blocks.map(block => active.some(p => p.block.id === block.id)
            ? { ...block, enabled: false } : block) }),
        });
        return;
      }
    }
    change({ ...value, blocks });
  }
  function move(from: number, to: number) {
    if (to < 0 || to >= value.blocks.length || from === to) return;
    change({ ...value, blocks: moveListItem(value.blocks, from, to) });
  }
  const reorder = useListReorder(move);
  return <div className="prompt-blocks" {...reorder.list}>{value.blocks.map((block, index) => <PromptBlockEditor key={block.id}
    block={block} index={index} count={value.blocks.length} listId={listId} roleOptions={roleOptions} reorder={reorder} move={move}
    sources={sources} reveal={block.id === revealId} finishReveal={finishReveal}
    update={next => updateBlock(next, index)}
    remove={() => change({ ...value, blocks: value.blocks.filter((_, i) => i !== index) })} />)}</div>;
}

function PromptBlockEditor({ block, sources, reveal, finishReveal, index, count, listId, roleOptions, reorder, move, update, remove }: {
  block: PromptBlock; sources: MarkerSource[]; reveal: boolean; finishReveal: () => void; index: number; count: number; listId: string;
  roleOptions: { value: PromptBlock['role']; label: string }[]; reorder: ReturnType<typeof useListReorder>;
  move: (from: number, to: number) => void; update: (block: PromptBlock) => void; remove: () => void;
}) {
  const [expanded, setExpanded] = useState(reveal);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!reveal) return;
    if (!expanded) { setExpanded(true); return; }
    content.current?.querySelector<HTMLElement>('textarea, [role="combobox"]')?.focus();
    finishReveal();
  }, [reveal, expanded, finishReveal]);
  const textBlock = block.kind === 'text';
  const { tokens, estimateNode } = useEditorTokenEstimate<HTMLDivElement>(textBlock ? block.text : undefined, { visibleOnly: true });
  const position = index + 1;
  const hasOriginalRoles = block.kind === 'marker' && block.marker === 'messages';
  const roleLabel = hasOriginalRoles ? t('libraries.original_roles') : stateLabel(block.role);
  const blockId = `${listId}-${position}`;
  const summaryEstimateId = `${blockId}-summary-tokens`;
  const nameEstimateId = `${blockId}-name-tokens`;
  const textEstimateId = `${blockId}-text-tokens`;
  // Draft recovery accepts incomplete presets, including conflicts made by older editors.
  const conflicting = block.enabled ? otherActivePlacements(sources, block) : [];
  const placementError = conflicting.length && block.kind === 'marker' ? t('marker_picker.duplicate', {
    source: shortMarkerLabel(block.marker), positions: [position, ...conflicting.map(p => p.position)].sort((a, b) => a - b).map(n => `#${n}`).join(', '),
  }) : '';
  const collapsedMarker = block.kind === 'marker' && !expanded;
  const collapsedEstimate = textBlock && !expanded;
  const disclosureLabel = t(expanded ? 'libraries.collapse_block_number' : 'libraries.expand_block_number', { number: position });
  const toggle = () => setExpanded(!expanded);
  return <section className={`prompt-block${reorder.rowClass(index, count)}`} aria-label={t('libraries.prompt_block', { value: position })}>
    <div className="block-heading" ref={estimateNode}>
      <span {...reorder.handle(index, block.id)} title={t('libraries.drag_to_reorder')} className="drag-handle" aria-label={t('libraries.drag_block', { value: position })}><Icon name="Menu" /></span>
      <label className="block-enabled">
        <input type="checkbox" aria-label={t('libraries.enable_block', { value: position })} checked={block.enabled}
          ref={field => { field?.setCustomValidity(placementError); }}
          onChange={event => update({ ...block, enabled: event.target.checked })} />
      </label>
      <button type="button" className="quiet block-summary" aria-expanded={expanded} aria-controls={`${blockId}-fields`}
        aria-labelledby={`${blockId}-name ${blockId}-disclosure`}
        aria-describedby={collapsedEstimate || collapsedMarker ? `${blockId}-role ${summaryEstimateId}` : `${blockId}-role`} onClick={toggle}>
        <span className="block-summary-text">
          <span className="block-summary-title">
            <FadingLabel id={`${blockId}-name`} className="block-summary-name" label={block.name.trim() ? block.name : t('libraries.block_name')} />
            {collapsedMarker && <small id={summaryEstimateId} className="marker-type-label" title={shortMarkerLabel(block.marker)}>{t('libraries.marker')}</small>}
            {collapsedEstimate && <EditorTokenCount id={summaryEstimateId} tokens={tokens} />}
          </span>
          <span id={`${blockId}-role`} className="small muted">{roleLabel}</span>
        </span>
        <Icon name={expanded ? 'ArrowShortTop' : 'ArrowShortBottom'} />
        <span id={`${blockId}-disclosure`} className="sr-only">{disclosureLabel}</span>
      </button>
      <div className="block-fields" id={`${blockId}-fields`} data-expanded={expanded}>
        <label className="block-name">
          <span className="block-name-label" aria-hidden="true">{t('libraries.block_name')}</span>
          <span className="block-name-entry">
            <input required aria-label={t('libraries.block_name')} value={block.name}
              aria-describedby={collapsedEstimate || collapsedMarker ? nameEstimateId : undefined}
              onInvalid={() => {
                // The collapsed name still participates in native form validation.
                if (!expanded) flushSync(() => setExpanded(true));
              }}
              onChange={event => update({ ...block, name: event.target.value })} />
            {collapsedMarker && <small id={nameEstimateId} className="marker-type-label" title={shortMarkerLabel(block.marker)}>{t('libraries.marker')}</small>}
            {collapsedEstimate && <EditorTokenCount id={nameEstimateId} tokens={tokens} />}
          </span>
        </label>
        <button type="button" className="quiet block-toggle" aria-expanded={expanded} aria-controls={`${blockId}-content`}
          title={t(expanded ? 'libraries.collapse_block' : 'libraries.expand_block')}
          aria-label={disclosureLabel} aria-describedby={collapsedEstimate || collapsedMarker ? nameEstimateId : undefined} onClick={toggle}>
          <Icon name={expanded ? 'ArrowShortTop' : 'ArrowShortBottom'} />
        </button>
        <div className="block-settings">
          <div className="block-role">
            {hasOriginalRoles
              ? <span className="small muted">{roleLabel}</span>
              : <Dropdown aria-label={t('libraries.role_for_block', { value: position })} value={block.role} options={roleOptions} minMenuWidth={176}
                  onChange={selected => {
                    const role = roleOptions.find(option => option.value === selected);
                    if (role) update({ ...block, role: role.value });
                  }} />}
          </div>
          <div className="block-actions">
            <button type="button" className="quiet" title={t('libraries.move_up')} aria-label={t('libraries.move_block_up', { value: position })}
              disabled={index === 0} onClick={() => move(index, index - 1)}><Icon name="ArrowLongTop" /></button>
            <button type="button" className="quiet" title={t('libraries.move_down')} aria-label={t('libraries.move_block_down', { value: position })}
              disabled={index === count - 1} onClick={() => move(index, index + 1)}><Icon name="ArrowLongBottom" /></button>
            <button type="button" className="quiet" title={t('libraries.delete_block')} aria-label={t('libraries.remove_block', { value: position })}
              onClick={remove}><Icon name="TrashOutline" /></button>
          </div>
        </div>
        {expanded && <div ref={content} className="block-content" id={`${blockId}-content`}>
          {textBlock ? <label>
            <span className="editor-token-label">
              <span>{t('libraries.block_text')}</span><EditorTokenCount id={textEstimateId} tokens={tokens} />
            </span>
            <EditorTextarea aria-label={t('libraries.block_text')} aria-describedby={textEstimateId}
              value={block.text} onChange={event => update({ ...block, text: event.target.value })} />
          </label> : <>
            <label>{t("libraries.marker_source")}<Dropdown aria-label={t("libraries.marker_source_for_block", { value: index + 1 })} value={block.marker} onChange={selected => {
              const marker = markers.find(marker => marker === selected);
              if (!marker || marker === block.marker) return;
              const { fields: _fields, fallback: _fallback, allowDepthPrompt: _allowDepthPrompt, ...base } = block;
              update({ ...base, name: block.name === 'Marker' || block.name === markerLabel(block.marker) ? markerLabel(marker) : block.name, marker, ...(marker === 'character' ? { fields: [...characterFields] } : {}) });
            }} options={sources.map(source => ({
              value: source.marker, label: localizedMarkerLabel(source.marker),
              disabled: block.enabled && markerOccupied(source) && source.marker !== block.marker,
              description: <MarkerOptionDescription source={source} currentBlockId={source.marker === block.marker ? block.id : undefined} />,
            }))} /></label>
            {(block.marker === 'card_system_prompt' || block.marker === 'card_post_history_instructions') &&
              <EstimatedEditorTextarea label={t('libraries.fallback_text')}
                help={t('libraries.used_when_the_card_field_is_empty', { value: '{{original}}' })}
                options={{ omitBlank: true, visibleOnly: true }} maxLength={100_000} value={block.fallback ?? ''}
                onChange={event => update({ ...block, fallback: event.target.value })} />}
            {block.marker === 'messages' && <label className="checkbox messages-marker-option"><input type="checkbox" checked={block.allowDepthPrompt ?? false} onChange={event => update({ ...block, allowDepthPrompt: event.target.checked })} />{t("libraries.allow_character_depth_prompt_injection")}</label>}
            {block.marker === 'character' && <MarkerFieldSelection label={t("libraries.included_character_fields")} options={characterFields.map(field => ({ value: field, label: characterFieldLabel(field) }))} selected={block.fields ?? [...characterFields]} change={fields => update({ ...block, fields })} />}
          </>}
        </div>}
      </div>
    </div>
  </section>;
}

function MarkerFieldSelection<T extends string>({ label, options, selected, change }: { label: string; options: readonly { value: T; label: string }[]; selected: readonly T[]; change: (selected: T[]) => void }) {
  useLocale();
  return <fieldset className="marker-fields"><legend>{label}</legend><p className="small muted">{t("libraries.checked_fields_become_separate_messages_in_this")}</p><div className="marker-field-options">{options.map(option => <label className="checkbox" key={option.value}><input type="checkbox" checked={selected.includes(option.value)} onChange={event => change(options.filter(candidate => candidate.value === option.value ? event.target.checked : selected.includes(candidate.value)).map(candidate => candidate.value))} />{option.label}</label>)}</div></fieldset>;
}
