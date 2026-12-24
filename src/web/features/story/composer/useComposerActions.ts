import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { WorkspaceView } from '../../../workspace/navigation';
import type { WorkspaceCommands } from '../../../workspace/sync/useWorkspaceCommands';
import { type RefreshScope, type RefreshQueue, workspaceRefresh } from '../../../workspace/sync/refresh-queue';
import type { useChatDraft } from './useChatDraft';
import type { SessionAccess } from '../../../workspace/sync/useSession';
import type { StoryEditor } from './useStoryEditor';
import type { SuggestionDraft } from './useSuggestionDraft';
import { generationState } from '../generation/generation-state';
import type { useBranchSelection } from '../../../workspace/useBranchSelection';
import { impersonate } from './Impersonation';
import { errorText, message as msg } from '../../../localization/localization';
import { newId } from '../../../platform/uuid';
import { api, ApiError, datasetChanged } from '../../../platform/api';
import { canJoinPreparation } from '../../../../shared/context';
import { hasPromptMarker } from '../../../../shared/library';
import { trimBoundaryNewlines } from '../../../../shared/text';
import { transcriptInitialSize, type StorySnapshot } from '../../../../shared/transcript';
import { composerDraftSchema } from '../../../../shared/composer-draft';
import { continueResponse } from '../generation/continue-response';
import { stagedCommand } from '../../../workspace/sync/staged-command';
import { turnEditCommandSchema } from '../../../../shared/guidance';
import type { useAuthorNote } from '../useAuthorNote';

export type ComposerSync = {
  commands: WorkspaceCommands;
  drafts: ReturnType<typeof useChatDraft>;
  pendingDraftSend: RefObject<string | null>;
  forceLatest: RefObject<boolean>;
  refresh: (scope: RefreshScope) => Promise<void>;
  refreshQueue: RefreshQueue;
  showConfirmedStory: (state: StorySnapshot, latest: boolean) => void;
};

type Options = {
  editor: StoryEditor;
  suggestions: SuggestionDraft;
  sync: ComposerSync;
  authorNote: ReturnType<typeof useAuthorNote>;
  selection: ReturnType<typeof useBranchSelection>;
  access: SessionAccess;
  view: WorkspaceView;
  setPeek: (open: boolean) => void;
  scrollToLatest: () => void;
};

export function useComposerActions({ editor, suggestions, sync, authorNote, selection, access, view, setPeek, scrollToLatest }: Options) {
  const { snapshot, edit, composerEdit, editSaveInFlight, setEdit, setStoryBeforeCommand } = editor;
  const { draft, suggestion, hasSuggestionPanel, chosenSuggestion } = suggestions;
  const { commands, drafts, pendingDraftSend, forceLatest, refresh, refreshQueue, showConfirmedStory } = sync;
  const { busy, setBusy, setFailure, command } = commands;
  const { chatId, selectedChat } = selection;
  const { connectionWarning, dataChanged, refreshSession } = access;
  const { active, learning, preparing, working } = generationState(snapshot);
  const sendInFlight = useRef(false);
  const [awaitingSend, setAwaitingSend] = useState<{ chatId: string; showNotice: boolean } | null>(null);
  const scrollAfterSend = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (scrollAfterSend.current && view === 'story' && snapshot?.id === scrollAfterSend.current) scrollToLatest();
    scrollAfterSend.current = null;
  });

  const summariesEnabled = hasPromptMarker(snapshot?.sources.prompt, 'summary');
  const memoryNeedsReview = Boolean(snapshot?.memory.stale || snapshot?.memory.refusalBlocked);
  const memoryStale = summariesEnabled && memoryNeedsReview;
  const impersonateUsesSummary = snapshot?.sources.prompt?.blocks.some(block => block.marker === 'summary' && block.impersonate) ?? summariesEnabled;
  const impersonateMemoryStale = impersonateUsesSummary && memoryNeedsReview;
  const pending = snapshot?.latestTurn?.complete === false;
  const nextInput = chosenSuggestion?.text ?? draft;
  const hasDraft = Boolean(nextInput.trim());
  const continuationTarget = !hasSuggestionPanel && !drafts.unconfirmedSubmission && !hasDraft && snapshot?.latestTurn?.complete ? snapshot.latestTurn : null;
  const continuationBlocked = continuationTarget?.continuationBlocked;
  const composerReady = Boolean(snapshot?.connection && !connectionWarning && !busy && !active && !learning
    && !authorNote.pending && !dataChanged && drafts.ready && !drafts.recovery && !edit);
  const canStartAction = composerReady && !preparing;
  const canSendTurn = composerReady && !pending && !memoryStale
    && (!preparing || (!continuationTarget && canJoinPreparation(preparing)));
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
  const cancelGenerationAvailable = Boolean(active && snapshot?.id === chatId && !busy && !dataChanged);
  const cancelGeneration = useCallback(() => {
    if (active && cancelGenerationAvailable) void command(() => api(`/generations/${active.id}/cancel`, 'POST', {}));
  }, [active, cancelGenerationAvailable, command]);

  function requestImpersonation() {
    if (!snapshot || !canImpersonate || sendInFlight.current || authorNote.editor.getSnapshot().pending) return;
    void command(() => impersonate(snapshot.id, snapshot.revision, draft, suggestion));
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
      else void refresh(workspaceRefresh);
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

  return {
    summariesEnabled, memoryStale, impersonateMemoryStale, pending, nextInput, continuationTarget, continuationBlocked,
    canSubmit, canImpersonate, canWriteManual, canSaveEdit, canSendSuggestion, canGenerateOpening, automaticGuidanceEnabled,
    guidanceSavePending, awaitingSend, send, saveEdit, requestImpersonation, generateOpening, cancelGenerationAvailable, cancelGeneration,
  };
}

export type ComposerActions = ReturnType<typeof useComposerActions>;
