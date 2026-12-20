import { InlineNotice } from '../ui/InlineNotice';
import { BranchReads, BranchReadsContext, SuggestionReads, WorkspaceReads, WorkspaceReadsContext } from '../workspace/sync/retained-reads';
import { useRetainedRead } from '../workspace/sync/useRetainedRead';
import { popupInput } from '../platform/input/popup-input';
import { DisclosureSummary } from '../ui/DisclosureSummary';
import { activeMemoryMode, requestInputLimit } from '../../shared/memory-mode';
import { compactChatDetailsOpen, storyShortcutProps, useStoryCommands } from '../platform/input/story-shortcuts';
import { WorkspaceNavigation, type WorkspaceDestination } from './WorkspaceNavigation';
import { useBrowserBooleanPreference } from '../platform/useBrowserBooleanPreference';
import { ActionMenu } from '../ui/controls/ActionMenu';
import { impersonate, SuggestionPanel, type SendableSuggestion } from '../features/story/composer/Impersonation';
import { TurnUsage } from '../features/story/transcript/TurnUsage';
import { PinnedTurns, saveTurnPin } from '../features/story/PinnedTurns';
import { BranchSearch } from '../features/search/BranchSearch';
import type { BranchSearchHit } from '../../shared/branch-search';
import { ChatBranches } from '../features/story/ChatBranches';
import { chatGroupId, readBranchSelections, storeBranchSelection } from '../workspace/chat-selection';
import { applyInstallIcon, applyTheme, useTheme } from '../styles/theme';
import { faviconLinks } from '../../shared/favicon';
import { stateLabel } from '../localization/localization-labels';
import type { MessageText } from '../localization/localization';
import { LocalizedError, formatMessage, useTextState, errorText, t, message as msg, useLocale, locale } from '../localization/localization';
import { chatBehaviorStatusSchema, type ChatBehaviorStatus } from '../../shared/chat-behavior';
import { actionShortcut, shortcutFocusScope } from '../platform/input/action-shortcuts';
import { isComposerSendKey, isMacKeyboard, isPhoneOrTablet, shortcutPopupOpen, workspaceShortcut } from '../platform/input/composer-shortcuts';
import { appearanceStatusSchema, defaultAppearance, type AppearanceStatus } from '../../shared/appearance';
import { roleplayConnectionId, chatDefaultsStatusSchema, initialChatDefaults, type ChatDefaultsStatus } from '../../shared/chat-defaults';
import { newId } from '../platform/uuid';
import { Icon } from '../ui/Icon';
import { ApplicationSettings } from '../features/settings/ApplicationSettings';
import { useOperatorAutosave } from '../features/settings/OperatorSettings';
import { useMemoryCleanup } from '../workspace/context/MemoryCleanupReview';
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import { ownerPasswordMinLength, ownerPasswordMaxLength, type MemorySnapshot } from '../../shared/contracts';
import { api, ApiError, datasetChanged } from '../platform/api';
import { changeSchema } from '../../shared/changes';
import { observeServerEvents } from '../platform/server-events';
import type { LauncherUpdate } from '../../shared/launcher-update';
import { LauncherUpdateNotice } from './LauncherUpdateNotice';
import { RefreshQueue, fullRefresh, mergeRefreshRequests, scopeForChange, workspaceRefresh, type RefreshRequest, type RefreshScope, type ResumeRefresh } from '../workspace/sync/refresh-queue';
import { useRequestPreview } from '../workspace/context/useRequestPreview';
import { RequestInspector, type InspectorView } from '../features/inspector/RequestInspector';
import { canJoinPreparation } from '../../shared/context';
import { hasPromptMarker, type LibrarySnapshot, type UnchangedLibrary } from '../../shared/library';
import { ChatSetup } from '../features/chat-setup/ChatSetup';
import { Libraries, type LibraryDestination } from '../features/library/Libraries';
import { emptyNewChatSelections, NewChatPage, type NewChatSelections } from '../features/chat-setup/NewChatPage';
import { useConfirmation } from '../ui/dialogs/Confirmation';
import { LibraryDraftContext, useLibraryLeaveGuard } from '../features/library/LibraryDraft';
import { useEditorLeaveGuard } from '../ui/editors/EditorLeaveGuard';
import { FadingLabel } from '../ui/controls/Controls';
import { appendContinuation, trimBoundaryNewlines } from '../../shared/text';
import { Memory } from '../features/memory/Memory';
import type { SummarySearchTarget } from '../features/memory/SummaryInspection';
import { PreparationStatus, TranscriptNotices } from '../features/story/generation/PreparationStatus';
import { transcriptInitialSize, transcriptBatchSize, transcriptWindowLimit, type StorySnapshot, type StorySuggestion, type TranscriptTurn } from '../../shared/transcript';
import { BudgetBreakdown, InputMeter, PromptPeek } from '../workspace/context/PromptPeek';
import { ConditionWarning, WarningActions, WarningDetails, WarningDialog, WarningMessages, WarningRecovery } from '../ui/dialogs/WarningDialog';
import { useTranscriptScroll } from '../features/story/transcript/useTranscriptScroll';
import { TranscriptScrollBoundary } from '../features/story/transcript/TranscriptScrollBoundary';
import { useChatDraft } from '../features/story/composer/useChatDraft';
import { ComposerNoticePanel, useComposerNotices, type ComposerNotice } from '../features/story/composer/ComposerNotices';
import { composerDraftSchema } from '../../shared/composer-draft';
import { useRegenerationDraft } from '../features/story/generation/useRegenerationDraft';
import { regenerateResponse, usePreviousSwipesPreference } from '../features/story/generation/regenerate-response';
import { continueResponse } from '../features/story/generation/continue-response';
import { TurnControls } from '../features/story/transcript/TurnControls';
import { isManualVariant } from '../../shared/manual-turns';
import { ManualTurnDialog, type ManualTarget } from '../features/story/composer/ManualTurnDialog';
import { GenerationProgress, ReasoningPreview } from '../features/story/transcript/Reasoning';
import { ChatMessage } from '../ui/text/ChatMessage';
import { ChatMarkdown } from '../ui/text/ChatMarkdown';
import { ChatTextarea, focusComposerAtEnd, focusSearchRange, readComposerPosition, restoreComposerPosition } from '../ui/text/ChatTextarea';
import { beginTextReplacement } from '../platform/input/text-undo';
import { ChatDetailsTarget, ChatWorkspace, useEscapeAction } from '../workspace/ChatWorkspace';
import { ChatCharacterPortrait } from '../ui/files/Pictures';
import { StorySkeleton, WorkspaceNavigationSkeleton } from '../features/story/StorySkeleton';
import { readStorySidebarLayout, StorySidebarIdentity } from '../features/story/StorySidebarIdentity';
import { useComposerKeyboard } from '../features/story/composer/useComposerKeyboard';
import { useTouchScrollGuard } from '../platform/input/useTouchScrollGuard';
import { useSettingsAutosave } from '../workspace/sync/useSettingsAutosave';
import { stagedCommand } from '../workspace/sync/staged-command';
import { turnEditCommandSchema } from '../../shared/guidance';
import { useAuthorNote } from '../features/story/useAuthorNote';
import { AuthorNoteDialog, useAuthorNoteSaveNotice } from '../features/story/AuthorNote';
import { lanStatusSchema, type LanSettings, type LanStatus } from '../../shared/lan';

type Session = { desktop: boolean; setupRequired: boolean; authenticated: boolean };
type TurnHit = Extract<BranchSearchHit, { kind: 'turn' }>;
type TranscriptJump = { chatId: string; turnId: string; revision: number; search?: { hit: TurnHit; edit: boolean } };
type PageRequest = { controller: AbortController; latest: boolean; search: boolean };
type Edit = { turnId: string; part: 'user' | 'assistant'; original: string; text: string; revision: number; partRevision: number; skipGuidance: boolean };
type AppFailure =
  | { kind: 'loading'; message: MessageText; timedOut?: string[] }
  | { kind: 'action'; message: MessageText; guidanceDismissal?: string };
const serverUnavailable = msg("app.cannot_reach_the_server_check_that_it");
// iPadOS can advertise a Mac when requesting desktop sites.
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function keepComposerKeyboard(event: MouseEvent) {
  // Keep the touch target above the keyboard until its click lands.
  if (isPhoneOrTablet(navigator) && event.button === 0 && event.target instanceof Element
    && event.target.closest('button') && document.activeElement?.id === 'turn-input') event.preventDefault();
}
function lastChat() {
  try { return localStorage.getItem('roleplay-chat') || null; }
  catch { return null; }
}
function rememberChat(id: string | null) {
  try {
    // An explicit close must survive reloads, even with saved chats available.
    localStorage.setItem('roleplay-chat', id ?? '');
  } catch { /* Selection is optional; the composer separately reports draft storage failures. */ }
}
function storyHasPicture(library: LibrarySnapshot | null, chatId: string | null) {
  const characterId = library?.chats.find(chat => chat.id === chatId)?.characterId;
  return Boolean(characterId && library?.characterPictures.some(picture => picture.characterId === characterId));
}

export function App() {
  useLocale();
  const [dataChanged, setDataChanged] = useState(false);
  const [dataCommandRecovery, setDataCommandRecovery] = useState(false);
  useEffect(() => { const changed = () => setDataChanged(true); window.addEventListener('ore-dataset-changed', changed); return () => window.removeEventListener('ore-dataset-changed', changed); }, []);
  const [session, setSession] = useState<Session | null>(null);
  const libraryLeave = useLibraryLeaveGuard(session?.authenticated === true);
  const [chatId, setChatId] = useState<string | null>(lastChat);
  const confirmCloseChat = useConfirmation(chatId);
  const [branchSelections, setBranchSelections] = useState(readBranchSelections);
  const [appearance, setAppearance] = useState<AppearanceStatus>(() => ({
    revision: 0,
    // Match the document skeleton until the authenticated appearance read completes.
    settings: document.documentElement.hasAttribute('data-hide-story-speaker-names')
      ? { ...defaultAppearance, showSpeakerNames: false } : defaultAppearance,
  }));
  const [appearanceLoaded, setAppearanceLoaded] = useState(false);
  useLayoutEffect(() => { if (appearanceLoaded) applyTheme(appearance.settings.theme); }, [appearanceLoaded, appearance.settings.theme]);
  const installIconTheme = appearance.settings.appIconTheme ?? appearance.settings.theme;
  useLayoutEffect(() => { if (appearanceLoaded) applyInstallIcon(installIconTheme); }, [appearanceLoaded, installIconTheme]);
  const [chatDefaults, setChatDefaults] = useState<ChatDefaultsStatus>(initialChatDefaults);
  const [appearanceError, setAppearanceError] = useTextState(null);
  const [chatBehavior, setChatBehavior] = useState<ChatBehaviorStatus | null>(null);
  const [chatBehaviorError, setChatBehaviorError] = useTextState(null);
  // Keep settings queues and failed choices through workspace navigation and reopening Settings.
  const appearanceEditor = useSettingsAutosave<AppearanceStatus['settings'], AppearanceStatus>({
    status: appearance, path: '/application/appearance', parse: value => appearanceStatusSchema.parse(value),
    committed: value => { setAppearanceLoaded(true); setAppearance(current => value.revision >= current.revision ? value : current); setAppearanceError(null); },
  });
  const behaviorEditor = useSettingsAutosave<ChatBehaviorStatus['settings'], ChatBehaviorStatus>({
    status: chatBehavior, path: '/application/chat-behavior', parse: value => chatBehaviorStatusSchema.parse(value),
    committed: value => { setChatBehavior(current => !current || value.revision >= current.revision ? value : current); setChatBehaviorError(null); },
  });
  const chatDefaultsEditor = useSettingsAutosave<ChatDefaultsStatus['settings'], ChatDefaultsStatus>({
    status: chatDefaults, path: '/application/chat-defaults', parse: value => chatDefaultsStatusSchema.parse(value),
    body: ({ revision, settings: { targetInputTokens, memoryMode, cacheInputLimit } }) => ({ revision, policy: { targetInputTokens, memoryMode, cacheInputLimit } }),
    committed: value => setChatDefaults(current => value.revision >= current.revision ? value : current),
  });
  const lanEditor = useSettingsAutosave<LanSettings, LanStatus>({
    status: null, path: '/application/lan', parse: value => lanStatusSchema.parse(value),
    body: ({ revision, settings }) => ({ revision, ...settings }),
  });
  const operatorEditor = useOperatorAutosave();
  const sendInFlight = useRef(false);
  const pendingDraftSend = useRef<string | null>(null);
  const [library, setLibrary] = useState<LibrarySnapshot | null>(null);
  const libraryCache = useRef<LibrarySnapshot | null>(null);
  const [liveStory, setSnapshot] = useState<StorySnapshot | null>(null);
  const [loadingStoryPicture, setLoadingStoryPicture] = useState<{ requestedChat: string; hasPicture: boolean } | null>(null);
  const snapshotRef = useRef(liveStory);
  snapshotRef.current = liveStory;
  const [storyBeforeCommand, setStoryBeforeCommand] = useState<StorySnapshot | null>(null);
  const workspaceReads = useMemo(() => new WorkspaceReads(), [session?.authenticated, dataChanged]);
  const branchReads = useMemo(() => new BranchReads(), [chatId, workspaceReads]);
  const swipePreference = usePreviousSwipesPreference();
  const [storySidebarVisible, setStorySidebarVisible] = useBrowserBooleanPreference('ore-story-sidebar-visible', true);
  const [toolRefresh, setToolRefresh] = useState(0);
  const [loadingPage, setLoadingPage] = useState<PageRequest | null>(null);
  const pageRequest = useRef<PageRequest | null>(null);
  const pageLoading = Boolean(loadingPage);
  function trackPageRequest(request: PageRequest | null) {
    pageRequest.current = request;
    setLoadingPage(request);
  }
  const refreshPending = useRef(false);
  const deferredRefresh = useRef<RefreshRequest | null>(null);
  const forceLatest = useRef(false);
  const [pageError, setPageError] = useTextState('');
  const [failure, setFailure] = useState<AppFailure | null>(null);
  const error = formatMessage(failure?.message);
  const [connectionWarning, setConnectionWarning] = useState<'visible' | 'dismissed' | null>(null);
  const reportLoadFailure = useCallback((message: MessageText, timedOut?: string[]) => {
    // A failed background read must not replace the action the user needs to resolve.
    setFailure(current => {
      if (current?.kind === 'action') return current;
      return { kind: 'loading', message, timedOut: timedOut && [...new Set([...(current?.timedOut ?? []), ...timedOut])] };
    });
  }, []);
  const [serverConnection, setServerConnection] = useState(0);
  const [online, setOnline] = useState(false);
  const [launcherUpdate, setLauncherUpdate] = useState<LauncherUpdate | null>(null);
  const connected = online && !connectionWarning;
  const [tab, setTab] = useState<'story' | 'settings' | 'request' | 'library' | 'memory' | 'data'>(() => libraryLeave.drafts.recovered() ? 'library' : 'story');
  // Setup can take over the workspace tab while a saved chat stays selected.
  const [newChatRequested, setNewChatRequested] = useState(() => {
    const editor = libraryLeave.drafts.recovered()?.editor;
    return editor !== undefined && 'returnTo' in editor && editor.returnTo === 'story';
  });
  const workspaceView = chatId === null || newChatRequested ? 'new-chat' : 'story';
  const view = tab === 'story' ? workspaceView : tab;
  // Keep the edit or submitted draft paired with its original transcript until confirmation.
  const snapshot = view === 'story' && liveStory?.id === chatId && storyBeforeCommand?.id === chatId
    ? storyBeforeCommand : liveStory;
  const regeneration = useRegenerationDraft(snapshot?.id === chatId && session?.authenticated && !dataChanged ? chatId : null, snapshot?.latestTurn?.complete ? snapshot.latestTurn.id : null);
  const refreshRegeneration = useEffectEvent((id?: string, revision?: number) => {
    if (!id || id === chatId) regeneration?.refresh(revision);
  });
  const memoryKey = snapshot && snapshot.id === chatId && tab === 'memory' && session?.authenticated && !dataChanged
    ? JSON.stringify([snapshot.revision, snapshot.memory.revision, toolRefresh]) : null;
  const memoryRead = useRetainedRead(branchReads.memory, memoryKey, async signal => ({
    snapshot: await api<MemorySnapshot>(`/chats/${chatId}/tools?detail=memory`, 'GET', undefined, signal), refreshId: toolRefresh,
  }), { fallback: 'app.cannot_load_chat_tools' });
  // Keep the currently open Memory editor available to copy after a dataset replacement.
  const displayedMemory = useRef<typeof memoryRead.value>(undefined);
  const displayed = dataChanged && tab === 'memory' && displayedMemory.current?.snapshot.id === chatId
    ? displayedMemory.current : memoryRead.value ?? memoryRead.previous;
  const toolSnapshot = displayed?.snapshot;
  useLayoutEffect(() => { displayedMemory.current = tab === 'memory' ? displayed : undefined; }, [tab, displayed]);
  const toolError = formatMessage(memoryRead.error);
  const memoryLeave = useEditorLeaveGuard(tab === 'memory' ? chatId : null);
  const leaveMemory = (action: () => void) => memoryLeave.leave(action);
  const chatSettingsLeave = useEditorLeaveGuard(session?.authenticated && tab === 'settings' ? snapshot?.id ?? null : null);
  const leaveEditor = tab === 'settings' ? chatSettingsLeave.leave : tab === 'memory' ? memoryLeave.leave : libraryLeave.leave;
  const visibleView = useRef(view);
  visibleView.current = view;
  const keyboardViewport = useComposerKeyboard(isPhoneOrTablet(navigator) && view === 'story');
  useTouchScrollGuard(isIOS && session?.authenticated === true && view === 'story');
  const [libraryTarget, setLibraryTarget] = useState<LibraryDestination | null>(null);
  const [homeSelections, setHomeSelections] = useState(emptyNewChatSelections);
  const reviewMemoryCleanup = useMemoryCleanup(command, `${chatId}:${tab}:${session?.authenticated}`);
  const refreshReader = useRef<(request: RefreshRequest) => Promise<void>>(async () => {});
  const [refreshQueue] = useState(() => new RefreshQueue(request => refreshReader.current(request)));
  const refresh = useCallback((scope: RefreshScope = fullRefresh, resume?: ResumeRefresh) => refreshQueue.request(scope, resume), [refreshQueue]);
  const usesComposerDraft = view === 'story' || view === 'request' || view === 'memory';
  const draftChatId = usesComposerDraft && snapshot?.id === chatId ? chatId : null;
  const observedDraftChat = useRef(draftChatId);
  observedDraftChat.current = draftChatId;
  const refreshWithStory = useCallback((id: string, sent: boolean) => {
    const story = snapshotRef.current;
    if (observedDraftChat.current !== id || story?.id !== id || (!story.suggestion && !sent)) return false;
    void refresh({ story: true });
    return true;
  }, [refresh]);
  const drafts = useChatDraft(chatId, draftChatId,
    session?.authenticated === true && !dataChanged, refreshWithStory);
  const [sendableSuggestion, setSendableSuggestion] = useState<SendableSuggestion | null>(null);
  const [applyingSuggestion, setApplyingSuggestion] = useState<{ chatId: string; attempt: StorySuggestion; draft: string; localEditId: string } | null>(null);
  const [appliedSuggestionId, setAppliedSuggestionId] = useState<string>();
  const savingSuggestion = applyingSuggestion?.chatId === chatId ? applyingSuggestion : null;
  // Draft and Story notifications can arrive in either order before the PUT returns.
  // Keep the previous display through acknowledgement, unless the player types a newer edit.
  const draft = savingSuggestion && savingSuggestion.localEditId === drafts.localEditId ? savingSuggestion.draft : drafts.text;
  const refreshDraft = drafts.refresh;
  const notifyDraft = drafts.notify;
  const [busy, setBusy] = useState(false);
  const [awaitingSend, setAwaitingSend] = useState<{ chatId: string; showNotice: boolean } | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const composerForm = useRef<HTMLFormElement>(null);
  const suggestionFocus = useRef<{
    field: HTMLTextAreaElement; localEditId: string; revision: number; recordReplacement: () => void;
  } | null>(null);
  useLayoutEffect(() => {
    const request = suggestionFocus.current;
    suggestionFocus.current = null;
    if (!request || request.localEditId !== drafts.localEditId || request.revision !== drafts.savedRevision) return;
    const { field } = request;
    if (!field.isConnected || field.form !== composerForm.current) return;
    request.recordReplacement();
    focusComposerAtEnd(field);
  }, [appliedSuggestionId, drafts.localEditId, drafts.savedRevision]);
  const observeEditHeader = useCallback((header: HTMLDivElement | null) => {
    const field = header?.parentElement;
    if (!header || !field) return;
    const measure = () => field.style.setProperty('--composer-edit-header-height', `${header.offsetHeight}px`);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(header);
    return () => {
      observer.disconnect();
      field.style.removeProperty('--composer-edit-header-height');
    };
  }, []);
  const draftPosition = useRef<{
    chatId: string;
    position: ReturnType<typeof readComposerPosition>;
    keyboardOpener: HTMLElement | null;
  } | null>(null);
  const editSaveInFlight = useRef(false);
  const [peek, setPeek] = useState(false);
  const [pinnedChat, setPinnedChat] = useState<string | null>(null);
  const [searchChat, setSearchChat] = useState<string | null>(null);
  const [summaryTarget, setSummaryTarget] = useState<SummarySearchTarget | null>(null);
  const [locatedTurn, setLocatedTurn] = useState<TurnHit | null>(null);
  const editMatch = useRef<TurnHit | null>(null);
  const [jumpTarget, setJumpTarget] = useState<TranscriptJump | null>(null);
  const [branchDialog, setBranchDialog] = useState<{ through?: { id: string; ordinal: number } } | null>(null);
  const [manualTarget, setManualTarget] = useState<ManualTarget | null>(null);
  const [viewGuideVersion, setViewGuideVersion] = useState<number | null>(null);
  const [authorNoteOpen, setAuthorNoteOpen] = useState(false);
  useEffect(() => { setAuthorNoteOpen(false); setBranchDialog(null); setManualTarget(null); }, [chatId, tab]);
  useEffect(() => {
    if (view !== 'memory') setSummaryTarget(null);
    if (view !== 'story' || dataChanged || !session?.authenticated) {
      setSearchChat(null);
      setLocatedTurn(null);
    }
  }, [view, dataChanged, session?.authenticated]);
  useLayoutEffect(() => {
    if (summaryTarget && view === 'memory' && memoryRead.value) setSummaryTarget(null);
  }, [summaryTarget, view, memoryRead.value]);
  const [contextExpanded, setContextExpanded] = useState(false);
  const [chatDetailsTarget, setChatDetailsTarget] = useState<HTMLDivElement | null>(null);
  const [inspectorRequestId, setInspectorRequestId] = useState('');
  const [inspectorView, setInspectorView] = useState<InspectorView | null>(null);
  useEffect(() => { if (tab !== 'request') setInspectorView(null); }, [tab]);
  const toolComposerPosition = useRef<{ chatId: string; position: ReturnType<typeof readComposerPosition> } | null>(null);
  function openStoryTool(tool: 'settings' | 'memory' | 'request') {
    const field = composerForm.current?.elements.namedItem('turn-input');
    toolComposerPosition.current = chatId && field instanceof HTMLTextAreaElement
      ? { chatId, position: readComposerPosition(field) } : null;
    setTab(tool);
  }
  const returnToChat = useCallback(() => {
    setTab('story');
    setPeek(false);
    setInspectorRequestId('');
  }, []);
  const chatToolsLoading = tab === 'settings' && chatId !== null && !snapshot
    || tab === 'memory' && snapshot && (toolSnapshot?.id !== snapshot.id || (summaryTarget && !memoryRead.value));
  useEscapeAction(session?.authenticated && library && chatToolsLoading ? returnToChat : undefined);
  const cancelEdit = useCallback(() => {
    if (!editSaveInFlight.current) setEdit(null);
  }, []);
  const loadId = useRef(0);
  const transcriptFrame = useRef<HTMLDivElement>(null);
  const { transcript, awayFromLatest, scrollToLatest, preservePosition, followingLatest, jumpToTurn, captureScroll, restoreScroll } =
    useTranscriptScroll(view === 'story' ? snapshot?.id ?? null : null, snapshot);
  const scrollAfterSend = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (scrollAfterSend.current && view === 'story' && snapshot?.id === scrollAfterSend.current) scrollToLatest();
    scrollAfterSend.current = null;
  });
  useLayoutEffect(() => {
    if (!edit) return;
    const field = composerForm.current?.elements.namedItem('turn-input');
    if (field instanceof HTMLTextAreaElement) {
      if (editMatch.current) focusSearchRange(field, edit.original, editMatch.current);
      else focusComposerAtEnd(field);
    }
    editMatch.current = null;
  }, [edit?.turnId, edit?.part]);
  useLayoutEffect(() => {
    const saved = draftPosition.current;
    if (!saved || edit) return;
    if (saved.chatId !== chatId) {
      draftPosition.current = null;
      return;
    }
    // A save can finish in another view. Consume the position when this
    // branch's draft is actually back in the composer.
    const form = composerForm.current;
    const field = form?.elements.namedItem('turn-input');
    if (!form || !(field instanceof HTMLTextAreaElement)) return;
    draftPosition.current = null;
    if (isPhoneOrTablet(navigator)) field.blur();
    else if (!toolComposerPosition.current && (document.activeElement === document.body || form.contains(document.activeElement))) {
      // Returning to the draft would give native text-editing keys (e.g. Ctrl+E)
      // a different meaning after a shortcut invoked from outside the composer.
      if (saved.keyboardOpener) {
        field.blur();
        if (saved.keyboardOpener.isConnected) saved.keyboardOpener.focus({ preventScroll: true });
      } else {
        field.focus({ preventScroll: true });
      }
    }
    restoreComposerPosition(field, saved.position);
  }, [Boolean(edit), chatId, view, snapshot?.id]);
  useLayoutEffect(() => {
    if (view === 'settings' || view === 'memory' || view === 'request') return;
    const saved = toolComposerPosition.current;
    if (view === 'story' && saved && saved.chatId === chatId) {
      const field = composerForm.current?.elements.namedItem('turn-input');
      if (!(field instanceof HTMLTextAreaElement)) return;
      restoreComposerPosition(field, saved.position);
    }
    toolComposerPosition.current = null;
  }, [view, chatId, snapshot?.id]);
  const reportServerError = useCallback(() => setConnectionWarning(current => current ?? 'visible'), []);
  const clearServerError = useCallback(() => setConnectionWarning(null), []);
  const sessionRead = useRef<Promise<boolean> | null>(null);
  const refreshSession = useCallback((afterAuthChange = false) => {
    if (sessionRead.current && !afterAuthChange) return sessionRead.current;
    const read = api<Session>('/session', 'GET', undefined, AbortSignal.timeout(5_000)).then(current => {
      if (sessionRead.current !== read) return false;
      if (!current.authenticated && libraryCache.current) {
        // Validate a resumed editor against a fresh Library after sign-in.
        loadId.current++;
        libraryCache.current = null;
        setLibrary(null);
      }
      if (!current.authenticated) setLoadingStoryPicture(null);
      setSession(current);
      clearServerError();
      return current.authenticated;
    }).catch(() => {
      if (sessionRead.current === read) reportServerError();
      return false;
    }).finally(() => {
      if (sessionRead.current === read) sessionRead.current = null;
    });
    sessionRead.current = read;
    return read;
  }, [clearServerError, reportServerError]);
  useEffect(() => {
    if (drafts.syncError) void refreshSession();
  }, [drafts.syncError, refreshSession]);
  const editRef = useRef(edit);
  editRef.current = edit;
  function publishStory(state: StorySnapshot | null) {
    if (state?.composerDraft) drafts.acceptStoryDraft(state.id, state.composerDraft);
    snapshotRef.current = state;
    setSnapshot(state);
  }
  function showConfirmedStory(state: StorySnapshot, latest: boolean) {
    if (selectedChat.current !== state.id || visibleView.current !== 'story' || datasetChanged()) return;
    const current = snapshotRef.current;
    // Keep newer stream output if a notification already reached the displayed window.
    if (current?.id === state.id && (current.revision > state.revision
      || (current.revision === state.revision && !(latest && current.page.hasNewer)))) return;
    preservePosition(!latest && Boolean(current?.page.hasNewer));
    loadId.current++;
    pageRequest.current?.controller.abort();
    trackPageRequest(null);
    publishStory(state);
    const deferred = takeDeferredRefresh();
    if (deferred) void refresh(deferred.scope, deferred.resume);
  }
  function takeDeferredRefresh() {
    const deferred = deferredRefresh.current;
    deferredRefresh.current = null;
    refreshPending.current = false;
    return deferred;
  }
  refreshReader.current = async request => {
    const { scope: requested, resume } = request;
    if (pageRequest.current) {
      refreshPending.current = true;
      deferredRefresh.current = mergeRefreshRequests(deferredRefresh.current, request);
      return;
    }
    const requestedChat = selectedChat.current;
    const id = ++loadId.current;
    const signal = AbortSignal.timeout(15_000);
    // Track blocking reads by endpoint so cached data and unrelated successes cannot clear a timeout.
    const requiredReads = new Map<string, boolean>();
    try {
      const read = <T,>(path: string) => api<T>(path, 'GET', undefined, signal);
      const readRequired = async <T,>(path: string, query = '') => {
        requiredReads.set(path, false);
        const value = await read<T>(path + query);
        requiredReads.set(path, true);
        return value;
      };
      const cached = libraryCache.current;
      const scope = cached ? requested : fullRefresh;
      // Creation and import can select a branch before a queued refresh sees it in the library.
      const readLibrary = scope.library || (requestedChat && !cached?.chats.some(branch => branch.id === requestedChat));
      const libraryQuery = new URLSearchParams({ includeLorebookUses: 'false' });
      if (cached?.builtinPresetCatalog) {
        libraryQuery.set('knownRevision', String(cached.revision));
        libraryQuery.set('knownBuiltinCatalog', cached.builtinPresetCatalog);
      }
      const [update, appearanceResult, defaults, behaviorResult] = await Promise.all([
        readLibrary ? readRequired<LibrarySnapshot | UnchangedLibrary>('/library', `?${libraryQuery}`) : null,
        scope.appearance ? read<unknown>('/application/appearance')
          .then(value => ({ value: appearanceStatusSchema.parse(value), error: null }))
          .catch(error => ({ value: null, error: errorText(error, msg("app.chat_appearance_could_not_be_loaded")) })) : null,
        scope['chat-defaults'] ? readRequired<unknown>('/application/chat-defaults').then(value => chatDefaultsStatusSchema.parse(value)) : null,
        scope['chat-behavior'] ? read<unknown>('/application/chat-behavior')
          .then(value => ({ value: chatBehaviorStatusSchema.parse(value), error: null }))
          .catch(error => ({ value: null, error: errorText(error, msg('chat_behavior.read_failed')) })) : null,
      ]);
      // Keep existing editors/transcript available to copy after a dataset replacement.
      if (id !== loadId.current || requestedChat !== selectedChat.current || datasetChanged()) return;
      let items: LibrarySnapshot;
      if (!update) {
        if (!cached) throw new LocalizedError(msg('app.library_refresh_has_no_matching_saved_version'));
        items = cached;
      } else if ('unchanged' in update) {
        if (!cached || cached.revision !== update.revision) throw new LocalizedError(msg("app.library_refresh_has_no_matching_saved_version"));
        items = { ...cached, chats: update.chats };
      } else items = update;
      const selected = items.chats.find(branch => branch.id === requestedChat)?.id ?? null;
      // The loading layout can use confirmed appearance and branch metadata before the transcript arrives.
      if (appearanceResult?.value) {
        const nextAppearance = appearanceResult.value;
        setAppearanceLoaded(true);
        setAppearance(current => nextAppearance.revision >= current.revision ? nextAppearance : current);
      }
      if (requestedChat && snapshotRef.current?.id !== selected) {
        setLoadingStoryPicture({ requestedChat, hasPicture: storyHasPicture(items, selected) });
      }
      // Reconcile streamed replies at the destination of a pending Send, even from an older page.
      const current = forceLatest.current || (selected && pendingDraftSend.current === selected) ? null : snapshotRef.current;
      const keepWindow = current?.id === selected && (current.page.hasNewer || !followingLatest() || Boolean(editRef.current));
      const parameters = new URLSearchParams({ limit: String(current?.id === selected ? Math.max(transcriptInitialSize, current.page.turns.length) : transcriptInitialSize) });
      if (selected) parameters.set('knownDraftRevision', String(drafts.knownRevision(selected)));
      if (editRef.current && selected === requestedChat) parameters.set('editingTurnId', editRef.current.turnId);
      const first = current?.page.turns[0];
      if (keepWindow && first) parameters.set('anchor', first.id);
      const storyPath = selected ? `/chats/${selected}/story` : null;
      let state: StorySnapshot | null;
      let windowReset = false;
      const readStory = scope.story || current?.id !== selected;
      try { state = !readStory ? current : storyPath ? await readRequired<StorySnapshot>(storyPath, `?${parameters}`) : null; }
      catch (error) {
        if (id !== loadId.current) return;
        if (!(error instanceof ApiError) || error.status !== 409 || !storyPath) throw error;
        parameters.delete('anchor');
        parameters.delete('limit');
        state = await readRequired<StorySnapshot>(storyPath, `?${parameters}`);
        windowReset = true;
      }
      if (id === loadId.current && requestedChat === selectedChat.current && !datasetChanged()) {
        libraryCache.current = items;
        forceLatest.current = false;
        if (readStory) preservePosition(Boolean(current?.page.hasNewer));
        if (windowReset) {
          scrollToLatest();
          setPageError(msg("app.the_displayed_history_was_removed_or_replaced"));
        }
        if (readStory) {
          const selectionChanged = snapshotRef.current?.id !== state?.id;
          publishStory(state);
          setLoadingStoryPicture(null);
          if (state && selectionChanged) {
            const groupId = state.groupId ?? state.id;
            if (branchSelections.get(groupId) !== state.id) {
              setBranchSelections(previous => new Map(previous).set(groupId, state.id));
            }
            storeBranchSelection(groupId, state.id);
          }
        }
        if (update) setLibrary(items);
        if (scope.tools) setToolRefresh(value => value + 1);
        if (defaults) setChatDefaults(current => defaults.revision >= current.revision ? defaults : current);
        if (appearanceResult) setAppearanceError(appearanceResult.error);
        if (behaviorResult?.value) {
          const nextBehavior = behaviorResult.value;
          setChatBehavior(current => !current || nextBehavior.revision >= current.revision ? nextBehavior : current);
        }
        if (behaviorResult) setChatBehaviorError(behaviorResult.error);
        if (selected !== requestedChat) {
          setChatId(selected); setEdit(null); setPeek(false); setInspectorRequestId('');
          if (lastChat() === requestedChat) rememberChat(null);
        }
        if (!selected) setTab(current => current === 'library' || current === 'data' ? current : 'story');
        setFailure(current => {
          if (current?.kind !== 'loading' || !current.timedOut) return current;
          const remaining = current.timedOut.filter(path => !requiredReads.get(path) && (!path.startsWith('/chats/') || path === storyPath));
          if (remaining.length === 0) return null;
          return remaining.length === current.timedOut.length ? current : { ...current, timedOut: remaining };
        });
      }
    } catch (error) {
      if (id !== loadId.current || datasetChanged()) return;
      if (error instanceof ApiError && error.status === 401) void refreshSession();
      // The selected branch may have been deleted between the library and story reads.
      else if (error instanceof ApiError && error.code === 'chat_not_found') void refresh(workspaceRefresh);
      else if (error instanceof ApiError) reportLoadFailure(errorText(error));
      else if (signal.aborted) {
        if (await refreshSession() && id === loadId.current && requestedChat === selectedChat.current && !datasetChanged()) {
          if (refreshQueue.retryAfterResume(request)) return;
          const timedOut = [...requiredReads].flatMap(([path, loaded]) => loaded ? [] : [path]);
          reportLoadFailure(msg('app.refresh_timed_out'), timedOut);
        }
      } else reportServerError();
    } finally {
      // Page movement and chat switches invalidate reads already in flight.
      // Retain their scopes: without periodic polling, dropping a settings
      // notification here could leave its new value unseen indefinitely.
      if (!datasetChanged() && (id !== loadId.current || requestedChat !== selectedChat.current)) void refresh(requested, resume);
    }
  };
  const latestRefresh = useRef(refresh);
  latestRefresh.current = refresh;
  const selectedChat = useRef(chatId);
  selectedChat.current = chatId;
  const recoverConnection = useCallback(async () => {
    if (await refreshSession()) {
      if (observedDraftChat.current) void refreshDraft(observedDraftChat.current);
      await refresh();
    }
  }, [refreshSession, refresh, refreshDraft]);
  useEffect(() => { void refreshSession(); }, [refreshSession]);
  useEffect(() => {
    if (!connectionWarning) return;
    let checking = false;
    const timer = setInterval(() => {
      if (!checking) { checking = true; void recoverConnection().finally(() => { checking = false; }); }
    }, 2_000);
    return () => clearInterval(timer);
  }, [connectionWarning, recoverConnection]);
  useEffect(() => {
    if (!session?.authenticated) return;
    // Reading saved state must also work when the observer cannot connect.
    void refresh();
    const opened = () => {
      setServerConnection(value => value + 1);
      refreshRegeneration();
      setOnline(true); clearServerError(); void refresh();
      if (observedDraftChat.current) void refreshDraft(observedDraftChat.current);
    };
    const changed = (event: MessageEvent) => {
      let scope: RefreshScope | null = fullRefresh;
      try {
        const parsed = changeSchema.safeParse(JSON.parse(event.data));
        if (parsed.success) {
          const change = parsed.data;
          if (change.kind === 'regeneration-draft') refreshRegeneration(change.chatId, change.revision);
          if (change.kind === 'draft' && selectedChat.current === change.chatId) {
            notifyDraft(change.chatId, change.revision, observedDraftChat.current === change.chatId);
          }
          scope = scopeForChange(change, selectedChat.current, visibleView.current === 'story');
        }
      } catch { /* Unknown/older notifications reconcile from authoritative state. */ }
      if (scope) void refresh(scope);
    };
    const stopEvents = observeServerEvents(opened, () => { setOnline(false); void refreshSession(); }, changed, setLauncherUpdate);
    const resume = () => {
      const check = refreshSession();
      void refresh(fullRefresh, 'initial');
      return check;
    };
    const resumed = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      void resume().then(authenticated => {
        if (authenticated && observedDraftChat.current) void refreshDraft(observedDraftChat.current);
      });
    };
    window.addEventListener('pageshow', resumed);
    const visible = () => { if (document.visibilityState === 'visible') void resume(); };
    const offline = reportServerError;
    const online = () => { void recoverConnection(); };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    if (!navigator.onLine) offline();
    return () => {
      stopEvents();
      window.removeEventListener('pageshow', resumed);
      setOnline(false);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
    };
  }, [session?.authenticated, refresh, refreshDraft, notifyDraft, refreshSession, clearServerError, reportServerError, recoverConnection]);
  useEffect(() => {
    if (session?.authenticated && libraryCache.current) void refresh({ story: true });
  }, [chatId, session?.authenticated, refresh]);
  useEffect(() => {
    // State notifications keep the saved window current while it is hidden.
    // Catch up on return when the observer is unavailable or live output was hidden.
    const current = snapshotRef.current;
    if (view === 'story' && session?.authenticated && current && (!online || current.latestGeneration?.status === 'running')) {
      void refresh({ story: true });
    }
  }, [view, session?.authenticated, refresh]);

  useEffect(() => { setPeek(false); setInspectorRequestId(''); }, [snapshot?.id]);
  useEffect(() => {
    return () => { pageRequest.current?.controller.abort(); };
  }, [chatId, view, session?.authenticated]);
  useEffect(() => { if (dataChanged) pageRequest.current?.controller.abort(); }, [dataChanged]);

  useLayoutEffect(() => {
    if (!jumpTarget) return;
    if (snapshot?.id === jumpTarget.chatId && view === 'story') jumpToTurn(jumpTarget.turnId, jumpTarget.search && !jumpTarget.search.edit);
    setJumpTarget(null);
  }, [jumpTarget, snapshot?.id, view, jumpToTurn]);

  async function moveTranscript(direction: 'older' | 'newer' | 'latest' | TranscriptJump, automatic = false) {
    const jump = typeof direction === 'object' ? direction : null;
    const jumpFailure = jump?.search ? 'search.open_failed' : 'pins.jump_failed';
    const current = snapshotRef.current;
    const toLatest = direction === 'latest';
    const editTurnId = editRef.current?.turnId;
    const keepsCurrentEdit = toLatest || jump?.search?.edit === false;
    if (toLatest && current && !current.page.hasNewer) {
      pageRequest.current?.controller.abort();
      scrollToLatest();
      return;
    }
    if (!current || datasetChanged() || (jump && current.id !== jump.chatId)
      || (pageRequest.current && (!toLatest || pageRequest.current.latest)) || (editTurnId && !keepsCurrentEdit)) {
      if (jump) throw new LocalizedError(msg(jumpFailure));
      return;
    }
    // The floating action menu takes focus outside the transcript while open.
    const focusedTurn = () => document.activeElement?.closest<HTMLElement>('[data-turn-id]') ??
      transcript.current?.querySelector('[data-turn-id] [aria-haspopup="menu"][aria-expanded="true"]')?.closest<HTMLElement>('[data-turn-id]');
    if (automatic && (focusedTurn() || document.querySelector('dialog[open]'))) return;
    if (direction === 'older' && !current.page.hasOlder || direction === 'newer' && !current.page.hasNewer) return;
    const parameters = new URLSearchParams();
    if (editTurnId) parameters.set('editingTurnId', editTurnId);
    parameters.set('knownDraftRevision', String(drafts.knownRevision(current.id)));
    if (jump) {
      parameters.set('anchor', jump.turnId);
      parameters.set('revision', String(jump.revision));
    } else if (direction !== 'latest') {
      const first = current.page.turns[0];
      if (!first) return;
      parameters.set('anchor', first.id);
      parameters.set('shift', String(direction === 'older' ? -transcriptBatchSize : transcriptBatchSize));
      parameters.set('limit', String(Math.min(transcriptWindowLimit, current.page.turns.length + transcriptBatchSize)));
      parameters.set('revision', String(current.revision));
    }
    const id = ++loadId.current;
    const controller = new AbortController();
    pageRequest.current?.controller.abort();
    trackPageRequest({ controller, latest: toLatest, search: Boolean(jump?.search) });
    setPageError('');
    try {
      let state = await api<StorySnapshot>(`/chats/${current.id}/story?${parameters}`, 'GET', undefined, controller.signal);
      // Notifications received during a page load may invalidate its captured revision.
      // Recheck that same revision before presenting a delayed page; stream-only
      // notifications remain compatible and reconcile the latest partial output.
      if (refreshPending.current && direction !== 'latest') {
        state = await api<StorySnapshot>(`/chats/${current.id}/story?${parameters}`, 'GET', undefined, controller.signal);
      }
      const activeEdit = editRef.current;
      if (id !== loadId.current || controller.signal.aborted || datasetChanged() || selectedChat.current !== current.id || visibleView.current !== 'story'
        || (activeEdit && (!keepsCurrentEdit || activeEdit.turnId !== editTurnId))) {
        if (jump) throw new LocalizedError(msg(jumpFailure));
        return;
      }
      const focusedTurnId = focusedTurn()?.dataset.turnId;
      if (jump) {
        const turn = state.page.turns.find(turn => turn.id === jump.turnId);
        if (!turn) throw new LocalizedError(msg(jumpFailure));
        if (jump.search) {
          const { hit, edit: editing } = jump.search;
          const part = turn[hit.part];
          if (state.revision !== jump.revision || part.revision !== hit.partRevision || part.text.slice(hit.start, hit.end) !== hit.match
            || (hit.part === 'assistant' && (turn.assistant.variantId ?? null) !== hit.selectedVariantId)
            || (editing && (state.preparing || state.memory.awaitingReview || state.guidance?.status === 'running' || state.latestGeneration?.status === 'running'))) {
            throw new LocalizedError(msg(jumpFailure));
          }
          if (editing) beginTurnEdit(state, turn, hit.part, hit);
          setLocatedTurn(editing ? null : hit);
          setSearchChat(null);
        } else setLocatedTurn(null);
        setPinnedChat(null);
        setJumpTarget(jump);
      } else if (document.querySelector('dialog[open]') || (!toLatest && focusedTurnId && !state.page.turns.some(turn => turn.id === focusedTurnId))) return;
      preservePosition(direction !== 'latest');
      if (direction === 'latest') scrollToLatest();
      publishStory(state);
    } catch (error) {
      if (id === loadId.current && !controller.signal.aborted) {
        if (error instanceof ApiError && error.status === 409) refreshPending.current = true;
        if (error instanceof ApiError && error.status === 401) void refreshSession();
        if (!jump) setPageError(errorText(error, msg("app.cannot_load_this_part_of_the_story")));
      }
      if (jump) throw new LocalizedError(msg(jumpFailure));
    } finally {
      if (pageRequest.current?.controller === controller) {
        trackPageRequest(null);
        if (refreshPending.current) {
          const deferred = takeDeferredRefresh();
          void latestRefresh.current(deferred?.scope, deferred?.resume);
        }
      }
    }
  }
  const moveRef = useRef(moveTranscript);
  moveRef.current = moveTranscript;
  useEffect(() => {
    const root = transcript.current;
    if (!root || view !== 'story' || !snapshot || edit || pageError) return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) {
        const direction = entry.target.getAttribute('data-history-direction');
        if (direction === 'older' || direction === 'newer') void moveRef.current(direction, true);
      }
    }, { root, rootMargin: '160px 0px' });
    for (const sentinel of root.querySelectorAll('[data-history-direction]')) observer.observe(sentinel);
    return () => observer.disconnect();
  }, [view, snapshot?.id, snapshot?.page, edit, pageError]);

  const active = snapshot?.latestGeneration?.status === 'running' ? snapshot.latestGeneration : undefined;
  const preparation = snapshot?.preparation;
  const preparing = preparation?.status === 'running' ? preparation : undefined;
  const guidance = snapshot?.guidance;
  const learning = guidance?.status === 'running';
  const working = Boolean(active || preparing || learning);
  const authorNote = useAuthorNote(snapshot, working || busy || dataChanged, (id, status) => {
    const current = snapshotRef.current;
    if (current?.id !== id || status.revision < current.revision) return;
    // Retire pagination before applying the acknowledged settings revision.
    loadId.current++;
    pageRequest.current?.controller.abort();
    trackPageRequest(null);
    const deferred = takeDeferredRefresh();
    const next = { ...current, revision: status.revision, settings: { ...current.settings, authorNote: status.settings } };
    snapshotRef.current = next;
    setSnapshot(next);
    void latestRefresh.current(fullRefresh, deferred?.resume);
  });
  const summariesEnabled = hasPromptMarker(snapshot?.sources.prompt, 'summary');
  const memoryNeedsReview = Boolean(snapshot?.memory.stale || snapshot?.memory.refusalBlocked);
  const memoryStale = summariesEnabled && memoryNeedsReview;
  const impersonateUsesSummary = snapshot?.sources.prompt?.blocks.some(block => block.marker === 'summary' && block.impersonate) ?? summariesEnabled;
  const impersonateMemoryStale = impersonateUsesSummary && memoryNeedsReview;
  const pending = snapshot?.latestTurn?.complete === false;
  const latest = snapshot?.latestGeneration;
  const suggestion = savingSuggestion?.attempt ?? (snapshot?.suggestion?.id === appliedSuggestionId ? undefined : snapshot?.suggestion);
  const recoveredEdit = edit && snapshot && snapshot.existingEditTurnId !== edit.turnId
    && !snapshot.page.turns.some(turn => turn.id === edit.turnId) ? edit : null;
  const composerEdit = recoveredEdit ? null : edit;
  const hasDraft = Boolean(draft.trim());
  const suggestionReads = useMemo(() => new SuggestionReads(), [branchReads, suggestion?.sessionId]);
  const hasSuggestionPanel = Boolean(suggestion?.sessionId);
  const continuationTarget = !hasSuggestionPanel && !drafts.unconfirmedSubmission && !hasDraft && snapshot?.latestTurn?.complete ? snapshot.latestTurn : null;
  const continuationBlocked = continuationTarget?.continuationBlocked;
  const continuationPreview = !continuationBlocked && (!working || active?.kind === 'continuation') && !drafts.recovery
    ? continuationTarget?.id : undefined;
  const openingPreview = snapshot?.totalTurns === 0 && !working && !hasDraft && !drafts.recovery
    && hasPromptMarker(snapshot.sources.prompt, 'messages');
  const interruption = preparation?.status === 'interrupted' && preparation.generationId === latest?.id
    ? preparation.errorMessage ?? preparation.error : null;
  const latestError = interruption ?? latest?.errorMessage ?? latest?.error;
  const preview = useRequestPreview(branchReads.estimates, snapshot, tab === 'settings' || preparing?.generationId ? '' : draft,
    view !== 'library' && view !== 'data' && view !== 'new-chat', tab === 'request' && (!inspectorRequestId || inspectorView === 'compare') || peek,
    tab === 'memory' || tab === 'settings' ? undefined
      : openingPreview ? { kind: 'opening' }
      : continuationPreview ? { kind: 'continuation', turnId: continuationPreview } : undefined);
  const currentRequest = snapshot?.connection && (tab !== 'settings' || preview.estimateCurrent) ? preview.estimate : null;
  const awaitingDraft = drafts.awaitingRevision && usesComposerDraft && !pending;
  const inspectionCurrent = preview.current && !awaitingDraft;
  const liveError = awaitingDraft ? (drafts.syncError ? msg('composer_draft.sync_failed') : '') : preview.error;
  const retryLive = awaitingDraft ? drafts.retry : preview.retry;
  const previewError = formatMessage(liveError);
  const countingInput = !previewError && !currentRequest && Boolean(snapshot?.connection);
  const inspectionError = previewError || (countingInput ? t('app.counting_current_input') : '');
  const savedConnection = library?.connections.find(item => item.id === roleplayConnectionId(snapshot?.settings.connectionId));
  const sidebarBudget = currentRequest?.budget ?? (snapshot && savedConnection ? {
    memoryMode: activeMemoryMode(snapshot.settings.memoryMode, summariesEnabled, Boolean(snapshot.settings.contextPresetId)),
    cacheInputLimit: snapshot.settings.cacheInputLimit,
    targetInputTokens: snapshot.settings.targetInputTokens, contextWindow: savedConnection.contextWindow, reservedOutputTokens: savedConnection.maxOutputTokens,
  } : null);
  const sidebarLimit = sidebarBudget ? requestInputLimit(sidebarBudget) : null;
  const inspectedBudget = inspectionCurrent ? currentRequest?.budget : undefined;
  const physicalOverflow = Boolean(inspectedBudget && inspectedBudget.inputTokens + inspectedBudget.reservedOutputTokens > inspectedBudget.contextWindow);
  const targetOverflow = Boolean(inspectedBudget && (inspectedBudget.memoryMode ?? 'target') === 'target'
    && inspectedBudget.inputTokens > inspectedBudget.targetInputTokens);
  const cacheOverflow = inspectedBudget?.memoryMode === 'cache' && sidebarLimit?.kind === 'target' && inspectedBudget.inputTokens > sidebarLimit.limit;
  const pinsIncluded = Boolean(currentRequest?.allocations.pinned);
  const pinBudgetWarning = physicalOverflow ? 'pins.physical_budget'
    : targetOverflow && !summariesEnabled ? 'pins.required_budget' : null;
  const inspectionBudgetWarning = cacheOverflow && !physicalOverflow ? 'memory.cache_over_limit'
    : pinsIncluded ? pinBudgetWarning
    : targetOverflow ? 'errors.the_estimated_input_exceeds_your_target_prepare_context'
    : physicalOverflow ? (inspectedBudget?.reservedOutputTokens === 0 ? 'chatgpt.overflow'
      : 'errors.the_estimated_input_plus_reserved_output_exceeds_the') : null;
  const generationById = new Map(snapshot?.page.generations.map(generation => [generation.id, generation]));
  const selectedGenerations = new Map(snapshot?.page.turns.flatMap(turn => {
    const variant = turn.variants?.find(item => item.id === turn.assistant.variantId);
    const generation = variant?.generationId ? generationById.get(variant.generationId) : undefined;
    return generation ? [[turn.id, generation] as const] : [];
  }));

  async function command<T>(action: () => Promise<T>, observed?: (result: T) => boolean): Promise<boolean> {
    setBusy(true); setFailure(null);
    try {
      const result = await action();
      await refreshQueue.requestBatch(workspaceRefresh, observed && (() => observed(result)));
      return true;
    }
    catch (error) {
      setFailure({ kind: 'action', message: errorText(error, msg("app.the_request_failed")) });
      await refreshQueue.requestBatch(workspaceRefresh); return false;
    } finally { setBusy(false); }
  }
  function branchCommand(id: string, action: () => Promise<{ revision: number }>) {
    return command(action, ({ revision }) => {
      const story = snapshotRef.current;
      const branch = libraryCache.current?.chats.find(branch => branch.id === id);
      return !datasetChanged() && story?.id === id && story.revision >= revision && Boolean(branch && branch.revision >= revision);
    });
  }
  async function editSuggestion(text: string) {
    const { savedRevision: base, localEditId } = drafts;
    if (!snapshot || !suggestion || base === null || !localEditId || busy) return;
    const id = snapshot.id;
    const field = composerForm.current?.elements.namedItem('turn-input');
    const replacement = field instanceof HTMLTextAreaElement
      ? { field, localEditId, recordReplacement: beginTextReplacement(field) } : null;
    setApplyingSuggestion({ chatId: id, attempt: suggestion, draft, localEditId });
    setBusy(true);
    setFailure(null);
    try {
      const revision = await drafts.replace(id, text, base, suggestion.id);
      if (datasetChanged()) return;
      if (selectedChat.current === id && replacement) suggestionFocus.current = { ...replacement, revision };
      setAppliedSuggestionId(suggestion.id);
    } catch (error) {
      if (selectedChat.current === id) setFailure({ kind: 'action', message: errorText(error) });
    } finally {
      setApplyingSuggestion(null);
      setBusy(false);
      void refresh(workspaceRefresh);
    }
  }
  const composerReady = Boolean(snapshot?.connection && !connectionWarning && !busy && !active && !learning
    && !authorNote.pending && !dataChanged && drafts.ready && !drafts.recovery && !edit);
  const canStartAction = composerReady && !preparing;
  const canSendTurn = composerReady && !pending && !memoryStale
    && (!preparing || (!continuationTarget && canJoinPreparation(preparing)));
  const chosenSuggestion = hasSuggestionPanel && sendableSuggestion?.chatId === snapshot?.id
    && sendableSuggestion?.attemptId === suggestion?.id ? sendableSuggestion : null;
  const unconfirmed = drafts.unconfirmedSubmission;
  const canSendSuggestion = canSendTurn && Boolean(chosenSuggestion && (!unconfirmed
    || (unconfirmed.dismissSuggestionId === chosenSuggestion.attemptId
      && unconfirmed.text === trimBoundaryNewlines(chosenSuggestion.text))));
  const canSubmit = hasSuggestionPanel ? canSendSuggestion
    : canSendTurn && (Boolean(unconfirmed) || hasDraft || Boolean(continuationTarget && !continuationBlocked));
  const canGenerateOpening = canStartAction && !memoryStale && snapshot?.totalTurns === 0;
  const canImpersonate = canStartAction && !impersonateMemoryStale && !pending && !drafts.unconfirmedRequestId;
  const canWriteManual = Boolean(snapshot && !snapshot.memory.awaitingReview && !connectionWarning && !busy && !working
    && !authorNote.pending && !dataChanged && !edit && !drafts.unconfirmedRequestId);
  const automaticGuidanceEnabled = snapshot?.settings.authorNote?.automaticGuidanceEnabled === true;
  const guidanceSavePending = authorNote.pending && (automaticGuidanceEnabled || authorNote.draft?.automaticGuidanceEnabled);
  const canSaveEdit = Boolean(composerEdit && snapshot?.id === chatId && !busy && !working && !dataChanged && !guidanceSavePending);
  const enterKeyBehavior = chatBehaviorError ? 'button-only' : chatBehavior?.settings.enterKeyBehavior ?? 'button-only';
  const mobileKeyboard = isPhoneOrTablet(navigator);
  const macKeyboard = isMacKeyboard(navigator);
  const isSendKey = (event: globalThis.KeyboardEvent) => isComposerSendKey(event, enterKeyBehavior, mobileKeyboard, macKeyboard);
  const storySendShortcut = enterKeyBehavior === 'ctrl-enter' && !composerEdit && !continuationTarget;
  const sendTitle = connectionWarning ? t('composer_draft.offline') : authorNote.pending ? t('author_note.pending') : busy ? t('app.saving_changes')
    : continuationTarget
      ? formatMessage(continuationBlocked) || (enterKeyBehavior === 'ctrl-enter' ? t(macKeyboard ? 'continue.shortcut_mac' : 'continue.shortcut_ctrl')
        : enterKeyBehavior === 'enter' && !mobileKeyboard ? t('continue.shortcut_enter') : t('continue.action'))
      : enterKeyBehavior === 'ctrl-enter' ? t(macKeyboard ? 'chat_behavior.send_ctrl_mac' : 'chat_behavior.send_ctrl')
        : enterKeyBehavior === 'enter' && !mobileKeyboard ? t('chat_behavior.send_enter') : t('app.send');
  const saveEditTitle = guidanceSavePending ? t('author_note.pending') : enterKeyBehavior === 'ctrl-enter' ? t(macKeyboard ? 'chat_behavior.save_edit_ctrl_mac' : 'chat_behavior.save_edit_ctrl')
    : enterKeyBehavior === 'enter' && !mobileKeyboard ? t('chat_behavior.save_edit_enter') : t('app.save_edit');

  function requestImpersonation() {
    if (!snapshot || !canImpersonate || sendInFlight.current || authorNote.editor.getSnapshot().pending) return;
    void command(() => impersonate(snapshot.id, snapshot.revision, draft, suggestion));
  }

  const handleImpersonateShortcut = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (!canImpersonate || !workspaceShortcut(event, 'KeyI')) return;
    const target = event.target;
    if (target instanceof HTMLElement && target !== composerForm.current?.elements.namedItem('turn-input')
      && (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"], [role="combobox"]'))) return;
    event.preventDefault();
    if (!event.repeat && !compactChatDetailsOpen()) requestImpersonation();
  });
  const storyShortcutActive = view === 'story' && session?.authenticated === true && Boolean(snapshot && library);
  const handleStorySendShortcut = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || !storyShortcutActive || !storySendShortcut || !isSendKey(event)) return;
    if (!shortcutFocusScope(event.target) || shortcutPopupOpen() || compactChatDetailsOpen()) return;
    event.preventDefault();
    if (!event.repeat && canSubmit) void send();
  });
  const cancelGenerationAvailable = Boolean(active && snapshot?.id === chatId && !busy && !dataChanged);
  function cancelGeneration() {
    if (active && cancelGenerationAvailable) void command(() => api(`/generations/${active.id}/cancel`, 'POST', {}));
  }
  useStoryCommands(storyShortcutActive, { cancel: cancelGenerationAvailable ? cancelGeneration : undefined }, 'turn');
  const chatActions = {
    close: busy ? undefined : () => closeChat(),
    settings: () => openStoryTool('settings'),
    memory: () => openStoryTool('memory'),
    search: snapshot && snapshot.id === chatId && !busy && !dataChanged ? () => setSearchChat(snapshot.id) : undefined,
    branches: () => setBranchDialog({}),
    pins: openPins,
    guidance: () => { setViewGuideVersion(null); setAuthorNoteOpen(true); },
    inspector: () => openStoryTool('request'),
  };
  useStoryCommands(storyShortcutActive, chatActions, 'details');
  useEffect(() => {
    if (!storyShortcutActive) return;
    const focusOnTab = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey
        || event.isComposing || event.keyCode === 229) return;
      if (compactChatDetailsOpen() || shortcutPopupOpen()) return;
      const field = composerForm.current?.elements.namedItem('turn-input');
      if (!(field instanceof HTMLTextAreaElement)) return;
      event.preventDefault();
      field.focus({ preventScroll: true });
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      handleStorySendShortcut(event);
      handleImpersonateShortcut(event);
    };
    // Check for open popups before their own Tab handler can dismiss them.
    window.addEventListener('keydown', focusOnTab, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', focusOnTab, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [storyShortcutActive]);

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Escape') {
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || shortcutPopupOpen() || compactChatDetailsOpen()) return;
      event.preventDefault();
      event.currentTarget.blur();
      return;
    }
    // The Story handler owns modified Enter for sending. Continue and Save edit are composer actions.
    if (storySendShortcut) return;
    if (!isSendKey(event.nativeEvent)) return;
    event.preventDefault();
    if (!event.repeat && (composerEdit ? canSaveEdit : canSubmit)) event.currentTarget.form?.requestSubmit();
  }

  async function send() {
    if (!snapshot || !canSubmit || authorNote.editor.getSnapshot().pending || sendInFlight.current) return;
    const id = snapshot.id;
    const sent = continuationTarget ? null : drafts.stage(id, snapshot.revision, chosenSuggestion ?? undefined);
    if (sent) {
      pendingDraftSend.current = id;
      setStoryBeforeCommand(snapshot);
    }
    sendInFlight.current = true;
    setAwaitingSend({ chatId: id, showNotice: false });
    const noticeTimer = window.setTimeout(() => setAwaitingSend({ chatId: id, showNotice: true }), 1_000);
    setBusy(true); setFailure(null);
    let accepted = false;
    const deadline = AbortSignal.timeout(8_000);
    try {
      if (continuationTarget) await continueResponse(id, continuationTarget.id, snapshot.revision, deadline);
      else if (sent) {
        const result = await api<{ draft?: unknown; story: StorySnapshot }>(`/chats/${id}/turns`, 'POST',
          { ...sent.submission, includeStory: true }, deadline);
        if (datasetChanged()) return;
        showConfirmedStory(result.story, true);
        drafts.acknowledge(id, sent, composerDraftSchema.optional().parse(result.draft));
      }
      accepted = true;
      if (selectedChat.current === id) {
        setPeek(false);
        if (sent) scrollAfterSend.current = id;
        else scrollToLatest();
        forceLatest.current = true;
      }
    } catch (error) {
      // A server rejection is definite; a lost response is ambiguous, so retain its request identity.
      if (sent && error instanceof ApiError && error.status < 500) drafts.reject(id, sent);
      if (!(error instanceof ApiError)) void refreshSession();
      if (selectedChat.current === id) {
        setFailure({ kind: 'action', message: deadline.aborted ? msg('composer_draft.unconfirmed') : errorText(error) });
      }
    } finally {
      window.clearTimeout(noticeTimer);
      setAwaitingSend(null);
      if (sent) {
        pendingDraftSend.current = null;
        setStoryBeforeCommand(null);
      }
      // An uncertain send may be retried with its saved identity even when a read is stalled.
      if (accepted && !sent) await refreshQueue.requestBatch(workspaceRefresh);
      else void latestRefresh.current(workspaceRefresh);
      sendInFlight.current = false;
      setBusy(false);
    }
  }

  async function generateOpening() {
    if (!snapshot || !canGenerateOpening || authorNote.editor.getSnapshot().pending || sendInFlight.current) return;
    const id = snapshot.id;
    sendInFlight.current = true;
    try {
      const accepted = await command(() => api(`/chats/${id}/opening`, 'POST', { revision: snapshot.revision, requestId: newId() }));
      if (accepted && selectedChat.current === id) setPeek(false);
    } finally {
      sendInFlight.current = false;
    }
  }

  function beginTurnEdit(story: StorySnapshot, turn: TranscriptTurn, part: 'user' | 'assistant', match?: TurnHit) {
    const text = turn[part].text;
    const field = composerForm.current?.querySelector('textarea');
    if (field && !editRef.current) {
      const opener = document.activeElement;
      draftPosition.current = {
        chatId: story.id, position: readComposerPosition(field),
        keyboardOpener: popupInput() === 'keyboard' && opener instanceof HTMLElement && opener !== field ? opener : null,
      };
    }
    editMatch.current = match ?? null;
    setLocatedTurn(null);
    setEdit({ turnId: turn.id, part, original: text, text, revision: story.revision, partRevision: turn[part].revision, skipGuidance: false });
    // Mobile WebKit opens the native keyboard when focus is part of the tap.
    field?.focus({ preventScroll: true });
  }

  async function saveEdit() {
    if (!snapshot || !edit || !canSaveEdit || editSaveInFlight.current) return;
    const { skipGuidance } = edit;
    editSaveInFlight.current = true;
    setStoryBeforeCommand(snapshot);
    setBusy(true);
    setFailure(null);
    try {
      // Separate save choices while retaining the existing identities for ordinary saves.
      const action = skipGuidance ? `edit-no-guidance-${edit.part}-${edit.turnId}`
        : (edit.part === 'assistant' ? 'learn-' : 'edit-input-') + edit.turnId;
      const storyWindow = { anchor: snapshot.page.turns[0]?.id, limit: Math.max(transcriptInitialSize, snapshot.page.turns.length),
        knownDraftRevision: drafts.knownRevision(snapshot.id) };
      const story = await stagedCommand(action, snapshot.id, turnEditCommandSchema,
        () => ({ requestId: newId(), revision: edit.revision, partRevision: edit.partRevision, text: edit.text, ...(skipGuidance && { skipGuidance: true as const }) }),
        body => api<StorySnapshot>(`/chats/${snapshot.id}/turns/${edit.turnId}/${edit.part}`, 'PATCH',
          { ...body, storyWindow }, AbortSignal.timeout(15_000)),
        body => body.revision === edit.revision && body.partRevision === edit.partRevision && body.text === edit.text && Boolean(body.skipGuidance) === skipGuidance);
      showConfirmedStory(story, false);
      if (!datasetChanged()) setEdit(current => current === edit ? null : current);
    } catch (error) {
      if (selectedChat.current === snapshot.id) setFailure({ kind: 'action', message: errorText(error, msg('app.the_request_failed')) });
    } finally {
      setStoryBeforeCommand(null);
      editSaveInFlight.current = false;
      setBusy(false);
      void refresh(workspaceRefresh);
    }
  }

  const connectionDialog = connectionWarning === 'visible' && <WarningDialog message={serverUnavailable}
    close={() => setConnectionWarning(current => current === 'visible' ? 'dismissed' : current)} />;
  const noteSaveNotice = useAuthorNoteSaveNotice(!authorNoteOpen && authorNote.saving, authorNote.error);
  async function dismissGuidanceUpdate(branch: string, operation: string) {
    if (selectedChat.current !== branch || datasetChanged()) return;
    try {
      await api(`/chats/${branch}/guidance/${operation}/dismiss`, 'POST', {}, AbortSignal.timeout(8_000));
      if (selectedChat.current === branch && !datasetChanged()) {
        setFailure(current => current?.kind === 'action' && current.guidanceDismissal === operation ? null : current);
        await refresh({ story: true });
      }
    } catch (error) {
      if (selectedChat.current === branch && snapshotRef.current?.guidance?.id === operation && !datasetChanged()) {
        setFailure({ kind: 'action', guidanceDismissal: operation, message: errorText(error) });
      }
    }
  }
  const notices: ComposerNotice[] = [];
  if (guidance && snapshot && !learning && guidance.status !== 'cancelled' && guidance.status !== 'unchanged') notices.push({
    id: 'guidance', kind: 'outcome', occurrence: guidance.id, role: 'status',
    dismissShared: guidance.status === 'updated' ? () => void dismissGuidanceUpdate(snapshot.id, guidance.id) : undefined,
    message: t(`guidance.${guidance.status}`),
    title: guidance.status !== 'updated' ? t('notice.edit_saved') : undefined,
    tone: guidance.status === 'failed' || guidance.status === 'stale' || guidance.status === 'interrupted' ? 'warning' : 'neutral',
    action: automaticGuidanceEnabled && authorNote.draft?.automaticGuidanceEnabled !== false && guidance.resultVersion !== null && <button type="button" className="text-link" onClick={() => {
      setViewGuideVersion(guidance.resultVersion); setAuthorNoteOpen(true);
    }}>{t('guidance.view')}<Icon name="ArrowShortForward" /></button>,
  });
  if (recoveredEdit) notices.push({
    tone: 'neutral', title: t('app.unsaved_turn_edit'), id: 'turn-edit', occurrence: `${recoveredEdit.turnId}:${recoveredEdit.part}`, role: 'alert', kind: 'warning', message: t('app.the_edited_turn_was_removed_or_replaced'),
    detail: messageId => <>
      <ChatTextarea textScale={appearance.settings.chatTextScale}
        aria-label={t('app.unsaved_turn_edit')} aria-describedby={messageId}
        value={recoveredEdit.text} onValueChange={text => setEdit({ ...recoveredEdit, text })} />
      <button type="button" className="secondary" aria-keyshortcuts={busy ? undefined : actionShortcut('Escape')}
        onClick={cancelEdit}>{t('app.close_edit')}</button>
    </>,
  });
  if (!working && preparation?.generationId === null && preparation.error && ['failed', 'interrupted'].includes(preparation.status)) notices.push({
    id: 'preparation', occurrence: preparation.id, role: 'status', kind: 'outcome',
    title: t('app.memory_preparation_stopped'),
    message: formatMessage(preparation.errorMessage ?? preparation.error),
    action: <button type="button" className="text-link" onClick={() => openStoryTool('memory')}>{t('app.inspect_memory')}<Icon name="ArrowShortForward" /></button>,
  });
  if (!active && latest?.kind === 'regeneration' && (latest.status === 'failed' || latest.status === 'interrupted')) notices.push({
    title: t('notice.regeneration'), id: 'regeneration', occurrence: latest.id, role: 'status', kind: 'outcome',
    message: formatMessage(latestError ?? msg('app.regeneration_did_not_finish_try_again')),
  });
  if (drafts.recovery) notices.push({
    tone: 'neutral', title: t('notice.draft_recovery'), id: 'draft-review', occurrence: drafts.recovery.occurrence, role: 'alert', kind: 'warning',
    message: t(drafts.recovery.reason === 'send' ? 'composer_draft.edited_after_send' : 'app.this_browser_draft_predates_a_backup_import'),
    action: <button type="button" onClick={drafts.review}>{t('app.use_recovered_draft')}</button>,
  });
  if (drafts.storage === 'failed') notices.push({ title: t('notice.draft_storage'), id: 'draft-storage', role: 'alert', kind: 'warning', message: t('app.draft_could_not_be_saved_in_this') });
  if (awaitingSend && awaitingSend.chatId === snapshot?.id) {
    if (awaitingSend.showNotice) notices.push({ id: 'awaiting-send', role: 'status', kind: 'progress', message: t('composer_draft.waiting') });
  } else if (drafts.unconfirmedRequestId && !drafts.recovery) {
    notices.push({ id: 'unconfirmed-send', occurrence: drafts.unconfirmedRequestId, role: 'status', kind: 'warning', message: t('composer_draft.retry_unconfirmed') });
  }
  if (regeneration?.warning) notices.push({
    id: 'regeneration-draft', role: 'alert', kind: 'warning', title: t('turn_controls.regenerate'), message: t('regenerate.sync_failed'),
  });
  if (drafts.syncError && !connectionWarning) notices.push({
    id: 'draft-sync', role: 'alert', kind: 'warning', title: t('composer_draft.sync_failed'), message: t('notice.draft_sync_detail'),
    action: <button type="button" onClick={drafts.retry}>{t('composer_draft.retry_sync')}</button>,
  });
  if (!authorNoteOpen && noteSaveNotice) notices.push({
    ...noteSaveNotice, role: noteSaveNotice.tone === 'error' ? 'alert' : 'status',
    ...(noteSaveNotice.tone === 'error'
      ? { kind: 'warning', id: 'author-note-save' } as const
      : { kind: 'progress', id: 'author-note-delay' } as const),
    action: noteSaveNotice.tone === 'error' && <button type="button" className="secondary" disabled={authorNote.saving || working || busy || dataChanged}
      onClick={() => void authorNote.editor.retry()}>{t('settings.retry')}</button>,
  });
  if (!authorNoteOpen && authorNote.storageError && authorNote.pending) notices.push({
    title: t('notice.guidance_storage'), id: 'author-note-storage', tone: 'error', role: 'alert', kind: 'warning', message: t('author_note.storage_failed'),
  });
  if (!composerEdit && continuationBlocked) notices.push({
    id: 'continuation', occurrence: `${continuationTarget.id}:${continuationBlocked.key}`, role: 'status', kind: 'warning', message: formatMessage(continuationBlocked),
  });
  // Clear collapsed conditions only on confirmed recovery. A draft read may
  // still be loading, or a pending note may be replaying its saved edits.
  const noticeBranch = session?.authenticated && snapshot?.id === chatId ? chatId : null;
  const composerNotices = useComposerNotices(noticeBranch, notices, connected, {
    'turn-edit': !edit,
    'unconfirmed-send': !drafts.unconfirmedRequestId,
    'draft-review': drafts.savedRevision !== null && !drafts.recovery,
    continuation: !snapshot?.latestTurn?.continuationBlocked,
    'draft-storage': drafts.storage === 'saved',
    'regeneration-draft': !regeneration?.unsaved,
    'draft-sync': drafts.savedRevision !== null && !drafts.syncError,
    'author-note-save': !authorNote.pending,
    'author-note-storage': !authorNote.pending,
  });
  const hasHiddenNotices = composerNotices.hidden.length > 0;
  const showComposerNotices = t('app.show_composer_notices');
  useEscapeAction(view === 'story' && edit && !busy && !composerNotices.hidden.includes('turn-edit') ? cancelEdit : undefined, true);
  const datasetChangeNotice = dataChanged && <ConditionWarning deferred={dataCommandRecovery} message={msg('app.application_data_was_imported_or_wiped_in')}
    recovery={{ label: t('app.reload_current_data'), run: () => window.location.reload() }} />;
  const failureDialog = !dataChanged && !connectionWarning && error && (failure?.kind === 'loading'
    ? <ConditionWarning message={error} recovery={{ label: t('app.retry_loading'), run: () => { setFailure(null); void refresh(); } }} />
    : <WarningDialog message={error} close={() => setFailure(null)} />);
  if (session && !session.authenticated) return <Login session={session} onLogin={async () => { setFailure(null); await refreshSession(true); }} />;
  function selectChat(id: string | null, destination: 'story' | 'settings') {
    loadId.current++;
    pageRequest.current?.controller.abort();
    trackPageRequest(null);
    setPageError('');
    selectedChat.current = id;
    const deferred = takeDeferredRefresh();
    if (deferred) void refresh(deferred.scope, deferred.resume);
    rememberChat(id);
    setChatId(id);
    setLoadingStoryPicture(null);
    setNewChatRequested(false);
    setTab(destination);
    setStoryBeforeCommand(null);
    setEdit(null);
    setPeek(false);
    setBranchDialog(null);
    setPinnedChat(null);
    setSearchChat(null);
    setSummaryTarget(null);
    setLocatedTurn(null);
    setJumpTarget(null);
    setInspectorRequestId('');
    if (snapshotRef.current?.id !== id) {
      snapshotRef.current = null;
      setSnapshot(null);
    }
  }
  function openChat(id: string, destination: 'story' | 'settings' = 'story') {
    if (id === selectedChat.current) {
      setNewChatRequested(false);
      setBranchDialog(null);
      setTab(destination);
      return;
    }
    selectChat(id, destination);
  }
  function openNewChat() {
    setNewChatRequested(true);
    setTab('story');
  }
  function closeChat(returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined) {
    if (busy) return;
    if (!edit) { selectChat(null, 'story'); return; }
    confirmCloseChat({
      title: msg('story_home.close_chat'),
      message: msg('story_home.discard_turn_edit'),
      actionLabel: msg('story_home.close_chat'),
      returnFocus,
      onConfirm: () => selectChat(null, 'story'),
    });
  }
  function openLibrary(destination: LibraryDestination) {
    setLibraryTarget(destination);
    setTab('library');
  }
  function chooseHomeSelection(key: keyof NewChatSelections, id: string | null) {
    setHomeSelections(current => ({ ...current, [key]: id }));
  }
  const currentWorkspace = tab === 'library' || tab === 'data' ? tab : 'story';
  const workspaceLabels = {
    story: t(workspaceView === 'new-chat' ? 'libraries.new_chat' : 'app.story'),
    library: t('app.libraries'), data: t('app.settings'),
  };
  function navigateWorkspace(destination: WorkspaceDestination, returnFocus?: HTMLButtonElement) {
    if (destination === 'library' && tab === 'library') return;
    leaveEditor(() => {
      if (destination === 'library') setLibraryTarget(null);
      if (destination === 'story' && (tab === 'settings' || tab === 'memory' || tab === 'request')) returnToChat();
      else setTab(destination);
    }, { returnFocus });
  }
  const loading = !failure && !connectionWarning && !dataChanged;
  const storyLoading = loading && view === 'story' && (!library || !snapshot);
  const sidebarLayout = storyLoading ? readStorySidebarLayout(chatId) : undefined;
  const hasPicture = loadingStoryPicture?.requestedChat === chatId ? loadingStoryPicture.hasPicture
    : storyLoading && library ? storyHasPicture(library, chatId) : undefined;
  const showCharacterPicture = hasPicture === undefined ? sidebarLayout?.hasPicture ?? false
    : appearance.settings.displayCharacterPicture && hasPicture;
  const storySkeleton = storyLoading && <StorySkeleton sidebarVisible={storySidebarVisible} ios={isIOS}
    titleLines={sidebarLayout?.titleLines} connectionLines={sidebarLayout?.connectionLines} showCharacterPicture={showCharacterPicture}
    showSpeakerNames={appearance.settings.showSpeakerNames}
    contextHasSubtitle={sidebarLayout?.contextHasSubtitle} loadingLabel={t('app.loading_your_story')} />;
  const appStyle = {
    '--chat-column-width': `${appearance.settings.chatColumnWidth}px`,
    ...(keyboardViewport && {
      position: 'absolute', insetInline: 0, top: keyboardViewport.pageTop, height: keyboardViewport.height,
      '--composer-viewport-height': `${keyboardViewport.height}px`,
    }),
  } as CSSProperties;
  const sidebarToggleLabel = storySidebarVisible ? t('chat_workspace.hide_sidebar') : t('chat_workspace.show_sidebar');
  const header = <header className="topbar">
    <div className="brand"><BrandMark /><span className="brand-name">{t('app.ore')}</span></div>
    {library ? <WorkspaceNavigation current={currentWorkspace} labels={workspaceLabels} navigate={navigateWorkspace}
      presetUpdates={Object.values(library.builtinPresets ?? {}).some(preset => preset.updateAvailable)}
      busyLeavingEditor={busy && (tab === 'library' || tab === 'settings')} />
      : <WorkspaceNavigationSkeleton />}
    {view === 'story' && library && snapshot ? <div className="story-sidebar-control">
      <button type="button" className="quiet" title={sidebarToggleLabel} aria-label={sidebarToggleLabel}
        aria-controls="story-sidebar" aria-expanded={storySidebarVisible} onClick={() => setStorySidebarVisible(!storySidebarVisible)}>
        <Icon name={storySidebarVisible ? 'SidebarHide' : 'SidebarShow'} />
      </button>
    </div> : storyLoading && <div className="story-sidebar-control" aria-hidden="true"><span className="story-skeleton-line" /></div>}
    <div className="chat-details-slot" ref={setChatDetailsTarget}>
      {storyLoading && <span className="story-skeleton-line story-skeleton-chat-title" aria-hidden="true" />}
    </div>
    <FadingLabel className="workspace-title" label={workspaceLabels[currentWorkspace]} />
    {connectionWarning === 'dismissed' && <div className="server-outage" role="status">
      <Icon name="ErrorOutline" />{t('app.server_unreachable')}
    </div>}
    <LauncherUpdateNotice update={online ? launcherUpdate : null} />
  </header>;
  if (!session || !library) return <div className="app" style={appStyle}>
    {header}
    <WarningRecovery>{datasetChangeNotice}{failureDialog}{connectionDialog}</WarningRecovery>
    {storySkeleton || <main className="document-panel">
      {loading && <p role="status" className="sr-only">{t('app.opening_ore')}</p>}
    </main>}
  </div>;
  const selectedCharacter = library.characters.find(character => character.id === snapshot?.settings.characterId);
  const selectedCharacterPicture = library.characterPictures.find(picture => picture.characterId === snapshot?.settings.characterId);
  const selectedPersona = library.personas.find(persona => persona.id === snapshot?.settings.personaId);
  const personaSpeechColor = selectedPersona?.speechColor ?? appearance.settings.personaSpeechColor ?? 'var(--speech-persona)';
  const characterSpeechColor = selectedCharacter?.speechColor ?? appearance.settings.characterSpeechColor ?? 'var(--speech-character)';
  const characterSpeaker = appearance.settings.showSpeakerNames
    ? selectedCharacter?.name ?? snapshot?.sources.character?.name ?? t("app.character") : null;
  const personaSpeaker = appearance.settings.showSpeakerNames
    ? selectedPersona?.name ?? snapshot?.sources.persona?.name ?? t("app.you") : null;

  function openPins() {
    if (!snapshot) return;
    setTab('story');
    setPinnedChat(snapshot.id);
  }
  async function openSearchResult(hit: BranchSearchHit, action: 'jump' | 'edit', revision: number) {
    if (!snapshot || snapshot.id !== selectedChat.current || datasetChanged() || (action === 'edit' && editRef.current) || revision !== snapshot.revision) {
      throw new LocalizedError(msg('search.open_failed'));
    }
    if (hit.kind === 'turn') {
      await moveTranscript({ chatId: snapshot.id, turnId: hit.id, revision, search: { hit, edit: action === 'edit' } });
    } else {
      setSummaryTarget({ hit, branchRevision: revision, edit: action === 'edit' });
      setSearchChat(null);
      openStoryTool('memory');
    }
  }
  function closeSearch() {
    if (pageRequest.current?.search) pageRequest.current.controller.abort();
    setSearchChat(null);
  }
  const activeBranch = library.chats.find(branch => branch.id === snapshot?.id);
  const chatBranches = activeBranch ? library.chats.filter(branch => chatGroupId(branch) === chatGroupId(activeBranch)) : [];
  const displayPortrait = appearance.settings.displayCharacterPicture;
  const contextCoverage = !summariesEnabled ? t('app.summaries_are_disabled')
    : snapshot?.memory.selectedCount ? t('counts.summaries', { count: snapshot.memory.selectedCount }) : t('app.full_history');
  const coverageBesideTitle = sidebarBudget?.memoryMode === 'maximum' || sidebarBudget?.memoryMode === 'cache'
    || (summariesEnabled && Boolean(snapshot?.memory.selectedCount));
  const activeTurns = currentRequest?.history?.verbatimTurns ?? (snapshot ? snapshot.totalTurns - snapshot.memory.archivedCount : 0);
  // Wait for an estimate of the committed branch revision after preparation ends.
  const nextRequestEstimate = preparing || (preparation && !preview.estimateAtRevision) ? null : currentRequest;
  const sidebar = snapshot && <>
    <p className="eyebrow">{t('app.current_chat')}</p>
    {displayPortrait && <ChatCharacterPortrait key={`${snapshot.id}:${selectedCharacterPicture?.key ?? ''}`} picture={selectedCharacterPicture} />}
    <StorySidebarIdentity title={snapshot.settings.title}
      connection={snapshot.connection ? `${snapshot.connection.name} — ${snapshot.connection.model}` : t('app.set_up_a_connection_to_begin')}
      hasPicture={displayPortrait && Boolean(selectedCharacterPicture)} contextHasSubtitle={!coverageBesideTitle}
      rememberForChat={view === 'story' && !dataChanged ? snapshot.id : undefined} />
    <dl className="sidebar-stats">
      <div className="sidebar-stat-row">
        <dt>{t('memory_timeline.turns')}</dt>
        <dd title={t('app.saved_turns_kept_verbatim_in_the_current')}>{t('chat_workspace.turn_summary', {
          count: activeTurns, active: activeTurns.toLocaleString(locale()), total: snapshot.totalTurns.toLocaleString(locale()),
        })}</dd>
      </div>
      <div className="sidebar-request">
        <dt>{t('app.current_request')}</dt>
        <dd className={nextRequestEstimate && sidebarLimit && nextRequestEstimate.budget.inputTokens > sidebarLimit.limit ? 'over-limit' : undefined}>
          {nextRequestEstimate ? <><strong>≈ {nextRequestEstimate.budget.inputTokens.toLocaleString(locale())}</strong>{' '}
            {t('prompt_peek.token_unit', { count: nextRequestEstimate.budget.inputTokens })}</> : <strong>—</strong>}
          {nextRequestEstimate && sidebarLimit && <InputMeter input={nextRequestEstimate.budget.inputTokens} memoryMode={nextRequestEstimate.budget.memoryMode} {...sidebarLimit} />}
        </dd>
      </div>
      <div className="sidebar-stat-row sidebar-limit">
        <dt>{t(sidebarLimit?.kind !== 'target' ? 'chat_workspace.input_capacity' : sidebarBudget?.memoryMode === 'cache' ? 'memory.input_limit' : 'chat_workspace.input_target')}</dt>
        <dd>{sidebarLimit?.limit.toLocaleString(locale()) ?? '—'}</dd>
      </div>
    </dl>
    <details className="context-dropdown" open={contextExpanded} onToggle={event => setContextExpanded(event.currentTarget.open)}>
      <DisclosureSummary>
        <span className="context-title">{t('app.context')}
          {coverageBesideTitle && <small>{contextCoverage}</small>}
        </span>
        {!coverageBesideTitle && <small className="context-subtitle">{contextCoverage}</small>}
      </DisclosureSummary>
      <div className="context-dropdown-body">
        {currentRequest && sidebarLimit ? <>
          <h3>{t('chat_workspace.input_breakdown')}</h3>
          <BudgetBreakdown request={currentRequest} compact />
          <button type="button" className="secondary" disabled={!inspectionCurrent} onClick={() => setPeek(true)}>{t('app.prompt_peek')}</button>
        </> : <p className={countingInput ? 'small muted context-dropdown-loading' : 'small muted'}>{inspectionError || t('app.select_a_connection_to_inspect_input')}</p>}
      </div>
    </details>
  </>;
  function signOut() {
    void command(async () => {
      await api('/logout', 'POST', {});
      libraryLeave.drafts.clear();
      setLibraryTarget(null);
      setNewChatRequested(false);
      setTab(current => current === 'library' || current === 'settings' ? 'story' : current);
      setSnapshot(null);
      await refreshSession(true);
    });
  }

  return <WorkspaceReadsContext.Provider value={workspaceReads}><BranchReadsContext.Provider value={branchReads}><ChatDetailsTarget.Provider value={chatDetailsTarget}><div className="app" style={appStyle} data-story-sidebar-hidden={!storySidebarVisible || undefined}>
    {header}
    <WarningRecovery>
    <WarningActions>
      <WarningMessages label={t('warning.application')} messages={[
        ...(appearanceError ? [msg("app.using_the_last_loaded_chat_appearance_or", { appearanceError })] : []),
        ...(chatBehaviorError ? [msg('chat_behavior.shortcuts_unavailable', { error: chatBehaviorError })] : []),
      ]} actions={() => <button type="button" className="secondary" onClick={() => void refresh()}>{t('app.retry_loading')}</button>} />
    </WarningActions>
    {datasetChangeNotice}
    {failureDialog}
    {tab === 'data' && <ApplicationSettings desktop={session.desktop} serverConnection={serverConnection} serverUnavailable={Boolean(connectionWarning)} signOut={signOut} signingOutDisabled={busy}
      presetRevision={library.revision} presetCatalog={library.builtinPresetCatalog} runCommand={command}
      onDataCommandRecoveryChange={setDataCommandRecovery}
      chatBehavior={behaviorEditor} chatDefaults={chatDefaultsEditor} appearance={appearanceEditor} lan={lanEditor} operator={operatorEditor} openLibraries={() => { setLibraryTarget(null); setTab('library'); }} />}
    {snapshot && ['settings', 'memory', 'request'].includes(tab) && toolError && <ConditionWarning key={snapshot.id} message={toolError}
      recovery={{ label: t('app.retry_loading'), run: memoryRead.retry }} />}
    {chatToolsLoading && <main className="document-panel"><p role="status">{t("app.loading_chat_tools")}</p></main>}
    {storySkeleton}
    {view === 'new-chat' && <NewChatPage library={library} defaults={chatDefaults} busy={busy || dataChanged} pendingTurnEdit={Boolean(edit)}
      run={command} openLibrary={openLibrary} openChat={(id, destination) => {
        setHomeSelections(emptyNewChatSelections);
        openChat(id, destination);
      }} selections={homeSelections} chooseSelection={chooseHomeSelection} />}
    {view === 'story' && snapshot && <ChatWorkspace chatTitle={snapshot.settings.title} sidebar={sidebar} storySidebarVisible={storySidebarVisible} dismissDetails={jumpTarget?.chatId === snapshot.id} actions={<>
        <button {...storyShortcutProps('close')} className="quiet chat-navigation-action" disabled={busy} onClick={event => closeChat(event.currentTarget)}><Icon name="Close" />{t('story_home.close_chat')}</button>
        <button {...storyShortcutProps('settings')} className="quiet chat-navigation-action" aria-label={t("app.chat_settings")} onClick={chatActions.settings}><Icon name="Settings" />{t("app.chat_settings_2", { value: snapshot.promptDiagnostics?.length ? ` (${snapshot.promptDiagnostics.length})` : '' })}</button>
        <button {...storyShortcutProps('search')} className="quiet chat-navigation-action" aria-haspopup="dialog" disabled={!chatActions.search}
          onClick={chatActions.search}><Icon name="Search" />{t('search.title')}</button>
        <button {...storyShortcutProps('memory')} className="quiet chat-navigation-action" onClick={chatActions.memory}><Icon name="List" />{t("app.inspect_memory")}</button>
        <button {...storyShortcutProps('branches')} className="quiet chat-navigation-action" aria-haspopup="dialog" onClick={chatActions.branches}><Icon name="GitBranch" />{t("branches.title")}</button>
        <button {...storyShortcutProps('pins')} className="quiet chat-navigation-action" aria-haspopup="dialog" onClick={chatActions.pins}><Icon name="BookmarkOutline" />{t('pins.title')}</button>
        <button {...storyShortcutProps('guidance')} className="quiet chat-navigation-action" onClick={chatActions.guidance}><Icon name="TagOutline" />{t('guidance.dialog_title')}</button>
        <button {...storyShortcutProps('inspector')} className="quiet chat-navigation-action" onClick={chatActions.inspector}><Icon name="Code" />{t("app.request_inspector")}</button>
      </>}>
      <TranscriptScrollBoundary label={t("app.conversation")} snapshot={snapshot} editing={Boolean(composerEdit)}
        regenerationId={active?.kind === 'regeneration' && !snapshot.page.hasNewer ? active.id : null}
        transcript={transcript} keyboardViewportHeight={keyboardViewport?.height}
        captureScroll={captureScroll} restoreScroll={restoreScroll}>
        {pageError && <ConditionWarning message={pageError} />}
        <div className="transcript-frame" ref={transcriptFrame}><div className="transcript" ref={transcript}>
          {snapshot.page.hasOlder && <div className="history-page-control" data-history-direction="older"><button className="secondary" disabled={pageLoading || Boolean(edit)} onClick={() => void moveTranscript('older')}>{pageLoading ? t("app.loading_history") : t("app.load_older_turns")}</button></div>}
          {snapshot.totalTurns === 0 && <EmptyTranscript connected={Boolean(snapshot.connection)}
            canGenerate={canGenerateOpening} generate={() => void generateOpening()} openSettings={() => openStoryTool('settings')} />}
          {snapshot.page.turns.map((turn) => {
            const generating = active?.turnId === turn.id;
            const continuing = generating && active.kind === 'continuation';
            const pendingAttempt = !turn.complete && latest?.turnId === turn.id ? latest : undefined;
            const pendingFailure = pendingAttempt?.status === 'failed' || pendingAttempt?.status === 'interrupted';
            const pendingStatus = !turn.complete && !generating && (pendingAttempt?.status === 'cancelled'
              ? t('app.generation_cancelled')
              : formatMessage(pendingAttempt && latestError) || t('app.awaiting_response'));
            const responseText = generating ? active.partialText : pendingAttempt?.partialText ?? '';
            const visibleResponse = trimBoundaryNewlines(responseText);
            const streamedAddition = continuing && visibleResponse.trim() ? visibleResponse : '';
            const continuationError = latest?.turnId === turn.id && latest.kind === 'continuation'
              && (latest.status === 'failed' || latest.status === 'interrupted')
              ? formatMessage(latestError ?? msg('continue.failed')) : '';
            const selectedGeneration = selectedGenerations.get(turn.id);
            const usageGeneration = appearance.settings.showTurnTokenUsage && turn.complete && !generating ? selectedGeneration : undefined;
            const reasoningGeneration = generating ? active : pendingAttempt ?? selectedGeneration;
            const reasoning = reasoningGeneration?.reasoningText?.trim() ? {
              text: reasoningGeneration.reasoningText, live: generating, chatId: snapshot.id,
              generationId: reasoningGeneration.id, length: reasoningGeneration.reasoningLength ?? 0,
            } : null;
            const showLiveReasoning = appearance.settings.showReasoningDuringGeneration && reasoning && generating && !(continuing ? streamedAddition : responseText);
            const progress = generating && <GenerationProgress streaming={Boolean(continuing ? streamedAddition : visibleResponse)}
              preparing={preparing?.generationId === active.id} phase={active.phase} />;
            const inputVisible = !((turn.complete || turn.ordinal === 1) && turn.user.text === '' && turn.user.revision === 0);
            const match = locatedTurn?.id === turn.id && locatedTurn.partRevision === turn[locatedTurn.part].revision
              && turn[locatedTurn.part].text.slice(locatedTurn.start, locatedTurn.end) === locatedTurn.match ? locatedTurn : null;
            return <article className="turn" key={turn.id} data-turn-id={turn.id} aria-label={t("app.turn", { ordinal: turn.ordinal })}>
            <div className="turn-heading"><span className="turn-number">{turn.pinned && <span className="turn-pinned" title={t('pins.pinned')}><Icon name="Bookmark" /><span className="sr-only">{t('pins.pinned')}</span></span>}{t("app.turn_2", { ordinal: turn.ordinal, value: turn.complete ? summariesEnabled && turn.archived ? t("interface.archived") : '' : t("interface.pending") })}
              {!generating && isManualVariant(turn.assistant.variantId) && <span>{t('manual.label')}</span>}</span>
              {usageGeneration && <TurnUsage usage={usageGeneration.usage}
                title={t(usageGeneration.kind === 'continuation' ? 'continue.usage' : 'app.provider_reported_counts_for_the_saved_response')} />}
            </div>
            {(['user', 'assistant'] as const).filter(part => part !== 'user' || inputVisible).map((part) => <ChatMessage role={part} speaker={part === 'user' ? personaSpeaker : characterSpeaker} key={part}>
              {part === 'assistant' && showLiveReasoning && !continuing && <ReasoningPreview text={reasoning.text} />}
              <div className="prose">
                {match?.part === 'assistant' && part === 'assistant' && generating && !continuing &&
                  <ChatMarkdown textScale={appearance.settings.chatTextScale} text={turn.assistant.text} match={match} speechColor={characterSpeechColor} />}
                {part === 'assistant' && continuing
                  ? <><ChatMarkdown textScale={appearance.settings.chatTextScale} text={streamedAddition ? appendContinuation(turn.assistant.text, streamedAddition) : turn.assistant.text} match={match?.part === part ? match : undefined} speechColor={characterSpeechColor}>
                      {streamedAddition && progress}
                    </ChatMarkdown>
                    {!streamedAddition && <div className="continuation-progress">
                      {showLiveReasoning && <ReasoningPreview text={reasoning.text} />}
                      {progress}
                    </div>}</>
                  : part === 'assistant' && (!turn.complete || generating)
                    ? visibleResponse
                      ? <ChatMarkdown textScale={appearance.settings.chatTextScale} text={visibleResponse} speechColor={characterSpeechColor}>{progress}</ChatMarkdown>
                      : <>{!pendingFailure && pendingStatus && <span className="muted" role="status">{pendingStatus}</span>}{progress}</>
                    : turn[part].text ? <ChatMarkdown textScale={appearance.settings.chatTextScale} text={turn[part].text} match={match?.part === part ? match : undefined} speechColor={part === 'user' ? personaSpeechColor : characterSpeechColor} /> : <span className="muted blank">{t("app.blank")}</span>}
              </div>
              {part === 'assistant' && pendingFailure && !generating && <InlineNotice role="status" title={t('notice.reply')} message={latestError} />}
              {part === 'assistant' && !pendingFailure && visibleResponse && pendingStatus && <div className="muted small" role="status">{pendingStatus}</div>}
              {part === 'assistant' && !edit && continuationError && <InlineNotice role="status" title={t('notice.continuation')} message={continuationError} />}
            </ChatMessage>)}
            <TurnControls latest={turn.id === snapshot.latestTurn?.id} turn={turn} revision={snapshot.revision} transcriptFrame={transcriptFrame} locked={working || busy} editing={Boolean(edit)} inputVisible={inputVisible} reasoning={reasoning}
              regenerateShortcut={hasSuggestionPanel ? undefined : 'regenerate'} continuing={continuing}
              pin={turn.complete ? {
                disabled: dataChanged || snapshot.memory.awaitingReview,
                toggle: () => void branchCommand(snapshot.id, () => saveTurnPin(snapshot.id, turn.id, snapshot.revision, !turn.pinned)),
              } : undefined}
              fork={turn.complete ? { disabled: authorNote.pending, open: () => setBranchDialog({ through: { id: turn.id, ordinal: turn.ordinal } }) } : undefined}
              action={generating
                ? { kind: 'cancel', disabled: !cancelGenerationAvailable, run: cancelGeneration }
                : turn.id === snapshot.latestTurn?.id && (snapshot.connection || !turn.complete)
                  ? {
                    kind: 'regenerate', disabled: !snapshot.connection || working || busy || authorNote.pending || Boolean(edit),
                    run: () => void command(() => turn.complete ? regenerateResponse(snapshot.id, turn.id, snapshot.revision, false)
                      : api(`/chats/${snapshot.id}/retry`, 'POST', { revision: snapshot.revision, requestId: newId() })),
                    options: turn.complete && regeneration ? { editor: regeneration, isSendKey, ...swipePreference, missingMessages: !hasPromptMarker(snapshot.sources.prompt, 'messages'),
                      submit: guidance => command(() => regenerateResponse(snapshot.id, turn.id, snapshot.revision, swipePreference.includePreviousSwipes, guidance)),
                    } : undefined,
                  }
                  : null}
              select={id => branchCommand(snapshot.id, () => api(`/chats/${snapshot.id}/turns/${turn.id}/variants/${id}/select`, 'POST', { revision: snapshot.revision }))}
              write={canWriteManual ? () => setManualTarget({ chatId: snapshot.id, revision: snapshot.revision,
                turnId: turn.id, kind: turn.complete ? 'variant' : 'pending' }) : undefined}
              edit={part => beginTurnEdit(snapshot, turn, part)}
              remove={() => {
                const path = `/chats/${snapshot.id}/turns/${turn.id}`;
                const revision = snapshot.revision;
                void reviewMemoryCleanup({
                  path: `${path}/deletion-impact`, body: { revision }, alwaysConfirm: true,
                  showRestoredTurns: false,
                  copy: {
                    confirmOnEnter: true, title: msg('app.delete_turn'), actionLabel: msg('app.delete_turn_2'),
                    message: msg(snapshot.settings.lorebookId ? 'app.delete_turn_with_lore' : 'app.delete_this_entire_turn_including_its_saved'),
                  },
                  commit: memoryImpactToken => api(path, 'DELETE', { revision, memoryImpactToken }),
                });
              }} />
          </article>;
          })}
          {snapshot.page.hasNewer && <div className="history-page-control" data-history-direction="newer"><button className="secondary" disabled={pageLoading || Boolean(edit)} onClick={() => void moveTranscript('newer')}>{pageLoading ? t("app.loading_history") : t("app.load_newer_turns")}</button></div>}
        </div>
          {(snapshot.memory.refusalCount > 0 || memoryStale || impersonateMemoryStale) && <TranscriptNotices transcript={transcript} hasOlderTurns={snapshot.page.hasOlder}>
            {snapshot.memory.refusalCount > 0 ? <WarningDetails label={t('refusals.review')} message={msg('refusals.notice', { count: snapshot.memory.refusalCount })}
              actions={() => <button type="button" className="secondary" onClick={() => openStoryTool('memory')}>{t('app.inspect_memory')}</button>} />
              : (memoryStale || impersonateMemoryStale) && <WarningDetails label={t("app.memory_needs_review")} message={msg("app.archived_history_changed_repair_the_affected_summaries")}
                actions={() => <button type="button" className="secondary" onClick={() => openStoryTool('memory')}>{t('app.inspect_memory')}</button>} />}
          </TranscriptNotices>}
          {(awayFromLatest || snapshot.page.hasNewer) && <button className="latest-turn secondary"
            aria-label={t("app.latest_turn")} disabled={snapshot.page.hasNewer && (loadingPage?.latest || dataChanged)}
            onMouseDown={keepComposerKeyboard} onClick={() => void moveTranscript('latest')}>
            <span>{t("app.latest_turn")}</span><Icon name="ArrowShortBottom" />
          </button>}
        </div>
        <div className="composer-notices" ref={composerNotices.stack}>
          {preparing && <PreparationStatus key={preparing.id} preparation={preparing} disabled={busy || dataChanged}
            forSuggestion={active?.kind === 'impersonate' && preparing.generationId === active.id}
            openMemory={() => openStoryTool('memory')}
            stop={() => void command(() => api(preparing.generationId ? `/generations/${preparing.generationId}/cancel` : `/context/jobs/${preparing.id}/cancel`, 'POST', {}))} />}
          {suggestion?.sessionId && <SuggestionPanel retained={suggestionReads} key={snapshot.id + suggestion.sessionId}
            chatId={snapshot.id} attempt={suggestion} generation={active?.id === suggestion.id ? active : undefined}
            showReasoning={appearance.settings.showReasoningDuringGeneration} showUsage={appearance.settings.showTurnTokenUsage} draft={draft}
            speechColor={personaSpeechColor} textScale={appearance.settings.chatTextScale}
            canGenerate={canImpersonate}
            canSend={canSendSuggestion} send={() => void send()} onSendable={setSendableSuggestion}
            canReplace={!composerEdit && drafts.savedRevision !== null && !connectionWarning && !drafts.recovery && !drafts.unconfirmedRequestId}
            replace={editSuggestion} preparing={preparing?.generationId === suggestion.id} actionsBlocked={busy || dataChanged}
            dismiss={() => void command(() => api(`/chats/${snapshot.id}/suggestions/${suggestion.id}/dismiss`, 'POST', {}, AbortSignal.timeout(8000)))}
            stop={cancelGenerationAvailable && active?.id === suggestion.id ? cancelGeneration : undefined}
            retry={requestImpersonation} />}
          {learning && <div className="guidance-progress" role="status">
            <p>{t('guidance.running')}</p>
            <button type="button" className="secondary" disabled={busy || dataChanged} onClick={() => void command(() =>
              api(`/chats/${snapshot.id}/guidance/${guidance.id}/cancel`, 'POST', {}))}>
              <Icon name="Close" />{t('character_import.cancel')}
            </button>
          </div>}
          {composerNotices.visible.map(notice => <ComposerNoticePanel key={notice.id} notice={notice} dismiss={composerNotices.dismiss} />)}
        </div>
        <form ref={composerForm} className={isIOS ? 'composer composer-ios' : 'composer'} data-keyboard-visible={keyboardViewport ? true : undefined}
          onSubmit={event => { event.preventDefault(); if (composerEdit) void saveEdit(); else void send(); }} onMouseDown={keepComposerKeyboard}>
          <div className="composer-surface">
            <div className="composer-actions">
              <ActionMenu placement="composer" focusMode={keyboardViewport ? 'editing' : 'item'} label={t('impersonate.more')}
                triggerRef={composerNotices.trigger} triggerIcon={hasHiddenNotices ? 'ErrorOutline' : undefined}
                triggerDescription={hasHiddenNotices ? showComposerNotices : undefined}
                disabled={!hasHiddenNotices && !composerEdit && !canImpersonate && !canWriteManual} revision={snapshot.revision}>
                {hasHiddenNotices && <button type="button" className="secondary" role="menuitem" tabIndex={-1}
                  onClick={event => composerNotices.restore(event.detail === 0)}>
                  <Icon name="ErrorOutline" />{showComposerNotices}
                </button>}
                <button type="button" className="secondary" role="menuitem" tabIndex={-1} disabled={!canImpersonate}
                  aria-keyshortcuts={mobileKeyboard ? undefined : macKeyboard ? 'Meta+I' : 'Control+I'} onClick={requestImpersonation}>
                  {t('impersonate.action')}
                  {!mobileKeyboard && <kbd className="composer-action-shortcut" aria-hidden="true">{macKeyboard ? '⌘I' : 'Ctrl+I'}</kbd>}
                </button>
                <button type="button" className="secondary" role="menuitem" tabIndex={-1} disabled={!canWriteManual} aria-haspopup="dialog"
                  onClick={() => setManualTarget({ chatId: snapshot.id, revision: snapshot.revision, ...(snapshot.latestTurn && !snapshot.latestTurn.complete
                    ? { kind: 'pending', turnId: snapshot.latestTurn.id } : { kind: 'turn' }) })}>
                  {t(pending ? 'manual.pending' : 'manual.turn')}
                </button>
              </ActionMenu>
            </div>
            <div className="composer-field">
              {composerEdit && <div className="composer-edit-header" ref={observeEditHeader}>
                <div className="composer-edit-preview">
                  <div className="composer-edit-heading">
                    <strong>{t('app.editing_message')}</strong>
                    {automaticGuidanceEnabled && <div className="composer-edit-guidance">
                      <span aria-live="polite">{t(composerEdit.skipGuidance ? 'app.edit_guidance_skipped' : 'app.edit_guidance_on')}</span>
                      <button type="button" className="text-link" disabled={busy || dataChanged}
                        onClick={() => setEdit(current => current === composerEdit ? { ...current, skipGuidance: !current.skipGuidance } : current)}>
                        {t(composerEdit.skipGuidance ? 'app.edit_guidance_update' : 'app.edit_guidance_skip')}
                      </button>
                    </div>}
                  </div>
                  <span>{composerEdit.original.trim() || t('app.blank')}</span>
                </div>
                <button type="button" className="quiet" disabled={busy} aria-keyshortcuts={actionShortcut('Escape')} onClick={cancelEdit}
                  aria-label={t("app.cancel_edit")} title={t("app.cancel_edit")}><Icon name="Close" /></button>
              </div>}
              <ChatTextarea textIdentity={composerEdit ? `${composerEdit.turnId}:${composerEdit.part}` : snapshot.id} autoSize textScale={appearance.settings.chatTextScale}
                speechColor={composerEdit?.part === 'assistant' ? characterSpeechColor : personaSpeechColor}
                sharedScroll={isIOS} keyboardHeight={keyboardViewport?.height}
                rows={1} id="turn-input" enterKeyHint="enter"
                autoCapitalize="sentences" autoCorrect="on" spellCheck={true}
                aria-label={composerEdit ? t("app.edit_text", { part: stateLabel(composerEdit.part) }) : t("app.your_next_turn")}
                onKeyDown={handleComposerKeyDown}
                placeholder={composerEdit ? undefined : t("app.what_happens_next")} value={composerEdit?.text ?? draft}
                readOnly={composerEdit ? busy : awaitingSend?.chatId === snapshot.id && Boolean(drafts.unconfirmedRequestId)}
                onValueChange={text => {
                  if (composerEdit) setEdit({ ...composerEdit, text });
                  else { drafts.change(text); setPeek(false); }
                }} />
              {composerEdit
                ? <button className="send-turn" aria-label={t('app.save_edit')} title={saveEditTitle} disabled={!canSaveEdit}><Icon name="Check" /></button>
                : <button className="send-turn" aria-label={t(continuationTarget ? 'continue.action' : "app.send")} title={sendTitle} disabled={!canSubmit}>{continuationTarget ? <Icon name="PlayOutline" /> : <span className="send-icon" aria-hidden="true" />}</button>}
            </div>
          </div>
        </form>
      </TranscriptScrollBoundary>
    </ChatWorkspace>}
    {tab === 'library' && <LibraryDraftContext.Provider value={libraryLeave.drafts}>
      <Libraries desktop={session.desktop} library={library} defaults={chatDefaults} appearance={appearance.settings} currentBranchId={snapshot?.id ?? null} branchSelections={branchSelections}
        busy={busy} run={command} openChat={openChat} openNewChat={openNewChat} initialTarget={libraryTarget} recoveredDraft={libraryLeave.drafts.recovered()}
        leaveEditor={libraryLeave.leave} clearDraft={libraryLeave.drafts.clear} setupFinished={(destination, participant) => {
          if (participant) chooseHomeSelection(participant.kind === 'characters' ? 'characterId' : 'personaId', participant.id);
          setLibraryTarget(null);
          // Existing editor drafts use 'story' as the persisted return to new-chat setup.
          if (destination === 'story' || !selectedChat.current) openNewChat();
          else setTab(destination);
        }} />
    </LibraryDraftContext.Provider>}
    {tab === 'settings' && snapshot && <ChatSetup key={snapshot.id} snapshot={snapshot} library={library}
      busy={busy} working={working} run={command} sidebar={sidebar} returnToChat={returnToChat} leaveGuard={chatSettingsLeave}
      addConnection={() => openLibrary({ kind: 'connections', action: 'create', returnTo: 'settings' })}
      openLibraryItem={openLibrary} />}
    {tab === 'memory' && snapshot && displayed?.snapshot.id === snapshot.id && (!summaryTarget || memoryRead.value) && <Memory
        key={snapshot.id} sidebar={sidebar} returnToChat={() => leaveMemory(returnToChat)} initialSearch={summaryTarget} reopenSearch={() => leaveMemory(() => { returnToChat(); setSearchChat(snapshot.id); })}
        snapshot={displayed.snapshot} library={library} behavior={behaviorEditor} outcomes={composerNotices.outcomes} hasConnection={Boolean(snapshot.connection)} leaveGuard={memoryLeave}
        refreshId={displayed.refreshId} busy={busy || !memoryRead.value} run={command} preparation={preparing}
        openSettings={() => leaveMemory(() => setTab('settings'))} openPins={() => leaveMemory(openPins)} inspectRequest={id => leaveMemory(() => {
          setInspectorRequestId(id); setInspectorView(null); setTab('request');
        })} editPreset={id => leaveMemory(() => openLibrary({ kind: 'contexts', id }))}
        editPricing={id => leaveMemory(() => openLibrary({ kind: 'connections', id, action: 'pricing', returnTo: 'memory' }))} />}
    {tab === 'request' && snapshot && <ChatWorkspace chatTitle={snapshot.settings.title} sidebar={sidebar} returnToChat={returnToChat} actions={<button type="button" className="secondary" onClick={returnToChat} aria-label={t("app.return_to_chat")} title={t("app.return_to_chat")}><Icon name="Close" /><span>{t("app.return_to_chat")}</span></button>}>
      <RequestInspector key={snapshot.id} chatId={snapshot.id} historyChange={`${toolRefresh}:${latest?.id}:${latest?.status}:${latest?.requestAvailable}`}
        selectedId={inspectorRequestId} select={id => {
          setInspectorRequestId(id);
          if (inspectorView === 'compare' && !id.startsWith('generation:') || inspectorView === 'response' && !id) setInspectorView(null);
        }}
        view={inspectorView} setView={setInspectorView} live={snapshot.connection && inspectionCurrent ? preview.request : null}
        liveError={liveError} hasConnection={Boolean(snapshot.connection)} retryLive={retryLive} openSettings={() => setTab('settings')}
        liveWarnings={memoryStale ? [msg('app.memory_is_out_of_date_this_inspection')] : []}
        budgetNotice={inspectionBudgetWarning && <InlineNotice role="status" message={msg(inspectionBudgetWarning)}>
          {pinsIncluded && <button type="button" className="secondary" onClick={openPins}>{t('pins.title')}</button>}
          {summariesEnabled && <button type="button" className="secondary" onClick={() => setTab('memory')}>{t('app.inspect_memory')}</button>}
        </InlineNotice>} />
    </ChatWorkspace>}
    {manualTarget && manualTarget.chatId === chatId && view === 'story' &&
      <ManualTurnDialog target={manualTarget} disabled={!canWriteManual} save={branchCommand} close={() => setManualTarget(null)} />}
    {branchDialog && activeBranch?.id === chatId && tab === 'story' && <ChatBranches key={activeBranch.id} current={{ ...activeBranch, revision: snapshot?.revision ?? activeBranch.revision }}
      branches={chatBranches} fork={branchDialog.through} locked={authorNote.pending} close={() => setBranchDialog(null)}
      open={id => openChat(id)} refresh={refresh} />}
    {snapshot && searchChat === snapshot.id && view === 'story' && !dataChanged && <BranchSearch key={snapshot.id} branch={snapshot.id}
      revision={snapshot.revision} locked={working || busy || Boolean(edit) || snapshot.memory.awaitingReview} close={closeSearch}
      refresh={() => refresh({ story: true })} openResult={openSearchResult} />}
    {snapshot && pinnedChat === snapshot.id && tab === 'story' && <PinnedTurns key={snapshot.id} branch={snapshot.id}
      revision={snapshot.revision} estimate={currentRequest} estimateCurrent={inspectionCurrent}
      estimateError={liveError} retryEstimate={retryLive} locked={working || busy || dataChanged || snapshot.memory.awaitingReview}
      close={() => setPinnedChat(null)} refresh={refresh}
      jump={(turnId, revision) => moveTranscript({ chatId: snapshot.id, turnId, revision })} />}
    {peek && <PromptPeek stale={memoryStale} request={inspectionCurrent ? preview.request : null} error={previewError} retry={retryLive} close={() => setPeek(false)} />}
    {authorNoteOpen && tab === 'story' && snapshot && authorNote.draft && <AuthorNoteDialog key={snapshot.id} note={authorNote.draft} editor={authorNote.editor}
      chat={snapshot.id} revision={snapshot.revision} viewVersion={viewGuideVersion} pending={authorNote.pending} learning={learning}
      restore={version => branchCommand(snapshot.id, () => api(`/chats/${snapshot.id}/guidance/versions/${version}/restore`, 'POST', { revision: snapshot.revision }))}
      locked={working || busy || dataChanged} preparing={Boolean(preparing)} missingMessages={!hasPromptMarker(snapshot.sources.prompt, 'messages')}
      saving={authorNote.saving} error={authorNote.error} storageError={authorNote.storageError} close={() => setAuthorNoteOpen(false)} />}

    {connectionDialog}
    </WarningRecovery>
  </div></ChatDetailsTarget.Provider></BranchReadsContext.Provider></WorkspaceReadsContext.Provider>;
}

const openingActionSlot = '{{action}}';

function EmptyTranscript({ connected, canGenerate, generate, openSettings }: {
  connected: boolean; canGenerate: boolean; generate: () => void; openSettings: () => void;
}) {
  useLocale();
  const [before, after] = t('app.empty_conversation', { action: openingActionSlot }).split(openingActionSlot);
  return <div className="empty-transcript">
    {connected ? <p className="muted">{before}<button type="button" className="text-link" disabled={!canGenerate} onClick={generate}>
      {t('opening.action')}
    </button>{after}</p> : <>
      <p className="muted">{t('app.empty_conversation_needs_connection')}</p>
      <button type="button" className="text-link" onClick={openSettings}>{t('app.open_chat_settings')}</button>
    </>}
  </div>;
}

function BrandMark() {
  const theme = useTheme();
  return <img className="brand-mark" src={faviconLinks(theme).svg}
    alt="" width={60} height={60} />;
}

function Login({ session, onLogin }: { session: Session; onLogin: () => Promise<void> }) {
  useLocale();
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const passwordId = useId();
  const hintId = useId();
  useEffect(() => { setPasswordVisible(false); }, [session.setupRequired]);
  const [error, setError] = useTextState('');
  const [busy, setBusy] = useState(false);
  return <main className="login"><div className="login-card"><BrandMark /><h1>{session.setupRequired ? t("app.your_stories_start_here") : t("app.welcome_back")}</h1>{session.setupRequired && <p>{t("app.create_the_owner_password_on_the_server")}</p>}<form onSubmit={async (event) => {
    event.preventDefault(); setBusy(true); setError('');
    try { await api(session.setupRequired ? '/setup' : '/login', 'POST', { password }); setPassword(''); setPasswordVisible(false); await onLogin(); }
    catch (error) { setError(errorText(error, msg("app.could_not_sign_in"))); } finally { setBusy(false); }
  }}>
    <div className="owner-password-label">
      <label htmlFor={passwordId}>{t("app.owner_password")}</label>
      {session.setupRequired && <small id={hintId} className="muted">{t("app.owner_password_minimum", { minimum: ownerPasswordMinLength })}</small>}
    </div>
    <div className="password-input-row">
      <input id={passwordId} type={passwordVisible ? 'text' : 'password'} required
        aria-describedby={session.setupRequired ? hintId : undefined} minLength={ownerPasswordMinLength} maxLength={ownerPasswordMaxLength}
        autoComplete={session.setupRequired ? 'new-password' : 'current-password'} value={password} onChange={(event) => setPassword(event.target.value)} />
      <button type="button" className="secondary" aria-label={t(passwordVisible ? "app.hide_password" : "app.show_password")}
        title={t(passwordVisible ? "app.hide_password" : "app.show_password")} onClick={() => setPasswordVisible(value => !value)}>
        <Icon name={passwordVisible ? "EyeOffOutline" : "EyeOutline"} />
      </button>
    </div>
    {error && <p role="alert">{error}</p>}
    <button disabled={busy}>{busy ? t("app.opening") : session.setupRequired ? t("app.create_owner_account") : t("app.sign_in")}</button>
  </form></div></main>;
}
