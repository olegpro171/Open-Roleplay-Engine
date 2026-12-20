import { actionModifierHeld, actionShortcutProps, shortcutFocusScope, usesAlt } from './action-shortcuts';
import { isMacKeyboard } from './composer-shortcuts';
import { useEffect, useEffectEvent } from 'react';

// Each pair is the physical key for the Control and Alt layouts, respectively.
const bindings = {
  close: ['Shift+X', 'C'], settings: ['S', 'S'], memory: ['M', 'M'], search: ['F', 'F'],
  branches: ['B', 'B'], pins: ['P', 'P'], guidance: ['G', 'G'], inspector: ['Shift+I', 'I'],
  cancel: ['X', 'X'], regenerate: ['R', 'R'], guided: ['Shift+R', 'T'], input: ['E', 'W'],
  response: ['Shift+E', 'A'], remove: ['Shift+D', 'Shift+D'],
} as const;

export type StoryAction = keyof typeof bindings;
type Commands = Partial<Record<StoryAction, (() => void) | undefined>>;

const composerEditingKeys = new Set<string>(['E', 'B', 'P', 'M', 'F']);

function reservedInComposer(keys: string) {
  return !usesAlt() && (composerEditingKeys.has(keys) || (keys === 'X' && !isMacKeyboard(navigator)));
}

export function storyShortcutProps(action?: StoryAction) {
  if (!action) return {};
  const alt = usesAlt();
  const keys = bindings[action][alt ? 1 : 0];
  return {
    ...actionShortcutProps(keys),
    'data-text-editing-key': reservedInComposer(keys) ? true : undefined,
  };
}

export function compactChatDetailsOpen() {
  return document.querySelector('.chat-details.expanded') !== null;
}

export function useStoryCommands(active: boolean, commands: Commands, scope: 'details' | 'turn') {
  const handle = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || !event.code.startsWith('Key') || !actionModifierHeld(event)) return;
    const key = (event.shiftKey ? 'Shift+' : '') + event.code.slice(3);
    const focus = shortcutFocusScope(event.target);
    if (!focus || (focus === 'composer' && reservedInComposer(key))) return;
    if (document.querySelector('dialog[open], [role="listbox"]')) return;
    const menu = document.querySelector('[role="menu"]');
    if (!menu && scope === 'turn' && compactChatDetailsOpen()) return;
    for (const action of Object.keys(commands) as StoryAction[]) {
      const run = commands[action];
      if (!run || bindings[action][usesAlt() ? 1 : 0] !== key) continue;
      // An open menu owns its input. Its own enabled item can still use its shortcut.
      const item = menu?.querySelector<HTMLButtonElement>(`button:not(:disabled)[aria-keyshortcuts="${actionShortcutProps(key)['aria-keyshortcuts']}"]`);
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
