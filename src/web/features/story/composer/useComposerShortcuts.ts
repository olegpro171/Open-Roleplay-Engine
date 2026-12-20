import type { ChatBehaviorStatus } from '../../../../shared/chat-behavior';
import type { StoryEditor } from './useStoryEditor';
import type { ComposerActions } from './useComposerActions';
import { compactChatDetailsOpen, useStoryCommands } from '../../../platform/input/story-shortcuts';
import { formatMessage, t } from '../../../localization/localization';
import { shortcutFocusScope } from '../../../platform/input/action-shortcuts';
import { isComposerSendKey, isMacKeyboard, isPhoneOrTablet, shortcutPopupOpen, workspaceShortcut } from '../../../platform/input/composer-shortcuts';
import { useCallback, useEffect, useEffectEvent, type KeyboardEvent } from 'react';

type Options = {
  storyShortcutActive: boolean;
  actions: ComposerActions;
  editor: StoryEditor;
  enterKeyBehavior: ChatBehaviorStatus['settings']['enterKeyBehavior'];
  busy: boolean;
  connectionWarning: boolean;
  notePending: boolean;
};

export function useComposerShortcuts({ storyShortcutActive, actions, editor, enterKeyBehavior, busy, connectionWarning, notePending }: Options) {
  const { composerEdit, composerForm } = editor;
  const {
    continuationTarget, continuationBlocked, guidanceSavePending, canImpersonate, requestImpersonation,
    canSubmit, canSaveEdit, send, cancelGenerationAvailable, cancelGeneration,
  } = actions;
  const mobileKeyboard = isPhoneOrTablet(navigator);
  const macKeyboard = isMacKeyboard(navigator);
  const isSendKey = useCallback((event: globalThis.KeyboardEvent) =>
    isComposerSendKey(event, enterKeyBehavior, mobileKeyboard, macKeyboard), [enterKeyBehavior, mobileKeyboard, macKeyboard]);
  const storySendShortcut = enterKeyBehavior === 'ctrl-enter' && !composerEdit && !continuationTarget;
  const sendTitle = connectionWarning ? t('composer_draft.offline') : notePending ? t('author_note.pending') : busy ? t('app.saving_changes')
    : continuationTarget
      ? formatMessage(continuationBlocked) || (enterKeyBehavior === 'ctrl-enter' ? t(macKeyboard ? 'continue.shortcut_mac' : 'continue.shortcut_ctrl')
        : enterKeyBehavior === 'enter' && !mobileKeyboard ? t('continue.shortcut_enter') : t('continue.action'))
      : enterKeyBehavior === 'ctrl-enter' ? t(macKeyboard ? 'chat_behavior.send_ctrl_mac' : 'chat_behavior.send_ctrl')
        : enterKeyBehavior === 'enter' && !mobileKeyboard ? t('chat_behavior.send_enter') : t('app.send');
  const saveEditTitle = guidanceSavePending ? t('author_note.pending') : enterKeyBehavior === 'ctrl-enter' ? t(macKeyboard ? 'chat_behavior.save_edit_ctrl_mac' : 'chat_behavior.save_edit_ctrl')
    : enterKeyBehavior === 'enter' && !mobileKeyboard ? t('chat_behavior.save_edit_enter') : t('app.save_edit');

  const handleImpersonateShortcut = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (!canImpersonate || !workspaceShortcut(event, 'KeyI')) return;
    const target = event.target;
    if (target instanceof HTMLElement && target !== composerForm.current?.elements.namedItem('turn-input')
      && (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"], [role="combobox"]'))) return;
    event.preventDefault();
    if (!event.repeat && !compactChatDetailsOpen()) requestImpersonation();
  });
  const handleStorySendShortcut = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || !storyShortcutActive || !storySendShortcut || !isSendKey(event)) return;
    if (!shortcutFocusScope(event.target) || shortcutPopupOpen() || compactChatDetailsOpen()) return;
    event.preventDefault();
    if (!event.repeat && canSubmit) void send();
  });
  useStoryCommands(storyShortcutActive, { cancel: cancelGenerationAvailable ? cancelGeneration : undefined }, 'turn');
  useEffect(() => {
    if (!storyShortcutActive) return;
    const focusOnTab = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey
        || event.isComposing || event.keyCode === 229) return;
      if (compactChatDetailsOpen() || shortcutPopupOpen()) return;
      const field = composerForm.current?.elements.namedItem('turn-input');
      if (!(field instanceof HTMLTextAreaElement)) return;
      event.preventDefault();
      field.focus({ preventScroll: true });
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      handleStorySendShortcut(event);
      handleImpersonateShortcut(event);
    };
    // Check for open popups before their own Tab handler can dismiss them.
    window.addEventListener('keydown', focusOnTab, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', focusOnTab, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [storyShortcutActive]);

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Escape') {
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || shortcutPopupOpen() || compactChatDetailsOpen()) return;
      event.preventDefault();
      event.currentTarget.blur();
      return;
    }
    // The Story handler owns modified Enter for sending. Continue and Save edit are composer actions.
    if (storySendShortcut) return;
    if (!isSendKey(event.nativeEvent)) return;
    event.preventDefault();
    if (!event.repeat && (composerEdit ? canSaveEdit : canSubmit)) event.currentTarget.form?.requestSubmit();
  }

  return { mobileKeyboard, macKeyboard, isSendKey, sendTitle, saveEditTitle, handleComposerKeyDown };
}

export type ComposerShortcuts = ReturnType<typeof useComposerShortcuts>;
