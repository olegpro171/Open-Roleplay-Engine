import { type RefObject, useCallback, useEffect, useLayoutEffect, useState } from 'react';
import type { SessionAccess } from '../workspace/sync/useSession';
import type { WorkspaceSnapshots } from '../workspace/sync/useWorkspaceSnapshots';
import type { Navigation } from './useWorkspaceNavigation';
import type { WorkspaceSync } from './useWorkspaceSync';
import { useTranscriptPaging, type TurnHit, type TranscriptJump } from '../features/story/transcript/useTranscriptPaging';
import type { useBranchSelection } from '../workspace/useBranchSelection';
import type { BranchSearchHit } from '../../shared/branch-search';
import { LocalizedError, message as msg } from '../localization/localization';
import { datasetChanged } from '../platform/api';
import type { SummarySearchTarget } from '../features/memory/SummaryInspection';
import type { StorySnapshot, TranscriptTurn } from '../../shared/transcript';
import type { useTranscriptScroll } from '../features/story/transcript/useTranscriptScroll';

type Options = {
  access: SessionAccess;
  selection: ReturnType<typeof useBranchSelection>;
  navigation: Navigation;
  snapshots: WorkspaceSnapshots;
  sync: WorkspaceSync;
  snapshot: StorySnapshot | null;
  scroll: ReturnType<typeof useTranscriptScroll>;
  editing: boolean;
  editRef: RefObject<{ turnId: string } | null>;
  memoryReady: boolean;
  openStoryTool: (tool: 'memory') => void;
  beginTurnEdit: (story: StorySnapshot, turn: TranscriptTurn, part: 'user' | 'assistant', match?: TurnHit) => void;
};

// Search and pinned turns share one jump lifecycle. A summary jump waits for
// the requested Memory revision before handing the selection to its editor.
export function useStoryLocations({
  access, selection, navigation, snapshots, sync, snapshot, scroll, editing, editRef, memoryReady, openStoryTool, beginTurnEdit,
}: Options) {
  const { session, dataChanged } = access;
  const { view, visibleView, setTab } = navigation;
  const { selectedChat } = selection;
  const { reads } = snapshots;
  const { jumpToTurn } = scroll;
  const [pinnedChat, setPinnedChat] = useState<string | null>(null);
  const [searchChat, setSearchChat] = useState<string | null>(null);
  const [summaryTarget, setSummaryTarget] = useState<SummarySearchTarget | null>(null);
  const [locatedTurn, setLocatedTurn] = useState<TurnHit | null>(null);
  const [jumpTarget, setJumpTarget] = useState<TranscriptJump | null>(null);
  useEffect(() => {
    if (view !== 'memory') setSummaryTarget(null);
    if (view !== 'story' || dataChanged || !session?.authenticated) {
      setSearchChat(null);
      setLocatedTurn(null);
    }
  }, [view, dataChanged, session?.authenticated]);
  useLayoutEffect(() => {
    if (summaryTarget && view === 'memory' && memoryReady) setSummaryTarget(null);
  }, [summaryTarget, view, memoryReady]);
  useLayoutEffect(() => {
    if (!jumpTarget) return;
    if (snapshot?.id === jumpTarget.chatId && view === 'story') jumpToTurn(jumpTarget.turnId, jumpTarget.search && !jumpTarget.search.edit);
    setJumpTarget(null);
  }, [jumpTarget, snapshot?.id, view, jumpToTurn]);

  function acceptJump(state: StorySnapshot, jump: TranscriptJump) {
    const jumpFailure = jump.search ? 'search.open_failed' : 'pins.jump_failed';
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
  }

  const moveTranscript = useTranscriptPaging({
    snapshots, selection, access, snapshot, scroll, view, visibleView, editing, editRef,
    pageError: sync.pageError, setPageError: sync.setPageError, knownRevision: sync.drafts.knownRevision,
    refresh: sync.refresh, publishStory: sync.publishStory, acceptJump,
  });

  const editTurn = useCallback((story: StorySnapshot, turn: TranscriptTurn, part: 'user' | 'assistant') => {
    setLocatedTurn(null);
    beginTurnEdit(story, turn, part);
  }, [beginTurnEdit]);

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
    if (reads.page?.kind === 'search') reads.page.controller.abort();
    setSearchChat(null);
  }
  function clear() {
    setPinnedChat(null);
    setSearchChat(null);
    setSummaryTarget(null);
    setLocatedTurn(null);
    setJumpTarget(null);
  }
  return {
    moveTranscript, jumpTarget, locatedTurn, summaryTarget, openPins, openSearchResult, closeSearch, clear,
    searching: searchChat === snapshot?.id, showingPins: pinnedChat === snapshot?.id,
    openSearch: () => { if (snapshot) setSearchChat(snapshot.id); },
    closePins: () => setPinnedChat(null), editTurn,
  };
}
