import type { WorkspaceView } from '../../../workspace/navigation';
import { type RefObject, useEffect, useEffectEvent } from 'react';
import { type MessageText, LocalizedError, errorText, message as msg } from '../../../localization/localization';
import type { SessionAccess } from '../../../workspace/sync/useSession';
import type { WorkspaceSnapshots } from '../../../workspace/sync/useWorkspaceSnapshots';
import type { RefreshScope, ResumeRefresh } from '../../../workspace/sync/refresh-queue';
import type { useBranchSelection } from '../../../workspace/useBranchSelection';
import type { BranchSearchHit } from '../../../../shared/branch-search';
import { api, ApiError, datasetChanged } from '../../../platform/api';
import { transcriptBatchSize, transcriptWindowLimit, type StorySnapshot } from '../../../../shared/transcript';
import type { useTranscriptScroll } from './useTranscriptScroll';

export type TurnHit = Extract<BranchSearchHit, { kind: 'turn' }>;
export type TranscriptJump = { chatId: string; turnId: string; revision: number; search?: { hit: TurnHit; edit: boolean } };

type Options = {
  access: SessionAccess;
  selection: ReturnType<typeof useBranchSelection>;
  snapshots: WorkspaceSnapshots;
  snapshot: StorySnapshot | null;
  scroll: ReturnType<typeof useTranscriptScroll>;
  view: WorkspaceView;
  visibleView: RefObject<WorkspaceView>;
  editing: boolean;
  editRef: RefObject<{ turnId: string } | null>;
  pageError: string;
  setPageError: (message: MessageText) => void;
  knownRevision: (id: string) => number;
  refresh: (scope: RefreshScope, resume?: ResumeRefresh) => Promise<void>;
  publishStory: (snapshot: StorySnapshot) => void;
  acceptJump: (state: StorySnapshot, jump: TranscriptJump) => void;
};

export function useTranscriptPaging({
  access, selection, snapshots, snapshot, scroll, view, visibleView, editing, editRef,
  pageError, setPageError, knownRevision, refresh, publishStory, acceptJump,
}: Options) {
  const { session, dataChanged, refreshSession } = access;
  const { chatId, selectedChat } = selection;
  const { reads, snapshotRef } = snapshots;
  const { transcript, preservePosition, scrollToLatest } = scroll;
  useEffect(() => {
    return () => { reads.page?.controller.abort(); };
  }, [chatId, view, session?.authenticated, reads]);
  useEffect(() => { if (dataChanged) reads.page?.controller.abort(); }, [dataChanged, reads]);

  async function moveTranscript(direction: 'older' | 'newer' | 'latest' | TranscriptJump, automatic = false) {
    const jump = typeof direction === 'object' ? direction : null;
    const jumpFailure = jump?.search ? 'search.open_failed' : 'pins.jump_failed';
    const current = snapshotRef.current;
    const toLatest = direction === 'latest';
    const editTurnId = editRef.current?.turnId;
    const keepsCurrentEdit = toLatest || jump?.search?.edit === false;
    if (toLatest && current && !current.page.hasNewer) {
      reads.page?.controller.abort();
      scrollToLatest();
      return;
    }
    if (!current || datasetChanged() || (jump && current.id !== jump.chatId)
      || (reads.page && (!toLatest || reads.page.kind === 'latest')) || (editTurnId && !keepsCurrentEdit)) {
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
    parameters.set('knownDraftRevision', String(knownRevision(current.id)));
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
    const page = reads.beginPage(toLatest ? 'latest' : jump?.search ? 'search' : 'history');
    const { controller } = page;
    let conflict = false;
    setPageError('');
    try {
      let state = await api<StorySnapshot>(`/chats/${current.id}/story?${parameters}`, 'GET', undefined, controller.signal);
      // Notifications received during a page load may invalidate its captured revision.
      // Recheck that same revision before presenting a delayed page; stream-only
      // notifications remain compatible and reconcile the latest partial output.
      if (reads.refreshPending && direction !== 'latest') {
        state = await api<StorySnapshot>(`/chats/${current.id}/story?${parameters}`, 'GET', undefined, controller.signal);
      }
      const activeEdit = editRef.current;
      if (!reads.isCurrent(page) || datasetChanged() || selectedChat.current !== current.id || visibleView.current !== 'story'
        || (activeEdit && (!keepsCurrentEdit || activeEdit.turnId !== editTurnId))) {
        if (jump) throw new LocalizedError(msg(jumpFailure));
        return;
      }
      const focusedTurnId = focusedTurn()?.dataset.turnId;
      if (jump) {
        acceptJump(state, jump);
      } else if (document.querySelector('dialog[open]') || (!toLatest && focusedTurnId && !state.page.turns.some(turn => turn.id === focusedTurnId))) return;
      preservePosition(direction !== 'latest');
      if (direction === 'latest') scrollToLatest();
      publishStory(state);
    } catch (error) {
      if (reads.isCurrent(page)) {
        conflict = error instanceof ApiError && error.status === 409;
        if (error instanceof ApiError && error.status === 401) void refreshSession();
        if (!jump) setPageError(errorText(error, msg("app.cannot_load_this_part_of_the_story")));
      }
      if (jump) throw new LocalizedError(msg(jumpFailure));
    } finally {
      const deferred = reads.finishPage(page, conflict);
      if (deferred) void refresh(deferred.scope, deferred.resume);
    }
  }

  const loadVisiblePage = useEffectEvent((direction: 'older' | 'newer') => { void moveTranscript(direction, true); });
  useEffect(() => {
    const root = transcript.current;
    if (!root || view !== 'story' || !snapshot || editing || pageError) return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) {
        const direction = entry.target.getAttribute('data-history-direction');
        if (direction === 'older' || direction === 'newer') loadVisiblePage(direction);
      }
    }, { root, rootMargin: '160px 0px' });
    for (const sentinel of root.querySelectorAll('[data-history-direction]')) observer.observe(sentinel);
    return () => observer.disconnect();
  }, [view, snapshot?.id, snapshot?.page, editing, pageError, transcript]);

  return moveTranscript;
}
