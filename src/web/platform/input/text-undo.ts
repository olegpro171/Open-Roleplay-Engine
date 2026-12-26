type TextField = HTMLInputElement | HTMLTextAreaElement;
type TextState = {
  value: string;
  start: number;
  end: number;
  direction: TextField['selectionDirection'];
};
type Edit = { before: TextState; after: TextState };
type EditKind = 'typing' | 'backward' | 'forward' | 'composition';
type History = {
  current: TextState;
  beforeInput?: { event: InputEvent; state: TextState };
  compositionStart?: TextState;
  group?: { kind: EditKind; time: number };
  nativeCommand?: { command: Command; remaining: number; applied: boolean };
  undo: Edit[];
  redo: Edit[];
};
type Command = 'undo' | 'redo';

const histories = new WeakMap<TextField, History>();
const groupDelay = 500; // Matches the default history interval in ORE's CodeMirror editors.
const maxGroups = 100;
const maxHistoryCharacters = 4_000_000;

function editableField(target: EventTarget | null): TextField | undefined {
  if (!(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) || target.readOnly || target.matches(':disabled')) return;
  // Keep credentials in the browser's native editor, including a revealed owner password.
  if (target instanceof HTMLInputElement && (!['text', 'search', 'url', 'tel'].includes(target.type)
    || /\b(?:new|current)-password\b/.test(target.autocomplete))) return;
  return target;
}

function read(field: TextField): TextState {
  return { value: field.value, start: field.selectionStart ?? 0, end: field.selectionEnd ?? 0, direction: field.selectionDirection };
}

/** A reused control can point at a different document with exactly the same text. */
export function resetTextUndo(field: TextField): History {
  const history: History = { current: read(field), undo: [], redo: [] };
  histories.set(field, history);
  return history;
}

function historyFor(field: TextField): History {
  const history = histories.get(field);
  // An untracked value change, such as loading a draft, starts a fresh history.
  return history?.current.value === field.value ? history : resetTextUndo(field);
}

/** Commit in the layout effect after React updates the field, before focus checks its history. */
export function beginTextReplacement(field: TextField) {
  const history = historyFor(field);
  const before = read(field);
  return () => {
    // The same field may have been reused for a different document while saving.
    if (histories.get(field) !== history) return;
    history.current = read(field);
    record(history, before, history.current);
  };
}

function kindOf(inputType: string, before: TextState): EditKind | undefined {
  if (inputType === 'insertText') return 'typing';
  if (inputType === 'insertCompositionText' || inputType === 'insertFromComposition') return 'composition';
  if (before.start !== before.end) return;
  if (inputType === 'deleteContentBackward') return 'backward';
  if (inputType === 'deleteContentForward') return 'forward';
}

function record(history: History, before: TextState, after: TextState, kind?: EditKind, repeat = false) {
  if (before.value === after.value) return;
  const time = performance.now();
  const previous = history.undo.at(-1);
  const group = history.group;
  if (kind && group?.kind === kind && previous && (kind === 'composition'
    || ((repeat || time - group.time <= groupDelay) && before.start === previous.after.start && before.end === previous.after.end))) {
    previous.after = after;
    if (previous.before.value === after.value) history.undo.pop();
  } else {
    history.undo.push({ before, after });
  }
  history.redo.length = 0;
  history.group = kind ? { kind, time } : undefined;

  // Keep at least the latest edit available even for a very large field.
  let characters = 0;
  for (let index = history.undo.length - 1; index >= 0; index--) {
    const edit = history.undo[index];
    characters += edit.before.value.length + edit.after.value.length;
    if (index < history.undo.length - 1 && (characters > maxHistoryCharacters || history.undo.length - index > maxGroups)) {
      history.undo.splice(0, index + 1);
      break;
    }
  }
}

function restore(field: TextField, { value, start, end, direction }: TextState) {
  // setRangeText leaves React's value tracking to the input event, just like native edits.
  if (field.value !== value) field.setRangeText(value, 0, field.value.length);
  field.setSelectionRange(start, end, direction ?? 'none');
}

function apply(field: TextField, history: History, command: Command): boolean {
  history.beforeInput = undefined;
  history.group = undefined;
  const edit = history[command].pop();
  if (edit) {
    history[command === 'undo' ? 'redo' : 'undo'].push(edit);
    history.current = command === 'undo' ? edit.before : edit.after;
  }
  restore(field, history.current);
  return Boolean(edit);
}

export function historyCommand(inputType: string): Command | undefined {
  if (inputType === 'historyUndo') return 'undo';
  if (inputType === 'historyRedo') return 'redo';
}

function shortcut(event: KeyboardEvent): Command | undefined {
  if (event.altKey || event.ctrlKey === event.metaKey) return;
  const key = event.key.toLowerCase();
  // On non-Latin layouts the modifier can leave the localized character in event.key.
  const matchesKey = (letter: string, code: string) => key === letter || (/[^\x00-\x7f]/.test(key) && event.code === code);
  if (matchesKey('z', 'KeyZ')) return event.shiftKey ? 'redo' : 'undo';
  if (matchesKey('y', 'KeyY') && event.ctrlKey && !event.shiftKey && !navigator.platform.startsWith('Mac')) return 'redo';
}

/** Delegate native text controls. CodeMirror owns history inside its own editors. */
export function trackTextUndo() {
  let repeatDelete: TextField | undefined;
  let focused: WeakRef<TextField> | undefined;
  const observer = new MutationObserver(() => {
    const field = editableField(document.activeElement);
    if (field) historyFor(field);
  });
  document.addEventListener('focusin', event => {
    observer.disconnect();
    const field = editableField(event.target);
    focused = field ? new WeakRef(field) : undefined;
    if (!field) return;
    historyFor(field);
    // Controlled React fields also reflect their value in the input attribute or textarea text.
    observer.observe(field, { attributeFilter: ['value'], characterData: true, childList: true, subtree: true });
  }, true);
  document.addEventListener('focusout', event => {
    observer.disconnect();
    if (focused?.deref() === event.target) focused = undefined;
    const field = editableField(event.target);
    const history = field && histories.get(field);
    if (!history) return;
    history.group = undefined;
    history.beforeInput = undefined;
    repeatDelete = undefined;
  }, true);
  document.addEventListener('pointerdown', event => {
    const field = editableField(event.target);
    if (field) historyFor(field).group = undefined;
  }, true);
  document.addEventListener('keydown', event => {
    const field = editableField(event.target);
    repeatDelete = event.repeat && (event.key === 'Backspace' || event.key === 'Delete') ? field : undefined;
    if (!field || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const history = historyFor(field);
    if (history.compositionStart) return;
    if (/^(?:Arrow|Home$|End$|PageUp$|PageDown$)/.test(event.key)) history.group = undefined;
    history.current = read(field);
    history.beforeInput = undefined;
    const command = shortcut(event);
    if (!command) return;
    event.preventDefault();
    if (apply(field, history, command)) {
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: command === 'undo' ? 'historyUndo' : 'historyRedo' }));
    }
  }, true);
  document.addEventListener('keyup', () => { repeatDelete = undefined; }, true);
  document.addEventListener('compositionstart', event => {
    const field = event.isTrusted && editableField(event.target);
    if (!field) return;
    const history = historyFor(field);
    history.group = undefined;
    history.compositionStart = read(field);
  }, true);
  document.addEventListener('compositionend', event => {
    const field = editableField(event.target);
    if (!field) return;
    const history = histories.get(field);
    const before = history?.compositionStart;
    if (!history || !before) return;
    history.compositionStart = undefined;
    history.beforeInput = undefined;
    history.current = read(field);
    record(history, before, history.current, 'composition');
  }, true);
  document.addEventListener('beforeinput', event => {
    const field = event.isTrusted && editableField(event.target);
    if (!field) return;
    const command = historyCommand(event.inputType);
    if (command && field !== (focused?.deref() ?? document.activeElement)) {
      // WebKit can include edits to other controls in the same native command.
      event.preventDefault();
      return;
    }
    const pending = histories.get(field)?.nativeCommand;
    if (command && pending?.command === command && !pending.applied) {
      // WebKit can emit several beforeinput/input pairs for a single native command.
      pending.remaining++;
      return;
    }
    const history = historyFor(field);
    history.nativeCommand = command ? { command, remaining: 1, applied: false } : undefined;
    // The composer's em dash can dispatch a nested edit after temporarily moving the selection.
    if (!history.beforeInput?.event.eventPhase) history.beforeInput = { event, state: read(field) };
  }, true);
  document.addEventListener('input', event => {
    const field = event.isTrusted && editableField(event.target);
    const history = field && histories.get(field);
    if (!field || !history) return;
    const inputType = event instanceof InputEvent ? event.inputType : '';
    const before = history.beforeInput?.state ?? history.current;
    history.beforeInput = undefined;
    const command = historyCommand(inputType);
    if (command) {
      // Some engines only emit input for native menu commands. Reconcile here before React sees the edit.
      const pending = history.nativeCommand;
      if (pending?.command === command) {
        if (--pending.remaining === 0) history.nativeCommand = undefined;
        if (pending.applied) {
          restore(field, history.current);
          return;
        }
        pending.applied = true;
      }
      history.current = before;
      if (pending?.command === command || field === document.activeElement) apply(field, history, command);
      else restore(field, before);
      return;
    }
    history.current = read(field);
    if (!history.compositionStart) record(history, before, history.current, kindOf(inputType, before), repeatDelete === field);
    repeatDelete = undefined;
  }, true);
}
