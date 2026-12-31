import { type RefObject, useMemo, useLayoutEffect, useRef, useState } from 'react';
import type { WorkspaceCommands } from '../../../workspace/sync/useWorkspaceCommands';
import { type RefreshScope, workspaceRefresh } from '../../../workspace/sync/refresh-queue';
import type { useChatDraft } from './useChatDraft';
import { BranchReads, SuggestionReads } from '../../../workspace/sync/retained-reads';
import type { SendableSuggestion } from './Impersonation';
import { errorText } from '../../../localization/localization';
import { datasetChanged } from '../../../platform/api';
import type { StorySnapshot, StorySuggestion } from '../../../../shared/transcript';
import { focusComposerAtEnd } from '../../../ui/text/ChatTextarea';
import { beginTextReplacement } from '../../../platform/input/text-undo';

type Options = {
  chatId: string | null;
  selectedChat: RefObject<string | null>;
  snapshot: StorySnapshot | null;
  composerForm: RefObject<HTMLFormElement | null>;
  drafts: ReturnType<typeof useChatDraft>;
  branchReads: BranchReads;
  commands: WorkspaceCommands;
  refresh: (scope: RefreshScope) => Promise<void>;
};

export function useSuggestionDraft({ chatId, selectedChat, snapshot, composerForm, drafts, branchReads, commands, refresh }: Options) {
  const { busy, setBusy, setFailure } = commands;
  const [sendableSuggestion, setSendableSuggestion] = useState<SendableSuggestion | null>(null);
  const [applyingSuggestion, setApplyingSuggestion] = useState<{ chatId: string; attempt: StorySuggestion; draft: string; localEditId: string } | null>(null);
  const [appliedSuggestionId, setAppliedSuggestionId] = useState<string>();
  const savingSuggestion = applyingSuggestion?.chatId === chatId ? applyingSuggestion : null;
  // Draft and Story notifications can arrive in either order before the PUT returns.
  // Keep the previous display through acknowledgement, unless the player types a newer edit.
  const draft = savingSuggestion && savingSuggestion.localEditId === drafts.localEditId ? savingSuggestion.draft : drafts.text;
  const suggestion = savingSuggestion?.attempt ?? (snapshot?.suggestion?.id === appliedSuggestionId ? undefined : snapshot?.suggestion);
  const suggestionReads = useMemo(() => new SuggestionReads(), [branchReads, suggestion?.sessionId]);
  // Inspector unmounts the panel but still previews the selected input. Release
  // it with the branch's suggestion session, alongside its saved versions.
  useLayoutEffect(() => () => setSendableSuggestion(null), [suggestionReads]);
  const hasSuggestionPanel = Boolean(suggestion?.sessionId);
  const chosenSuggestion = hasSuggestionPanel && sendableSuggestion?.chatId === snapshot?.id
    && sendableSuggestion?.attemptId === suggestion?.id ? sendableSuggestion : null;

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

  return { draft, suggestion, hasSuggestionPanel, chosenSuggestion, suggestionReads, editSuggestion, setSendableSuggestion };
}

export type SuggestionDraft = ReturnType<typeof useSuggestionDraft>;
