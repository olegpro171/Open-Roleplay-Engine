import type { ChatTextScale } from '../../../shared/appearance';
import { useLocale } from '../../localization/localization';
import { ComposerSpeech, syncComposerSpeech, supportsScrollTimeline } from './ComposerSpeech';
import { ComposerViewportScroll, revealRestoredSelection, withTextLines } from './ComposerViewportScroll';
import type { SearchRange } from './remark-search-match';
import { historyCommand, resetTextUndo } from '../../platform/input/text-undo';
import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type TextareaHTMLAttributes } from 'react';

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'defaultValue' | 'onChange'> & {
  value: string;
  onValueChange: (value: string) => void;
  autoSize?: boolean;
  textScale?: ChatTextScale;
  speechColor?: string;
  textIdentity?: string;
  keyboardHeight?: number;
};

/** Typographic substitution belongs to live typing, never to loading saved prose. */
export function ChatTextarea({ value, onValueChange, autoSize = false, textScale, textIdentity, keyboardHeight, speechColor, onBlur, ...props }: Props) {
  useLocale();
  const style: CSSProperties & { '--chat-text-scale'?: number; '--direct-speech-color'?: string } = {
    '--chat-text-scale': textScale === undefined ? undefined : textScale / 100,
    '--direct-speech-color': speechColor,
  };
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [composing, setComposing] = useState(false);
  const typedEmDash = useRef<{ value: string; caret: number } | null>(null);
  const revealHistory = useRef(false);
  const attachTextarea = useCallback((field: HTMLTextAreaElement | null) => {
    textarea.current = field;
    typedEmDash.current = null;
    revealHistory.current = false;
    if (!field) return;
    resetTextUndo(field);
    // React's beforeinput is synthesized from textInput/keypress. Use the native
    // event to distinguish typing from paste, replacements and IME updates.
    const beforeInput = (event: InputEvent) => {
      const previousDash = typedEmDash.current;
      typedEmDash.current = null;
      if (event.defaultPrevented || !event.cancelable || event.isComposing || event.inputType !== 'insertText' || event.data !== '-') return;
      const { selectionStart: start, selectionEnd: end, selectionDirection, value } = field;
      const extend = previousDash?.value === value && previousDash.caret === start && start === end;
      if (!extend && (value[start - 1] !== '-' || value[start - 2] === '-' || value[end] === '-')) return;

      // Use the browser's editor so the substitution follows the same input path as typing.
      field.setSelectionRange(start - 1, end);
      if (document.execCommand('insertText', false, extend ? '---' : '—')) {
        event.preventDefault();
        if (!extend) typedEmDash.current = { value: field.value, caret: field.selectionStart };
      } else {
        field.setSelectionRange(start, end, selectionDirection);
      }
    };
    field.addEventListener('beforeinput', beforeInput);
    return () => {
      field.removeEventListener('beforeinput', beforeInput);
      textarea.current = null;
    };
  }, [textIdentity]);

  useLayoutEffect(() => {
    const field = textarea.current;
    if (!autoSize || !field) return;
    if (!composing && field === document.activeElement && navigator.vendor === 'Apple Computer, Inc.') {
      // WebKit can keep a soft break from before the edit, even in plain drafts.
      // Switching between equivalent zero indents invalidates line layout before sizing.
      field.style.textIndent = field.style.textIndent === '0%' ? '' : '0%';
    }
    if (getComputedStyle(field).getPropertyValue('field-sizing') === 'content') {
      if (field.style.height) field.style.removeProperty('height');
      return;
    }
    return fitFixedTextarea(field);
  }, [autoSize, value, textScale, composing]);

  useLayoutEffect(() => {
    const field = textarea.current;
    if (!speechColor || !field) return;
    if (revealHistory.current) {
      revealHistory.current = false;
      revealRestoredSelection(field);
    }
    syncComposerSpeech(field);
  }, [value, textScale, composing, speechColor, keyboardHeight]);

  const input = <textarea {...props} style={speechColor ? props.style : { ...style, ...props.style }} ref={attachTextarea} value={value}
    onCompositionStart={event => { setComposing(true); props.onCompositionStart?.(event); }}
    onCompositionEnd={event => { setComposing(false); props.onCompositionEnd?.(event); }}
    onBlur={event => {
      setComposing(false);
      typedEmDash.current = null;
      onBlur?.(event);
    }} onChange={({ nativeEvent, currentTarget }) => {
      revealHistory.current = nativeEvent instanceof InputEvent && !!historyCommand(nativeEvent.inputType);
      onValueChange(currentTarget.value);
    }} />;
  if (!speechColor) return input;
  return <ComposerViewportScroll textarea={textarea} value={value} identity={textIdentity} keyboardHeight={keyboardHeight}>
    <div className={supportsScrollTimeline ? 'composer-text composer-text-timeline' : 'composer-text'} style={style}>
      {input}
      {!composing && <ComposerSpeech value={value} textarea={textarea} />}
    </div>
  </ComposerViewportScroll>;
}

// For engines without content sizing, measure a copy to leave the live
// selection, scroll position and surrounding transcript in place.
function fitFixedTextarea(field: HTMLTextAreaElement) {
  const measurement = field.cloneNode();
  if (!(measurement instanceof HTMLTextAreaElement)) return;
  measurement.removeAttribute('id');
  measurement.removeAttribute('name');
  measurement.removeAttribute('placeholder');
  measurement.removeAttribute('aria-label');
  measurement.setAttribute('aria-hidden', 'true');
  measurement.tabIndex = -1;
  Object.assign(measurement.style, {
    position: 'fixed', visibility: 'hidden', pointerEvents: 'none',
    top: '0', left: '0', height: '0', minHeight: '0', maxHeight: 'none', overflow: 'hidden',
  });
  const fitContent = () => {
    const scrollTop = field.scrollTop;
    measurement.style.width = `${field.getBoundingClientRect().width}px`;
    measurement.value = field.value;
    field.after(measurement);
    let measurementHeight: number;
    try {
      const borderHeight = measurement.offsetHeight - measurement.clientHeight;
      measurementHeight = measurement.scrollHeight + borderHeight;
      field.style.height = `${measurementHeight}px`;
    } finally {
      measurement.remove();
    }
    // Old WebKit can wrap the live text differently from an unfocused copy.
    // Respect the CSS height cap even when the copy missed a line.
    const clippedHeight = field.scrollHeight - field.clientHeight;
    if (clippedHeight > 0 && field.offsetHeight >= measurementHeight) {
      field.style.height = `${field.offsetHeight + clippedHeight}px`;
    }
    field.scrollTop = scrollTop;
  };
  fitContent();
  let width = field.getBoundingClientRect().width;
  const observer = new ResizeObserver(() => {
    const nextWidth = field.getBoundingClientRect().width;
    if (nextWidth === width) return;
    width = nextWidth;
    fitContent();
  });
  observer.observe(field);
  return () => observer.disconnect();
}

function scrollComposer(field: HTMLTextAreaElement, top: number | 'end') {
  field.scrollTop = top === 'end' ? field.scrollHeight : top;
  syncComposerSpeech(field);
}

export function focusComposerAtEnd(field: HTMLTextAreaElement) {
  field.focus({ preventScroll: true });
  field.setSelectionRange(field.value.length, field.value.length);
  scrollComposer(field, 'end');
}

export function focusSearchRange(field: HTMLTextAreaElement, source: string, match: SearchRange) {
  // The textarea API counts LF where an imported source can contain CRLF.
  const start = source.slice(0, match.start).replace(/\r\n/g, '\n').length;
  const end = start + source.slice(match.start, match.end).replace(/\r\n/g, '\n').length;
  field.focus({ preventScroll: true });
  field.setSelectionRange(start, end);
  withTextLines(field, lineAt => {
    const goal = lineAt(start) - field.clientHeight / 2;
    scrollComposer(field, Math.max(0, goal));
  });
}

export function readComposerPosition(field: HTMLTextAreaElement) {
  const { value, selectionStart, selectionEnd, selectionDirection } = field;
  const top = field.scrollTop;
  return { value, selectionStart, selectionEnd, selectionDirection, top };
}

export function restoreComposerPosition(field: HTMLTextAreaElement, saved: ReturnType<typeof readComposerPosition>) {
  if (field.value !== saved.value) return;
  field.setSelectionRange(saved.selectionStart, saved.selectionEnd, saved.selectionDirection);
  scrollComposer(field, saved.top);
}
