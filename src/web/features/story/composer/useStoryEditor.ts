import type { WorkspaceView, ChatTool } from '../../../workspace/navigation';
import type { TurnHit } from '../transcript/useTranscriptPaging';
import { popupInput } from '../../../platform/input/popup-input';
import { isPhoneOrTablet } from '../../../platform/input/composer-shortcuts';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { StorySnapshot, TranscriptTurn } from '../../../../shared/transcript';
import { focusComposerAtEnd, focusSearchRange, readComposerPosition, restoreComposerPosition } from '../../../ui/text/ChatTextarea';

export type Edit = { turnId: string; part: 'user' | 'assistant'; original: string; text: string; revision: number; partRevision: number; skipGuidance: boolean };

// An edit and the next-turn draft share one field. Keep both across tool
// navigation and retain the matching Story window until a command settles.
export function useStoryEditor(chatId: string | null, liveStory: StorySnapshot | null, view: WorkspaceView, setTab: (tool: ChatTool) => void) {
  const [storyBeforeCommand, setStoryBeforeCommand] = useState<StorySnapshot | null>(null);
  // Keep the edit or submitted draft paired with its original transcript until confirmation.
  const snapshot = view === 'story' && liveStory?.id === chatId && storyBeforeCommand?.id === chatId
    ? storyBeforeCommand : liveStory;
  const [edit, setEdit] = useState<Edit | null>(null);
  const editRef = useRef(edit);
  editRef.current = edit;
  const recoveredEdit = edit && snapshot && snapshot.existingEditTurnId !== edit.turnId
    && !snapshot.page.turns.some(turn => turn.id === edit.turnId) ? edit : null;
  const composerEdit = recoveredEdit ? null : edit;
  const composerForm = useRef<HTMLFormElement>(null);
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
  const editMatch = useRef<TurnHit | null>(null);
  const toolComposerPosition = useRef<{ chatId: string; position: ReturnType<typeof readComposerPosition> } | null>(null);
  function openStoryTool(tool: ChatTool) {
    const field = composerForm.current?.elements.namedItem('turn-input');
    toolComposerPosition.current = chatId && field instanceof HTMLTextAreaElement
      ? { chatId, position: readComposerPosition(field) } : null;
    setTab(tool);
  }
  const cancelEdit = useCallback(() => {
    if (!editSaveInFlight.current) setEdit(null);
  }, []);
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
  const beginTurnEdit = useCallback((story: StorySnapshot, turn: TranscriptTurn, part: 'user' | 'assistant', match?: TurnHit) => {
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
    setEdit({ turnId: turn.id, part, original: text, text, revision: story.revision, partRevision: turn[part].revision, skipGuidance: false });
    // Mobile WebKit opens the native keyboard when focus is part of the tap.
    field?.focus({ preventScroll: true });
  }, []);

  return {
    snapshot, setStoryBeforeCommand, edit, setEdit, editRef, composerEdit, recoveredEdit, composerForm,
    beginTurnEdit, cancelEdit, editSaveInFlight, openStoryTool, observeEditHeader,
  };
}

export type StoryEditor = ReturnType<typeof useStoryEditor>;
