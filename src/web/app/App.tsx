import { StoryView } from './StoryView';
import { StoryDialogs, useStoryDialogs } from './StoryDialogs';
import { useStoryComposer } from './useStoryComposer';
import { useStoryPreview } from './useStoryPreview';
import { useMemoryRead } from '../features/memory/useMemoryRead';
import { StorySidebar } from './StorySidebar';
import { ChatTools } from './ChatTools';
import { isIOS, useComposerKeyboard } from '../features/story/composer/useComposerKeyboard';
import { useStoryEditor } from '../features/story/composer/useStoryEditor';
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
import { BranchReads, BranchReadsContext, WorkspaceReads, WorkspaceReadsContext } from '../workspace/sync/retained-reads';
import { useBrowserBooleanPreference } from '../platform/useBrowserBooleanPreference';
import { t, message as msg, useLocale } from '../localization/localization';
import { isPhoneOrTablet } from '../platform/input/composer-shortcuts';
import { ApplicationSettings } from '../features/settings/ApplicationSettings';
import { useMemo, useState } from 'react';
import { api } from '../platform/api';
import { fullRefresh } from '../workspace/sync/refresh-queue';
import { Libraries } from '../features/library/Libraries';
import { NewChatPage } from '../features/chat-setup/NewChatPage';
import { useConfirmation } from '../ui/dialogs/Confirmation';
import { LibraryDraftContext } from '../features/library/LibraryDraft';
import { ConditionWarning, WarningActions, WarningDialog, WarningMessages, WarningRecovery } from '../ui/dialogs/WarningDialog';
import { useTranscriptScroll } from '../features/story/transcript/useTranscriptScroll';
import { useEscapeAction } from '../workspace/ChatWorkspace';
import { useTouchScrollGuard } from '../platform/input/useTouchScrollGuard';
import { useAuthorNote } from '../features/story/useAuthorNote';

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
  const navigation = useWorkspaceNavigation(selection, liveStory?.id, session?.authenticated === true, library?.characters.length === 1);
  const { libraryLeave, tab, view, setTab, setPeek, openLibrary, openNewChat, chooseHomeSelection, returnToChat } = navigation;
  const preferences = useApplicationPreferences();
  const { appearance, appearanceError, chatBehaviorError, chatDefaults,
    appearanceEditor, behaviorEditor, chatDefaultsEditor, lanEditor, operatorEditor } = preferences;
  const workspaceReads = useMemo(() => new WorkspaceReads(), [session?.authenticated, dataChanged]);
  const branchReads = useMemo(() => new BranchReads(), [chatId, workspaceReads]);
  const [storySidebarVisible, setStorySidebarVisible] = useBrowserBooleanPreference('ore-story-sidebar-visible', true);

  const editor = useStoryEditor(chatId, liveStory, view, setTab);
  const { snapshot, setStoryBeforeCommand, edit, setEdit, editRef, beginTurnEdit, openStoryTool } = editor;
  const scroll = useTranscriptScroll(view === 'story' ? snapshot?.id ?? null : null, snapshot);
  const sync = useWorkspaceSync({ snapshots, access, navigation, selection, preferences, snapshot, scroll, editRef, clearEdit: () => setEdit(null) });
  const { refresh, serverConnection, launcherUpdate, setPageError } = sync;
  const { command, busy, failure, error, setFailure } = sync.commands;
  const memory = useMemoryRead({ snapshot, chatId, tab, access, branchReads, toolRefresh });
  const keyboardViewport = useComposerKeyboard(isPhoneOrTablet(navigator) && view === 'story');
  useTouchScrollGuard(isIOS && session?.authenticated === true && view === 'story');
  const dialogs = useStoryDialogs(chatId, tab);
  const [contextExpanded, setContextExpanded] = useState(false);
  const locations = useStoryLocations({
    access, navigation, selection, snapshots, sync, snapshot, scroll, editing: Boolean(edit), editRef,
    memoryReady: memory.current, openStoryTool, beginTurnEdit,
  });
  const { summaryTarget } = locations;

  const waitingForLibrary = library && library.view !== navigation.libraryView &&
    (view === 'settings' || (view === 'library' && navigation.libraryTarget !== null && 'id' in navigation.libraryTarget));
  const chatToolsLoading = tab === 'settings' && chatId !== null && (!snapshot || waitingForLibrary)
    || tab === 'memory' && snapshot && (memory.toolSnapshot?.id !== snapshot.id || (summaryTarget && !memory.current));
  useEscapeAction(session?.authenticated && library && chatToolsLoading ? returnToChat : undefined);

  const { working } = generationState(snapshot);
  const authorNote = useAuthorNote(snapshot, working || busy || dataChanged, (id, status) => {
    const current = snapshotRef.current;
    if (current?.id !== id || status.revision < current.revision) return;
    // Retire pagination before applying the acknowledged settings revision.
    const deferred = reads.retire();
    const next = { ...current, revision: status.revision, settings: { ...current.settings, authorNote: status.settings } };
    snapshots.acceptStory(next);
    void refresh(fullRefresh, deferred?.resume);
  });
  const composer = useStoryComposer({ editor, selection, branchReads, sync, access, navigation, preferences, snapshots,
    authorNote, dialogs, scrollToLatest: scroll.scrollToLatest });
  const inspection = useStoryPreview({ snapshot, library, navigation, branchReads, sync, actions: composer.actions });

  const connectionDialog = connectionWarning === 'visible' && <WarningDialog message={serverUnavailable}
    close={access.dismissWarning} />;
  const datasetChangeNotice = dataChanged && <ConditionWarning deferred={dataCommandRecovery} message={msg('app.application_data_was_imported_or_wiped_in')}
    recovery={{ label: t('app.reload_current_data'), run: () => window.location.reload() }} />;
  const failureDialog = !dataChanged && !connectionWarning && error && (failure?.kind === 'loading'
    ? <ConditionWarning message={error} recovery={{ label: t('app.retry_loading'), run: () => { setFailure(null); void refresh(); } }} />
    : <WarningDialog message={error} close={() => setFailure(null)} />);
  if (session && !session.authenticated) return <Login onLogin={async () => { setFailure(null); await refreshSession(true); }} />;

  function selectChat(id: string | null, destination: 'story' | 'settings') {
    const deferred = reads.retire();
    setPageError('');
    selection.select(id);
    if (deferred) void refresh(deferred.scope, deferred.resume);
    setLoadingStoryPicture(null);
    navigation.showChat(destination);
    setStoryBeforeCommand(null);
    setEdit(null);
    dialogs.setBranchDialog(null);
    locations.clear();
    if (snapshotRef.current?.id !== id) snapshots.acceptStory(null);
  }
  function openChat(id: string, destination: 'story' | 'settings' = 'story') {
    if (id === selectedChat.current) {
      dialogs.setBranchDialog(null);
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
  const sidebar = snapshot && <StorySidebar snapshot={snapshot} library={library} inspection={inspection}
    rememberForChat={view === 'story' && !dataChanged} displayPortrait={appearance.settings.displayCharacterPicture}
    contextExpanded={contextExpanded} setContextExpanded={setContextExpanded} openPeek={() => setPeek(true)} />;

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
          {snapshot && ['settings', 'memory', 'request'].includes(tab) && memory.toolError && <ConditionWarning key={snapshot.id} message={memory.toolError}
            recovery={{ label: t('app.retry_loading'), run: memory.retry }} />}
          {chatToolsLoading && <main className="document-panel"><p role="status">{t("app.loading_chat_tools")}</p></main>}
          {storySkeleton}
          {waitingForLibrary && !chatToolsLoading && <main className="document-panel"><p role="status">{t('application_settings.loading_records')}</p></main>}
          {view === 'new-chat' && <NewChatPage library={library} defaults={chatDefaults} busy={busy || dataChanged} pendingTurnEdit={Boolean(edit)}
            run={command} openLibrary={openLibrary} openChat={(id, destination) => {
              navigation.resetHomeSelections();
              openChat(id, destination);
            }} selections={navigation.homeSelections} chooseSelection={chooseHomeSelection} />}
          {view === 'story' && snapshot && <StoryView snapshot={snapshot} chatId={chatId} library={library} sidebar={sidebar}
            storySidebarVisible={storySidebarVisible} appearance={appearance.settings} access={access} sync={sync}
            editor={editor} dialogs={dialogs} locations={locations} composer={composer} authorNotePending={authorNote.pending}
            scroll={scroll} loadingPage={loadingPage} keyboardViewport={keyboardViewport} closeChat={closeChat} closePeek={() => setPeek(false)} />}
          {!waitingForLibrary && tab === 'library' && <LibraryDraftContext.Provider value={libraryLeave.drafts}>
            <Libraries section={navigation.section} setSection={navigation.changeSection}
              desktop={session.desktop} library={library} defaults={chatDefaults} appearance={appearance.settings} currentBranchId={snapshot?.id ?? null} branchSelections={branchSelections}
              busy={busy} run={command} reconcileChange={sync.commands.reconcileChange} openChat={openChat} openNewChat={openNewChat} initialTarget={navigation.libraryTarget} recoveredDraft={libraryLeave.drafts.recovered()}
              leaveEditor={libraryLeave.leave} clearDraft={libraryLeave.drafts.clear} setupFinished={navigation.setupFinished} />
          </LibraryDraftContext.Provider>}
          {!waitingForLibrary && snapshot && (tab === 'memory' || tab === 'request' || tab === 'settings') && <ChatTools snapshot={snapshot} library={library} navigation={navigation} sidebar={sidebar}
            inspection={inspection} memory={memory} locations={locations} commands={sync.commands} preferences={preferences}
            composerNotices={composer.composerNotices} toolRefresh={toolRefresh} />}
          <StoryDialogs snapshot={snapshot} chatId={chatId} library={library} navigation={navigation} dialogs={dialogs}
            locations={locations} sync={sync} inspection={inspection} authorNote={authorNote} dataChanged={dataChanged}
            editing={Boolean(edit)} canWriteManual={composer.actions.canWriteManual} openChat={openChat} />
          {connectionDialog}
        </WarningRecovery>
      </AppShell>
    </BranchReadsContext.Provider>
  </WorkspaceReadsContext.Provider>;
}
