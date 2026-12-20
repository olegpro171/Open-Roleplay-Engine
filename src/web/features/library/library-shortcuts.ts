import { useEffect, type RefObject } from 'react';
import { actionModifierHeld, actionShortcut, shortcutFocusScope } from '../../platform/input/action-shortcuts';
import type { LibraryKind } from '../../../shared/library';

export const sectionKeys = {
  chats: 'C', characters: 'H', personas: 'P', lorebooks: 'L',
  prompts: 'R', connections: 'O', contexts: 'M',
} as const satisfies Record<LibraryKind | 'chats', string>;

export function cardShortcutProps(index?: number) {
  if (index === undefined || index >= 10) return {};
  const digit = (index + 1) % 10;
  const keys = 'Shift+' + digit;
  return { 'aria-keyshortcuts': actionShortcut(keys) + ' ' + keys, 'data-card-hint': '⇧' + digit };
}

const libraryPopup = 'dialog[open], [role="menu"], [role="listbox"], .tag-filter-panel';

export function useLibraryShortcuts(root: RefObject<HTMLElement | null>, editing: boolean) {
  useEffect(() => {
    function activate(event: KeyboardEvent, button: HTMLButtonElement | null | undefined) {
      if (!button) return;
      event.preventDefault();
      if (!event.repeat && !button.disabled) button.click();
    }

    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (editing && event.key === 'Escape' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
        if (!document.querySelector(libraryPopup)) {
          activate(event, root.current?.querySelector<HTMLButtonElement>('button[aria-keyshortcuts="Escape"]'));
        }
        return;
      }
      if (!shortcutFocusScope(event.target)) return;
      const withModifier = actionModifierHeld(event);
      let keys: string;
      if (!editing && event.shiftKey && /^Digit[0-9]$/.test(event.code)) {
        if (!withModifier && (event.ctrlKey || event.altKey || event.metaKey || event.getModifierState('AltGraph'))) return;
        keys = 'Shift+' + event.code.slice(5);
      } else if (!event.shiftKey && withModifier && /^Key[A-Z]$/.test(event.code)) {
        keys = event.code.slice(3);
      } else return;
      if (document.querySelector(libraryPopup) || (!editing && root.current?.querySelector('.character-import-review, .lore-import-review'))) return;
      const shortcut = withModifier ? actionShortcut(keys) : keys;
      const selector = editing ? '.library-tabs button' : 'button';
      const button = root.current?.querySelector<HTMLButtonElement>(`${selector}:enabled[aria-keyshortcuts~="${shortcut}"]`);
      if (editing || button?.getAttribute('aria-pressed') !== 'true') activate(event, button);
    }
    window.addEventListener('keydown', keydown);
    return () => {
      window.removeEventListener('keydown', keydown);
    };
  }, [root, editing]);
}
