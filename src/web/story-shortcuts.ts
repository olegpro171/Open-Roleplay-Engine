import { isMacKeyboard } from './composer-shortcuts';
import { useEffect, useEffectEvent, useState } from 'react';

// Each pair is the physical key on Mac and Windows respectively.
const bindings = {
  close: ['Shift+X', 'C'], settings: ['S', 'S'], memory: ['M', 'M'],
  branches: ['B', 'B'], pins: ['P', 'P'], guidance: ['G', 'G'], inspector: ['Shift+I', 'I'],
  cancel: ['X', 'X'], regenerate: ['R', 'R'], guided: ['Shift+R', 'T'], input: ['E', 'W'],
  response: ['Shift+E', 'A'], remove: ['Shift+D', 'Shift+D'],
} as const;

export type StoryAction = keyof typeof bindings;
type Commands = Partial<Record<StoryAction, (() => void) | undefined>>;

function usesAlt() {
  return navigator.platform.startsWith('Win');
}

const composerEditingKeys = new Set<string>(['E', 'B', 'P', 'M']);

function reservedInComposer(keys: string) {
  return !usesAlt() && (composerEditingKeys.has(keys) || (keys === 'X' && !isMacKeyboard(navigator)));
}

export function storyShortcutProps(action?: StoryAction) {
  if (!action) return {};
  const alt = usesAlt();
  const keys = bindings[action][alt ? 1 : 0];
  return {
    'aria-keyshortcuts': (alt ? 'Alt+' : 'Control+') + keys,
    'data-text-editing-key': reservedInComposer(keys) ? true : undefined,
    'data-story-hint': keys.replace('Shift+', '⇧'),
  };
}

function held(event: KeyboardEvent) {
  return !event.metaKey && !event.isComposing && event.keyCode !== 229 && !event.getModifierState('AltGraph')
    && (usesAlt() ? event.altKey && !event.ctrlKey : event.ctrlKey && !event.altKey);
}

// The Story composer accepts commands while typing, except for native editing shortcuts.
// All other editable controls retain their keyboard behavior.
function focusScope(target: EventTarget | null) {
  if (target instanceof HTMLElement) {
    if (target.matches('textarea#turn-input')) return 'composer';
    if (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"], [role="combobox"]')) return '';
  }
  return 'story';
}

export function useShortcutHints(safariDock: boolean) {
  const [workspaceHints, setWorkspaceHints] = useState(false);
  useEffect(() => {
    let down = false;
    const root = document.documentElement;
    const sync = () => {
      const scope = down && focusScope(document.activeElement);
      if (scope) root.dataset.storyHints = scope;
      else delete root.dataset.storyHints;
    };
    const update = (event: KeyboardEvent) => {
      down = held(event);
      sync();
      setWorkspaceHints(!event.altKey && !event.shiftKey && !event.isComposing && event.ctrlKey !== event.metaKey
        && (event.ctrlKey || !safariDock));
    };
    const clear = () => { down = false; sync(); setWorkspaceHints(false); };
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

export function compactChatDetailsOpen() {
  return document.querySelector('.chat-details.expanded') !== null;
}

export function useStoryCommands(active: boolean, commands: Commands, scope: 'details' | 'turn') {
  const handle = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || !event.code.startsWith('Key') || !held(event)) return;
    const key = (event.shiftKey ? 'Shift+' : '') + event.code.slice(3);
    const focus = focusScope(event.target);
    if (!focus || (focus === 'composer' && reservedInComposer(key))) return;
    if (document.querySelector('dialog[open], [role="listbox"]')) return;
    const menu = document.querySelector('[role="menu"]');
    if (!menu && scope === 'turn' && compactChatDetailsOpen()) return;
    for (const action of Object.keys(commands) as StoryAction[]) {
      const run = commands[action];
      if (!run || bindings[action][usesAlt() ? 1 : 0] !== key) continue;
      // An open menu owns its input. Its own enabled item can still use its shortcut.
      const item = menu?.querySelector<HTMLButtonElement>(`button:not(:disabled)[aria-keyshortcuts="${storyShortcutProps(action)['aria-keyshortcuts']}"]`);
      if (menu && !item) return;
      event.preventDefault();
      if (!event.repeat) {
        if (item) item.click();
        else run();
      }
      return;
    }
  });
  useEffect(() => {
    if (!active) return;
    const keydown = (event: KeyboardEvent) => handle(event);
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [active]);
}
