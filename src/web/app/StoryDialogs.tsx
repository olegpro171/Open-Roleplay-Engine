import type { StorySnapshot } from '../../shared/transcript';
import { type WorkspaceLibrary, hasPromptMarker } from '../../shared/library';
import type { WorkspaceSync } from './useWorkspaceSync';
import type { Navigation } from './useWorkspaceNavigation';
import type { WorkspaceTab } from '../workspace/navigation';
import type { StoryPreview } from './useStoryPreview';
import { generationState } from '../features/story/generation/generation-state';
import type { useStoryLocations } from './useStoryLocations';
import { PinnedTurns } from '../features/story/PinnedTurns';
import { BranchSearch } from '../features/search/BranchSearch';
import { ChatBranches } from '../features/story/ChatBranches';
import { chatGroupId } from '../workspace/chat-selection';
import { useEffect, useState } from 'react';
import { t } from '../localization/localization';
import { api } from '../platform/api';
import { PromptPeek } from '../workspace/context/PromptPeek';
import { ManualTurnDialog, type ManualTarget } from '../features/story/composer/ManualTurnDialog';
import type { useAuthorNote } from '../features/story/useAuthorNote';
import { AuthorNoteDialog } from '../features/story/AuthorNote';

export function useStoryDialogs(chatId: string | null, tab: WorkspaceTab) {
  const [branchDialog, setBranchDialog] = useState<{ through?: { id: string; ordinal: number } } | null>(null);
  const [manualTarget, setManualTarget] = useState<ManualTarget | null>(null);
  const [guidance, setGuidance] = useState<{ version: number | null } | null>(null);
  useEffect(() => {
    setGuidance(null);
    setBranchDialog(null);
    setManualTarget(null);
  }, [chatId, tab]);

  return {
    branchDialog, setBranchDialog, manualTarget, setManualTarget, guidance,
    openGuidance: (version: number | null) => setGuidance({ version }),
    closeGuidance: () => setGuidance(null),
  };
}

export type StoryDialogState = ReturnType<typeof useStoryDialogs>;

type Props = {
  snapshot: StorySnapshot | null;
  chatId: string | null;
  library: WorkspaceLibrary;
  navigation: Navigation;
  dialogs: StoryDialogState;
  locations: ReturnType<typeof useStoryLocations>;
  sync: WorkspaceSync;
  inspection: StoryPreview;
  authorNote: ReturnType<typeof useAuthorNote>;
  dataChanged: boolean;
  editing: boolean;
  canWriteManual: boolean;
  openChat: (id: string) => void;
};

export function StoryDialogs({
  snapshot, chatId, library, navigation, dialogs, locations, sync, inspection, authorNote,
  dataChanged, editing, canWriteManual, openChat,
}: Props) {
  const { tab, view, peek, setPeek } = navigation;
  const { branchDialog, setBranchDialog, manualTarget, setManualTarget, guidance, closeGuidance } = dialogs;
  const { moveTranscript, openSearchResult, closeSearch } = locations;
  const { refresh, commands: { busy, branchCommand } } = sync;
  const { working, preparing, learning } = generationState(snapshot);
  const [createdBranch, setCreatedBranch] = useState<string | null>(null);
  const branchReady = createdBranch !== null && snapshot?.id === createdBranch;
  useEffect(() => {
    if (!createdBranch) return;
    if (tab !== 'story' || chatId !== createdBranch) {
      setCreatedBranch(null);
      return;
    }
    // Start the notice only once the new transcript is actually visible.
    if (!branchReady) return;
    const timer = window.setTimeout(() => setCreatedBranch(null), 3500);
    return () => window.clearTimeout(timer);
  }, [createdBranch, chatId, tab, branchReady]);
  const activeBranch = branchDialog && library.chats.find(branch => branch.id === snapshot?.id);
  const chatBranches = activeBranch ? library.chats.filter(branch => chatGroupId(branch) === chatGroupId(activeBranch)) : [];

  return <>
    {branchReady && view === 'story' && chatId === createdBranch && <div role="status" className="branch-notice">
      {t('branches.selected', { name: snapshot.branchName ?? t('branches.main') })}
    </div>}
    {manualTarget && manualTarget.chatId === chatId && view === 'story' &&
      <ManualTurnDialog target={manualTarget} disabled={!canWriteManual} save={branchCommand} close={() => setManualTarget(null)} />}
    {branchDialog && activeBranch?.id === chatId && tab === 'story' && <ChatBranches key={activeBranch.id} current={{ ...activeBranch, revision: snapshot?.revision ?? activeBranch.revision }}
      branches={chatBranches} fork={branchDialog.through} locked={authorNote.pending} close={() => setBranchDialog(null)}
      open={openChat} created={id => { setCreatedBranch(id); openChat(id); }} refresh={refresh} />}
    {snapshot && locations.searching && view === 'story' && !dataChanged && <BranchSearch key={snapshot.id} branch={snapshot.id}
      revision={snapshot.revision} locked={working || busy || editing || snapshot.memory.awaitingReview} close={closeSearch}
      refresh={() => refresh({ story: true })} openResult={openSearchResult} />}
    {snapshot && locations.showingPins && tab === 'story' && <PinnedTurns key={snapshot.id} branch={snapshot.id}
      revision={snapshot.revision} estimate={inspection.currentRequest} estimateCurrent={inspection.inspectionCurrent}
      estimateError={inspection.liveError} retryEstimate={inspection.retryLive} locked={working || busy || dataChanged || snapshot.memory.awaitingReview}
      close={locations.closePins} refresh={refresh}
      jump={(turnId, revision) => moveTranscript({ chatId: snapshot.id, turnId, revision })} />}
    {peek && <PromptPeek stale={inspection.memoryStale} request={inspection.live} error={inspection.previewError} retry={inspection.retryLive} close={() => setPeek(false)} />}
    {guidance && tab === 'story' && snapshot && authorNote.draft && <AuthorNoteDialog key={snapshot.id} note={authorNote.draft} editor={authorNote.editor}
      chat={snapshot.id} revision={snapshot.revision} viewVersion={guidance.version} pending={authorNote.pending} learning={learning}
      restore={version => branchCommand(snapshot.id, () => api(`/chats/${snapshot.id}/guidance/versions/${version}/restore`, 'POST', { revision: snapshot.revision }))}
      locked={working || busy || dataChanged} preparing={Boolean(preparing)} missingMessages={!hasPromptMarker(snapshot.sources.prompt, 'messages')}
      saving={authorNote.saving} error={authorNote.error} storageError={authorNote.storageError} close={closeGuidance} />}
  </>;
}
