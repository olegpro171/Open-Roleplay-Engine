import type { StorySnapshot } from '../../shared/transcript';
import { type WorkspaceLibrary, hasPromptMarker } from '../../shared/library';
import type { WorkspaceSync } from './useWorkspaceSync';
import type { Navigation } from './useWorkspaceNavigation';
import type { ComposerActions } from '../features/story/composer/useComposerActions';
import { generationState } from '../features/story/generation/generation-state';
import type { BranchReads } from '../workspace/sync/retained-reads';
import { activeMemoryMode, requestInputLimit } from '../../shared/memory-mode';
import { formatMessage, t, message as msg } from '../localization/localization';
import { roleplayConnectionId } from '../../shared/chat-defaults';
import { useRequestPreview } from '../workspace/context/useRequestPreview';

type Options = {
  snapshot: StorySnapshot | null;
  library: WorkspaceLibrary | null;
  navigation: Navigation;
  branchReads: BranchReads;
  sync: Pick<WorkspaceSync, 'drafts' | 'usesComposerDraft'>;
  actions: ComposerActions;
};

// Story, Memory, Pins, Prompt peek and the Inspector must agree about which
// input is current. A retained estimate can still inform the sidebar while a
// new draft or a full request is being fetched.
export function useStoryPreview({ snapshot, library, navigation, branchReads, sync, actions }: Options) {
  const { tab, view, inspectorRequestId, inspectorView, peek } = navigation;
  const { drafts, usesComposerDraft } = sync;
  const { working, active, preparing, preparation } = generationState(snapshot);
  const { summariesEnabled, pending, nextInput, continuationTarget, continuationBlocked } = actions;
  const continuationPreview = !continuationBlocked && (!working || active?.kind === 'continuation') && !drafts.recovery
    ? continuationTarget?.id : undefined;
  const openingPreview = snapshot?.totalTurns === 0 && !working && !nextInput.trim() && !drafts.recovery
    && hasPromptMarker(snapshot.sources.prompt, 'messages');
  const preview = useRequestPreview(branchReads.estimates, snapshot, tab === 'settings' || preparing?.generationId ? '' : nextInput,
    view !== 'library' && view !== 'data' && view !== 'new-chat', tab === 'request' && (!inspectorRequestId || inspectorView === 'compare') || peek,
    tab === 'memory' || tab === 'settings' ? undefined
      : openingPreview ? { kind: 'opening' }
      : continuationPreview ? { kind: 'continuation', turnId: continuationPreview } : undefined);
  const currentRequest = snapshot?.connection && (tab !== 'settings' || preview.estimateCurrent) ? preview.estimate : null;
  // Label the measurement actually on screen, including a retained one
  // while the next edit is being counted.
  const allocations = currentRequest?.allocations;
  const extraInput: 'continuation' | 'opening' | 'draft' | null = allocations?.continuation !== undefined ? 'continuation'
    : allocations?.opening !== undefined ? 'opening' : allocations?.draft !== undefined ? 'draft' : null;
  const estimateTitle = t(extraInput === 'continuation' ? 'inspector.continuation'
    : extraInput === 'opening' ? 'inspector.opening' : extraInput === 'draft' ? 'inspector.with_draft'
    : tab === 'memory' || tab === 'settings' ? 'memory.saved_history' : 'app.current_request');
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
  // Wait for an estimate of the committed branch revision after preparation ends.
  const nextRequestEstimate = preparing || (preparation && !preview.estimateAtRevision) ? null : currentRequest;

  return {
    currentRequest, estimateTitle, extraInput, nextInput, inspectionCurrent, live: inspectionCurrent ? preview.request : null, liveError, retryLive, previewError,
    countingInput, inspectionError, sidebarBudget, sidebarLimit, nextRequestEstimate, pinsIncluded,
    inspectionBudgetWarning: inspectionBudgetWarning && msg(inspectionBudgetWarning),
    summariesEnabled, memoryStale: actions.memoryStale,
  };
}

export type StoryPreview = ReturnType<typeof useStoryPreview>;
