import { useEffect, useState } from 'react';

export function usesAlt() {
  const { platform, userAgent } = navigator;
  return platform.startsWith('Win') || (platform.startsWith('Linux') && !/Android|CrOS/.test(userAgent));
}

export function actionShortcut(keys: string) {
  return (usesAlt() ? 'Alt+' : 'Control+') + keys;
}

export function actionShortcutProps(keys: string) {
  return {
    'aria-keyshortcuts': actionShortcut(keys),
    'data-shortcut-hint': keys.replace('Shift+', '⇧'),
  };
}

export function actionModifierHeld(event: KeyboardEvent) {
  return !event.metaKey && !event.isComposing && event.keyCode !== 229 && !event.getModifierState('AltGraph')
    && (usesAlt() ? event.altKey && !event.ctrlKey : event.ctrlKey && !event.altKey);
}

// The Story composer accepts commands while typing, except for native editing shortcuts.
// All other editable controls retain their keyboard behavior.
export function shortcutFocusScope(target: EventTarget | null) {
  if (target instanceof HTMLElement) {
    if (target.matches('textarea#turn-input')) return 'composer';
    if (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"], [role="combobox"]')) return '';
  }
  return 'page';
}

export function useShortcutHints(safariDock: boolean) {
  const [workspaceHints, setWorkspaceHints] = useState(false);
  useEffect(() => {
    let down = false;
    let shiftOnly = false;
    const root = document.documentElement;
    const sync = () => {
      const scope = shortcutFocusScope(document.activeElement);
      root.toggleAttribute('data-editor-action-hints', down && !scope);
      root.toggleAttribute('data-shift-hints', shiftOnly && Boolean(scope));
      if (down && scope) root.dataset.shortcutHints = scope;
      else delete root.dataset.shortcutHints;
    };
    const update = (event: KeyboardEvent) => {
      down = actionModifierHeld(event);
      shiftOnly = event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.isComposing && event.keyCode !== 229;
      sync();
      setWorkspaceHints(!event.altKey && !event.shiftKey && !event.isComposing && event.ctrlKey !== event.metaKey
        && (event.ctrlKey || !safariDock));
    };
    const clear = () => { down = false; shiftOnly = false; sync(); setWorkspaceHints(false); };
    window.addEventListener('keydown', update, true);
    window.addEventListener('keyup', update, true);
    // Native menus and drags can consume keyup without blurring the window.
    window.addEventListener('contextmenu', clear, true);
    window.addEventListener('dragstart', clear, true);
    window.addEventListener('blur', clear);
    document.addEventListener('visibilitychange', clear);
    document.addEventListener('focusin', sync);
    document.addEventListener('focusout', sync);
    return () => {
      clear();
      window.removeEventListener('keydown', update, true);
      window.removeEventListener('keyup', update, true);
      window.removeEventListener('contextmenu', clear, true);
      window.removeEventListener('dragstart', clear, true);
      window.removeEventListener('blur', clear);
      document.removeEventListener('visibilitychange', clear);
      document.removeEventListener('focusin', sync);
      document.removeEventListener('focusout', sync);
    };
  }, [safariDock]);
  return workspaceHints;
}
