import { StoryComposer } from '../features/story/composer/StoryComposer';
import { isIOS, keepComposerKeyboard, useComposerKeyboard } from '../features/story/composer/useComposerKeyboard';
import { useStoryEditor } from '../features/story/composer/useStoryEditor';
import { useSuggestionDraft } from '../features/story/composer/useSuggestionDraft';
import { useComposerActions } from '../features/story/composer/useComposerActions';
import { useComposerShortcuts } from '../features/story/composer/useComposerShortcuts';
import { useStoryNotices } from '../features/story/composer/useStoryNotices';
import { TranscriptTurns } from '../features/story/transcript/TranscriptTurns';
import { generationState } from '../features/story/generation/generation-state';
import { useStoryLocations } from './useStoryLocations';
import { useWorkspaceSync } from './useWorkspaceSync';
import { useBranchSelection } from '../workspace/useBranchSelection';
import { useWorkspaceNavigation } from './useWorkspaceNavigation';
import { AppShell, LoadingStory } from './AppShell';
import { useApplicationPreferences } from '../features/settings/useApplicationPreferences';
import { useWorkspaceSnapshots } from '../workspace/sync/useWorkspaceSnapshots';
import { useSession } from '../workspace/sync/useSession';
import { Login } from './Login';
import { InlineNotice } from '../ui/InlineNotice';
import { BranchReads, BranchReadsContext, WorkspaceReads, WorkspaceReadsContext } from '../workspace/sync/retained-reads';
import { useRetainedRead } from '../workspace/sync/useRetainedRead';
import { DisclosureSummary } from '../ui/DisclosureSummary';
import { activeMemoryMode, requestInputLimit } from '../../shared/memory-mode';
import { storyShortcutProps, useStoryCommands } from '../platform/input/story-shortcuts';
import { useBrowserBooleanPreference } from '../platform/useBrowserBooleanPreference';
import { PinnedTurns } from '../features/story/PinnedTurns';
import { BranchSearch } from '../features/search/BranchSearch';
import { ChatBranches } from '../features/story/ChatBranches';
import { chatGroupId } from '../workspace/chat-selection';
import { formatMessage, t, message as msg, useLocale, locale } from '../localization/localization';
import { isPhoneOrTablet } from '../platform/input/composer-shortcuts';
import { roleplayConnectionId } from '../../shared/chat-defaults';
import { Icon } from '../ui/Icon';
import { ApplicationSettings } from '../features/settings/ApplicationSettings';
import { useEffect, useMemo, useLayoutEffect, useRef, useState } from 'react';
import type { MemorySnapshot } from '../../shared/contracts';
import { api } from '../platform/api';
import { fullRefresh } from '../workspace/sync/refresh-queue';
import { useRequestPreview } from '../workspace/context/useRequestPreview';
import { RequestInspector } from '../features/inspector/RequestInspector';
import { hasPromptMarker } from '../../shared/library';
import { ChatSetup } from '../features/chat-setup/ChatSetup';
import { Libraries } from '../features/library/Libraries';
import { NewChatPage } from '../features/chat-setup/NewChatPage';
import { useConfirmation } from '../ui/dialogs/Confirmation';
import { LibraryDraftContext } from '../features/library/LibraryDraft';
import { Memory } from '../features/memory/Memory';
import { TranscriptNotices } from '../features/story/generation/PreparationStatus';
import { BudgetBreakdown, InputMeter, PromptPeek } from '../workspace/context/PromptPeek';
import { ConditionWarning, WarningActions, WarningDetails, WarningDialog, WarningMessages, WarningRecovery } from '../ui/dialogs/WarningDialog';
import { useTranscriptScroll } from '../features/story/transcript/useTranscriptScroll';
import { TranscriptScrollBoundary } from '../features/story/transcript/TranscriptScrollBoundary';
import { ManualTurnDialog, type ManualTarget } from '../features/story/composer/ManualTurnDialog';
import { ChatWorkspace, useEscapeAction } from '../workspace/ChatWorkspace';
import { ChatCharacterPortrait } from '../ui/files/Pictures';
import { StorySidebarIdentity } from '../features/story/StorySidebarIdentity';
import { useTouchScrollGuard } from '../platform/input/useTouchScrollGuard';
import { useAuthorNote } from '../features/story/useAuthorNote';
import { AuthorNoteDialog } from '../features/story/AuthorNote';

const serverUnavailable = msg("app.cannot_reach_the_server_check_that_it");
export function App() {
  useLocale();
  const snapshots = useWorkspaceSnapshots();
  const { library, liveStory, snapshotRef, reads, loadingPage, loadingStoryPicture, setLoadingStoryPicture, toolRefresh } = snapshots;
  const access = useSession(snapshots.invalidateSession);
  const { session, dataChanged, connectionWarning, refreshSession } = access;
  const [dataCommandRecovery, setDataCommandRecovery] = useState(false);
  const selection = useBranchSelection();
  const { chatId, selectedChat, branchSelections } = selection;
  const confirmCloseChat = useConfirmation(chatId);
  const navigation = useWorkspaceNavigation(selection, liveStory?.id, session?.authenticated === true);
  const { libraryLeave, memoryLeave, chatSettingsLeave, tab, view, setTab,
    peek, setPeek, inspectorRequestId, inspectorView, setInspectorView, openLibrary,
    openNewChat, chooseHomeSelection, returnToChat } = navigation;
  const leaveMemory = memoryLeave.leave;
  const preferences = useApplicationPreferences();
  const { appearance, appearanceError, chatBehavior, chatBehaviorError, chatDefaults,
    appearanceEditor, behaviorEditor, chatDefaultsEditor, lanEditor, operatorEditor } = preferences;
  const workspaceReads = useMemo(() => new WorkspaceReads(), [session?.authenticated, dataChanged]);
  const branchReads = useMemo(() => new BranchReads(), [chatId, workspaceReads]);
  const [storySidebarVisible, setStorySidebarVisible] = useBrowserBooleanPreference('ore-story-sidebar-visible', true);
  const pageLoading = Boolean(loadingPage);
  const editor = useStoryEditor(chatId, liveStory, view, setTab);
  const { snapshot, setStoryBeforeCommand, edit, setEdit, editRef, composerEdit, composerForm,
    beginTurnEdit, openStoryTool } = editor;
  const scroll = useTranscriptScroll(view === 'story' ? snapshot?.id ?? null : null, snapshot);
  const { transcript, awayFromLatest, scrollToLatest, captureScroll, restoreScroll } = scroll;
  const sync = useWorkspaceSync({ snapshots, access, navigation, selection, preferences, snapshot, scroll, editRef, clearEdit: () => setEdit(null) });
  const { refresh, usesComposerDraft, drafts, regeneration, serverConnection, launcherUpdate, pageError, setPageError } = sync;
  const { command, branchCommand, busy, failure, error, setFailure } = sync.commands;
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
  const keyboardViewport = useComposerKeyboard(isPhoneOrTablet(navigator) && view === 'story');
  useTouchScrollGuard(isIOS && session?.authenticated === true && view === 'story');
  const suggestions = useSuggestionDraft({ chatId, selectedChat, snapshot, composerForm, drafts, branchReads, commands: sync.commands, refresh });
  const { draft, hasSuggestionPanel } = suggestions;
  const [branchDialog, setBranchDialog] = useState<{ through?: { id: string; ordinal: number } } | null>(null);
  const [manualTarget, setManualTarget] = useState<ManualTarget | null>(null);
  const [viewGuideVersion, setViewGuideVersion] = useState<number | null>(null);
  const [authorNoteOpen, setAuthorNoteOpen] = useState(false);
  useEffect(() => { setAuthorNoteOpen(false); setBranchDialog(null); setManualTarget(null); }, [chatId, tab]);
  const [contextExpanded, setContextExpanded] = useState(false);
  const transcriptFrame = useRef<HTMLDivElement>(null);
  const locations = useStoryLocations({
    access, navigation, selection, snapshots, sync, snapshot, scroll, editing: Boolean(edit), editRef,
    memoryReady: Boolean(memoryRead.value), openStoryTool, beginTurnEdit,
  });
  const { moveTranscript, jumpTarget, locatedTurn, summaryTarget, openPins, openSearchResult, closeSearch } = locations;

  const chatToolsLoading = tab === 'settings' && chatId !== null && !snapshot
    || tab === 'memory' && snapshot && (toolSnapshot?.id !== snapshot.id || (summaryTarget && !memoryRead.value));
  useEscapeAction(session?.authenticated && library && chatToolsLoading ? returnToChat : undefined);
  const { active, preparation, preparing, learning, working, latest } = generationState(snapshot);
  const authorNote = useAuthorNote(snapshot, working || busy || dataChanged, (id, status) => {
    const current = snapshotRef.current;
    if (current?.id !== id || status.revision < current.revision) return;
    // Retire pagination before applying the acknowledged settings revision.
    const deferred = reads.retire();
    const next = { ...current, revision: status.revision, settings: { ...current.settings, authorNote: status.settings } };
    snapshots.acceptStory(next);
    void refresh(fullRefresh, deferred?.resume);
  });
  const actions = useComposerActions({ editor, suggestions, sync, authorNote, selection, access, view, setPeek, scrollToLatest });
  const { summariesEnabled, memoryStale, impersonateMemoryStale, pending, hasDraft, continuationTarget, continuationBlocked,
    canWriteManual, canGenerateOpening, generateOpening, cancelGenerationAvailable, cancelGeneration } = actions;
  const continuationPreview = !continuationBlocked && (!working || active?.kind === 'continuation') && !drafts.recovery
    ? continuationTarget?.id : undefined;
  const openingPreview = snapshot?.totalTurns === 0 && !working && !hasDraft && !drafts.recovery
    && hasPromptMarker(snapshot.sources.prompt, 'messages');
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
  const storyShortcutActive = view === 'story' && session?.authenticated === true && Boolean(snapshot && library);
  const enterKeyBehavior = chatBehaviorError ? 'button-only' : chatBehavior?.settings.enterKeyBehavior ?? 'button-only';
  const shortcuts = useComposerShortcuts({ storyShortcutActive, actions, editor, enterKeyBehavior,
    busy, connectionWarning: Boolean(connectionWarning), notePending: authorNote.pending });
  const { isSendKey } = shortcuts;
  const chatActions = {
    close: busy ? undefined : () => closeChat(),
    settings: () => openStoryTool('settings'),
    memory: () => openStoryTool('memory'),
    search: snapshot && snapshot.id === chatId && !busy && !dataChanged ? locations.openSearch : undefined,
    branches: () => setBranchDialog({}),
    pins: openPins,
    guidance: () => openGuidance(null),
    inspector: () => openStoryTool('request'),
  };
  useStoryCommands(storyShortcutActive, chatActions, 'details');
  const connectionDialog = connectionWarning === 'visible' && <WarningDialog message={serverUnavailable}
    close={access.dismissWarning} />;
  function openGuidance(version: number | null) {
    setViewGuideVersion(version);
    setAuthorNoteOpen(true);
  }
  const composerNotices = useStoryNotices({
    editor, actions, authorNote, authorNoteOpen, openGuidance, textScale: appearance.settings.chatTextScale,
    selectedChat, snapshotRef, chatId, view, access, sync,
  });
  const datasetChangeNotice = dataChanged && <ConditionWarning deferred={dataCommandRecovery} message={msg('app.application_data_was_imported_or_wiped_in')}
    recovery={{ label: t('app.reload_current_data'), run: () => window.location.reload() }} />;
  const failureDialog = !dataChanged && !connectionWarning && error && (failure?.kind === 'loading'
    ? <ConditionWarning message={error} recovery={{ label: t('app.retry_loading'), run: () => { setFailure(null); void refresh(); } }} />
    : <WarningDialog message={error} close={() => setFailure(null)} />);
  if (session && !session.authenticated) return <Login session={session} onLogin={async () => { setFailure(null); await refreshSession(true); }} />;
  function selectChat(id: string | null, destination: 'story' | 'settings') {
    const deferred = reads.retire();
    setPageError('');
    selection.select(id);
    if (deferred) void refresh(deferred.scope, deferred.resume);
    setLoadingStoryPicture(null);
    navigation.showChat(destination);
    setStoryBeforeCommand(null);
    setEdit(null);
    setBranchDialog(null);
    locations.clear();
    if (snapshotRef.current?.id !== id) snapshots.acceptStory(null);
  }
  function openChat(id: string, destination: 'story' | 'settings' = 'story') {
    if (id === selectedChat.current) {
      setBranchDialog(null);
      navigation.showChat(destination);
      return;
    }
    selectChat(id, destination);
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
  const loading = !failure && !connectionWarning && !dataChanged;
  const storyLoading = loading && view === 'story' && (!library || !snapshot);
  const shell = {
    navigation, library, busy, storyLoading, storyReady: Boolean(snapshot), storySidebarVisible, setStorySidebarVisible,
    connectionDismissed: connectionWarning === 'dismissed', launcherUpdate,
    columnWidth: appearance.settings.chatColumnWidth, keyboardViewport,
  };
  const storySkeleton = storyLoading && <LoadingStory chatId={chatId} library={library} loadingStoryPicture={loadingStoryPicture}
    appearance={appearance.settings} storySidebarVisible={storySidebarVisible} ios={isIOS} />;
  if (!session || !library) return <AppShell {...shell}>
    <WarningRecovery>{datasetChangeNotice}{failureDialog}{connectionDialog}</WarningRecovery>
    {storySkeleton || <main className="document-panel">
      {loading && <p role="status" className="sr-only">{t('app.opening_ore')}</p>}
    </main>}
  </AppShell>;
  const selectedCharacter = library.characters.find(character => character.id === snapshot?.settings.characterId);
  const selectedCharacterPicture = library.characterPictures.find(picture => picture.characterId === snapshot?.settings.characterId);
  const selectedPersona = library.personas.find(persona => persona.id === snapshot?.settings.personaId);
  const personaSpeechColor = selectedPersona?.speechColor ?? appearance.settings.personaSpeechColor ?? 'var(--speech-persona)';
  const characterSpeechColor = selectedCharacter?.speechColor ?? appearance.settings.characterSpeechColor ?? 'var(--speech-character)';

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
      navigation.signedOut();
      snapshots.acceptStory(null);
      await refreshSession(true);
    });
  }

  return <WorkspaceReadsContext.Provider value={workspaceReads}>
    <BranchReadsContext.Provider value={branchReads}>
    <AppShell {...shell}>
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
      chatBehavior={behaviorEditor} chatDefaults={chatDefaultsEditor} appearance={appearanceEditor} lan={lanEditor} operator={operatorEditor} openLibraries={() => openLibrary(null)} />}
    {snapshot && ['settings', 'memory', 'request'].includes(tab) && toolError && <ConditionWarning key={snapshot.id} message={toolError}
      recovery={{ label: t('app.retry_loading'), run: memoryRead.retry }} />}
    {chatToolsLoading && <main className="document-panel"><p role="status">{t("app.loading_chat_tools")}</p></main>}
    {storySkeleton}
    {view === 'new-chat' && <NewChatPage library={library} defaults={chatDefaults} busy={busy || dataChanged} pendingTurnEdit={Boolean(edit)}
      run={command} openLibrary={openLibrary} openChat={(id, destination) => {
        navigation.resetHomeSelections();
        openChat(id, destination);
      }} selections={navigation.homeSelections} chooseSelection={chooseHomeSelection} />}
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
          <TranscriptTurns snapshot={snapshot} appearance={appearance.settings} transcriptFrame={transcriptFrame}
            characterName={selectedCharacter?.name} personaName={selectedPersona?.name}
            characterSpeechColor={characterSpeechColor} personaSpeechColor={personaSpeechColor}
            locatedTurn={locatedTurn} editing={Boolean(edit)} locked={working || busy} dataChanged={dataChanged}
            authorNotePending={authorNote.pending} hasSuggestionPanel={hasSuggestionPanel} regeneration={regeneration}
            isSendKey={isSendKey} cancel={cancelGenerationAvailable ? cancelGeneration : undefined}
            command={command} branchCommand={branchCommand} fork={setBranchDialog} edit={locations.editTurn}
            write={canWriteManual ? setManualTarget : undefined} />
          {snapshot.page.hasNewer && <div className="history-page-control" data-history-direction="newer"><button className="secondary" disabled={pageLoading || Boolean(edit)} onClick={() => void moveTranscript('newer')}>{pageLoading ? t("app.loading_history") : t("app.load_newer_turns")}</button></div>}
        </div>
          {(snapshot.memory.refusalCount > 0 || memoryStale || impersonateMemoryStale) && <TranscriptNotices transcript={transcript} hasOlderTurns={snapshot.page.hasOlder}>
            {snapshot.memory.refusalCount > 0 ? <WarningDetails label={t('refusals.review')} message={msg('refusals.notice', { count: snapshot.memory.refusalCount })}
              actions={() => <button type="button" className="secondary" onClick={() => openStoryTool('memory')}>{t('app.inspect_memory')}</button>} />
              : (memoryStale || impersonateMemoryStale) && <WarningDetails label={t("app.memory_needs_review")} message={msg("app.archived_history_changed_repair_the_affected_summaries")}
                actions={() => <button type="button" className="secondary" onClick={() => openStoryTool('memory')}>{t('app.inspect_memory')}</button>} />}
          </TranscriptNotices>}
          {(awayFromLatest || snapshot.page.hasNewer) && <button className="latest-turn secondary"
            aria-label={t("app.latest_turn")} disabled={snapshot.page.hasNewer && (loadingPage?.kind === 'latest' || dataChanged)}
            onMouseDown={keepComposerKeyboard} onClick={() => void moveTranscript('latest')}>
            <span>{t("app.latest_turn")}</span><Icon name="ArrowShortBottom" />
          </button>}
        </div>
        <StoryComposer snapshot={snapshot} editor={editor} actions={actions} shortcuts={shortcuts} suggestions={suggestions}
          composerNotices={composerNotices} sync={sync} dataChanged={dataChanged} connectionWarning={Boolean(connectionWarning)}
          appearance={appearance.settings} personaSpeechColor={personaSpeechColor} characterSpeechColor={characterSpeechColor}
          keyboardViewport={keyboardViewport} setManualTarget={setManualTarget} closePeek={() => setPeek(false)} />
      </TranscriptScrollBoundary>
    </ChatWorkspace>}
    {tab === 'library' && <LibraryDraftContext.Provider value={libraryLeave.drafts}>
      <Libraries desktop={session.desktop} library={library} defaults={chatDefaults} appearance={appearance.settings} currentBranchId={snapshot?.id ?? null} branchSelections={branchSelections}
        busy={busy} run={command} openChat={openChat} openNewChat={openNewChat} initialTarget={navigation.libraryTarget} recoveredDraft={libraryLeave.drafts.recovered()}
        leaveEditor={libraryLeave.leave} clearDraft={libraryLeave.drafts.clear} setupFinished={navigation.setupFinished} />
    </LibraryDraftContext.Provider>}
    {tab === 'settings' && snapshot && <ChatSetup key={snapshot.id} snapshot={snapshot} library={library}
      busy={busy} working={working} run={command} sidebar={sidebar} returnToChat={returnToChat} leaveGuard={chatSettingsLeave}
      addConnection={() => openLibrary({ kind: 'connections', action: 'create', returnTo: 'settings' })}
      openLibraryItem={openLibrary} />}
    {tab === 'memory' && snapshot && displayed?.snapshot.id === snapshot.id && (!summaryTarget || memoryRead.value) && <Memory
        key={snapshot.id} sidebar={sidebar} returnToChat={() => leaveMemory(returnToChat)} initialSearch={summaryTarget} reopenSearch={() => leaveMemory(() => { returnToChat(); locations.openSearch(); })}
        snapshot={displayed.snapshot} library={library} behavior={behaviorEditor} outcomes={composerNotices.outcomes} hasConnection={Boolean(snapshot.connection)} leaveGuard={memoryLeave}
        refreshId={displayed.refreshId} busy={busy || !memoryRead.value} run={command} preparation={preparing}
        openSettings={() => leaveMemory(() => setTab('settings'))} openPins={() => leaveMemory(openPins)}
        inspectRequest={id => leaveMemory(() => navigation.inspect(id))} editPreset={id => leaveMemory(() => openLibrary({ kind: 'contexts', id }))}
        editPricing={id => leaveMemory(() => openLibrary({ kind: 'connections', id, action: 'pricing', returnTo: 'memory' }))} />}
    {tab === 'request' && snapshot && <ChatWorkspace chatTitle={snapshot.settings.title} sidebar={sidebar} returnToChat={returnToChat} actions={<button type="button" className="secondary" onClick={returnToChat} aria-label={t("app.return_to_chat")} title={t("app.return_to_chat")}><Icon name="Close" /><span>{t("app.return_to_chat")}</span></button>}>
      <RequestInspector key={snapshot.id} chatId={snapshot.id} historyChange={`${toolRefresh}:${latest?.id}:${latest?.status}:${latest?.requestAvailable}`}
        selectedId={inspectorRequestId} select={navigation.selectRequest}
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
    {snapshot && locations.searching && view === 'story' && !dataChanged && <BranchSearch key={snapshot.id} branch={snapshot.id}
      revision={snapshot.revision} locked={working || busy || Boolean(edit) || snapshot.memory.awaitingReview} close={closeSearch}
      refresh={() => refresh({ story: true })} openResult={openSearchResult} />}
    {snapshot && locations.showingPins && tab === 'story' && <PinnedTurns key={snapshot.id} branch={snapshot.id}
      revision={snapshot.revision} estimate={currentRequest} estimateCurrent={inspectionCurrent}
      estimateError={liveError} retryEstimate={retryLive} locked={working || busy || dataChanged || snapshot.memory.awaitingReview}
      close={locations.closePins} refresh={refresh}
      jump={(turnId, revision) => moveTranscript({ chatId: snapshot.id, turnId, revision })} />}
    {peek && <PromptPeek stale={memoryStale} request={inspectionCurrent ? preview.request : null} error={previewError} retry={retryLive} close={() => setPeek(false)} />}
    {authorNoteOpen && tab === 'story' && snapshot && authorNote.draft && <AuthorNoteDialog key={snapshot.id} note={authorNote.draft} editor={authorNote.editor}
      chat={snapshot.id} revision={snapshot.revision} viewVersion={viewGuideVersion} pending={authorNote.pending} learning={learning}
      restore={version => branchCommand(snapshot.id, () => api(`/chats/${snapshot.id}/guidance/versions/${version}/restore`, 'POST', { revision: snapshot.revision }))}
      locked={working || busy || dataChanged} preparing={Boolean(preparing)} missingMessages={!hasPromptMarker(snapshot.sources.prompt, 'messages')}
      saving={authorNote.saving} error={authorNote.error} storageError={authorNote.storageError} close={() => setAuthorNoteOpen(false)} />}

    {connectionDialog}
    </WarningRecovery>
    </AppShell>
    </BranchReadsContext.Provider>
  </WorkspaceReadsContext.Provider>;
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
