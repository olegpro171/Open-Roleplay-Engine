import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { WorkspaceSnapshots } from '../workspace/sync/useWorkspaceSnapshots';
import type { SessionAccess } from '../workspace/sync/useSession';
import type { Navigation } from './useWorkspaceNavigation';
import { useWorkspaceCommands } from '../workspace/sync/useWorkspaceCommands';
import { workspaceLoad, storyParameters, storyHasPicture } from '../workspace/sync/workspace-load';
import type { useBranchSelection } from '../workspace/useBranchSelection';
import type { useApplicationPreferences } from '../features/settings/useApplicationPreferences';
import { useServerNotifications } from '../workspace/sync/useServerNotifications';
import { useTextState, errorText, message as msg } from '../localization/localization';
import { ApiError, datasetChanged } from '../platform/api';
import { RefreshQueue, fullRefresh, workspaceRefresh, type RefreshRequest, type RefreshScope, type ResumeRefresh } from '../workspace/sync/refresh-queue';
import type { StorySnapshot } from '../../shared/transcript';
import type { useTranscriptScroll } from '../features/story/transcript/useTranscriptScroll';
import { useChatDraft } from '../features/story/composer/useChatDraft';
import { useRegenerationDraft } from '../features/story/generation/useRegenerationDraft';

type Options = {
  snapshots: WorkspaceSnapshots;
  access: SessionAccess;
  navigation: Navigation;
  selection: ReturnType<typeof useBranchSelection>;
  preferences: ReturnType<typeof useApplicationPreferences>;
  snapshot: StorySnapshot | null;
  scroll: ReturnType<typeof useTranscriptScroll>;
  editRef: RefObject<{ turnId: string } | null>;
  clearEdit: () => void;
};

export function useWorkspaceSync({ snapshots, access, navigation, selection, preferences, snapshot, scroll, editRef, clearEdit }: Options) {
  const { libraryCache, snapshotRef, reads, setLoadingStoryPicture } = snapshots;
  const { session, dataChanged, refreshSession, reportServerError } = access;
  const { chatId, selectedChat } = selection;
  const { view, visibleView, libraryView } = navigation;
  const { preservePosition, followingLatest, scrollToLatest } = scroll;
  const pendingDraftSend = useRef<string | null>(null);
  const forceLatest = useRef(false);
  const [pageError, setPageError] = useTextState('');

  // The queue lives for the session. New batches use the current selection and editors.
  const refreshReader = useRef(readWorkspace);
  refreshReader.current = readWorkspace;
  const [refreshQueue] = useState(() => new RefreshQueue(request => refreshReader.current(request)));
  const refresh = useCallback((scope: RefreshScope = fullRefresh, resume?: ResumeRefresh) => refreshQueue.request(scope, resume), [refreshQueue]);
  const activeLoad = useRef<{ view: typeof libraryView; controller: AbortController } | null>(null);
  // Supersede an expensive category read immediately when leaving it.
  // The queue replays any interrupted notification scopes for the new view.
  useLayoutEffect(() => {
    const active = activeLoad.current;
    if (active && active.view !== libraryView) active.controller.abort();
    if (session?.authenticated && libraryCache.current && libraryView !== 'index' && libraryCache.current.view !== libraryView) {
      void refresh({ library: true });
    }
  }, [libraryView, session?.authenticated, refresh, libraryCache]);
  const commands = useWorkspaceCommands(refreshQueue, snapshots);
  const regeneration = useRegenerationDraft(snapshot?.id === chatId && session?.authenticated && !dataChanged ? chatId : null, snapshot?.latestTurn?.complete ? snapshot.latestTurn.id : null);
  const usesComposerDraft = view === 'story' || view === 'request' || view === 'memory';
  const draftChatId = usesComposerDraft && snapshot?.id === chatId ? chatId : null;
  const observedDraftChat = useRef(draftChatId);
  observedDraftChat.current = draftChatId;
  const refreshWithStory = useCallback((id: string, sent: boolean) => {
    const story = snapshotRef.current;
    if (observedDraftChat.current !== id || story?.id !== id || (!story.suggestion && !sent)) return false;
    void refresh({ story: true });
    return true;
  }, [refresh, snapshotRef]);
  const drafts = useChatDraft(chatId, draftChatId,
    session?.authenticated === true && !dataChanged, refreshWithStory);
  useEffect(() => {
    if (drafts.syncError) void refreshSession();
  }, [drafts.syncError, refreshSession]);
  const { online, serverConnection, connected, launcherUpdate } = useServerNotifications({
    access, refresh, selectedChat, visibleView, observedDraftChat,
    refreshDraft: drafts.refresh, notifyDraft: drafts.notify,
    refreshGuidance: revision => regeneration?.refresh(revision),
  });
  useEffect(() => {
    if (session?.authenticated && libraryCache.current) void refresh({ story: true });
  }, [chatId, session?.authenticated, refresh, libraryCache]);
  useEffect(() => {
    // State notifications keep the saved window current while it is hidden.
    // Catch up on return when the observer is unavailable or live output was hidden.
    const current = snapshotRef.current;
    if (view === 'story' && session?.authenticated && current && (!online || current.latestGeneration?.status === 'running')) {
      void refresh({ story: true });
    }
  }, [view, session?.authenticated, refresh]);

  function publishStory(state: StorySnapshot | null) {
    if (state?.composerDraft) drafts.acceptStoryDraft(state.id, state.composerDraft);
    snapshots.acceptStory(state);
  }
  function showConfirmedStory(state: StorySnapshot, latest: boolean) {
    if (selectedChat.current !== state.id || visibleView.current !== 'story' || datasetChanged()) return;
    const current = snapshotRef.current;
    // Keep newer stream output if a notification already reached the displayed window.
    if (current?.id === state.id && (current.revision > state.revision
      || (current.revision === state.revision && !(latest && current.page.hasNewer)))) return;
    preservePosition(!latest && Boolean(current?.page.hasNewer));
    const deferred = reads.retire();
    publishStory(state);
    if (deferred) void refresh(deferred.scope, deferred.resume);
  }

  async function readWorkspace(request: RefreshRequest) {
    if (!session?.authenticated || datasetChanged()) return;
    const { scope: requested, resume } = request;
    const id = reads.beginRefresh(request);
    if (!id) return;
    const requestedChat = selectedChat.current;
    const controller = new AbortController();
    activeLoad.current = { view: libraryView, controller };
    const isCurrent = () => !controller.signal.aborted && reads.isCurrent(id) && requestedChat === selectedChat.current && !datasetChanged();
    const { timedOut, requiredReads, loadMetadata, loadStory } = workspaceLoad(libraryView, controller.signal);
    try {
      const { scope, items, changed, selected, appearanceResult, behaviorResult, defaults } =
        await loadMetadata(libraryCache.current, requested, requestedChat);
      if (!isCurrent()) return;

      // The loading layout can use confirmed appearance and branch metadata before the transcript arrives.
      if (appearanceResult?.value) preferences.acceptAppearance(appearanceResult.value);
      if (requestedChat && snapshotRef.current?.id !== selected) {
        setLoadingStoryPicture({ requestedChat, hasPicture: storyHasPicture(items, selected) });
      }
      // Reconcile streamed replies at the destination of a pending Send, even from an older page.
      const current = forceLatest.current || (selected && pendingDraftSend.current === selected) ? null : snapshotRef.current;
      const storyPath = selected ? `/chats/${selected}/story` : null;
      const readStory = scope.story || current?.id !== selected;
      if (readStory) {
        const result = selected && storyPath ? await loadStory(storyPath,
          storyParameters(current, selected, drafts.knownRevision(selected), editRef.current?.turnId, followingLatest()), isCurrent) : null;
        if (!isCurrent()) return;
        const state = result?.story ?? null;
        preservePosition(Boolean(current?.page.hasNewer));
        if (result?.windowReset) {
          scrollToLatest();
          setPageError(msg('app.the_displayed_history_was_removed_or_replaced'));
        }
        const selectionChanged = snapshotRef.current?.id !== state?.id;
        publishStory(state);
        setLoadingStoryPicture(null);
        if (state && selectionChanged) selection.rememberBranch(state);
      }
      forceLatest.current = false;
      if (changed) snapshots.acceptLibrary(items);
      if (scope.tools) snapshots.refreshTools();
      if (defaults) preferences.acceptDefaults(defaults);
      if (appearanceResult) preferences.setAppearanceError(appearanceResult.error);
      if (behaviorResult?.value) preferences.acceptBehavior(behaviorResult.value);
      if (behaviorResult) preferences.setChatBehaviorError(behaviorResult.error);
      if (!selected) {
        if (requestedChat) {
          selection.forgetMissing(requestedChat);
          clearEdit();
        }
        navigation.withoutChat();
      }
      commands.reconcileTimeouts(requiredReads, storyPath);
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof ApiError && error.status === 401) void refreshSession();
      // The selected branch may have been deleted between the library and story reads.
      else if (error instanceof ApiError && error.code === 'chat_not_found') void refresh(workspaceRefresh);
      else if (error instanceof ApiError) commands.reportLoadFailure(errorText(error));
      else if (timedOut()) {
        if (await refreshSession() && isCurrent()) {
          if (refreshQueue.retryAfterResume(request)) return;
          const stalledPaths = [...requiredReads].flatMap(([path, loaded]) => loaded ? [] : [path]);
          commands.reportLoadFailure(msg('app.refresh_timed_out'), stalledPaths);
        }
      } else reportServerError();
    } finally {
      activeLoad.current = null;
      // Page movement and chat switches invalidate reads already in flight.
      // Retain their scopes: without periodic polling, dropping a settings
      // notification here could leave its new value unseen indefinitely.
      if (!datasetChanged() && (controller.signal.aborted || !reads.isCurrent(id))) void refresh(requested, resume);
    }
  }

  return {
    commands, refresh, refreshQueue, usesComposerDraft, drafts, regeneration,
    serverConnection, connected, launcherUpdate: online ? launcherUpdate : null,
    pageError, setPageError, showConfirmedStory, publishStory, pendingDraftSend, forceLatest,
  };
}

export type WorkspaceSync = ReturnType<typeof useWorkspaceSync>;
