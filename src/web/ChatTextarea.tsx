import type { ChatTextScale } from '../shared/appearance';
import { useLocale } from './localization';
import { directSpeechRanges } from './direct-speech';
import { ComposerViewportScroll } from './ComposerViewportScroll';
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject, type TextareaHTMLAttributes } from 'react';

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'defaultValue' | 'onChange'> & {
  value: string;
  onValueChange: (value: string) => void;
  autoSize?: boolean;
  textScale?: ChatTextScale;
  speechColor?: string;
  sharedScroll?: boolean;
  textIdentity?: string;
  keyboardHeight?: number;
};

const supportsComposerScrollTimeline = typeof CSS !== 'undefined' && CSS.supports(
  '(scroll-timeline: --composer-scroll y) and (timeline-scope: --composer-scroll) and (animation-timeline: --composer-scroll)',
);

/** Typographic substitution belongs to live typing, never to loading saved prose. */
export function ChatTextarea({ value, onValueChange, autoSize = false, textScale, textIdentity, keyboardHeight, speechColor, sharedScroll = false, onBlur, ...props }: Props) {
  useLocale();
  const style: CSSProperties & { '--chat-text-scale'?: number; '--direct-speech-color'?: string } = {
    '--chat-text-scale': textScale === undefined ? undefined : textScale / 100,
    '--direct-speech-color': speechColor,
  };
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [composing, setComposing] = useState(false);
  const typedEmDash = useRef<{ value: string; caret: number } | null>(null);
  const attachTextarea = useCallback((field: HTMLTextAreaElement | null) => {
    textarea.current = field;
    typedEmDash.current = null;
    if (!field) return;
    // React's beforeinput is synthesized from textInput/keypress. Use the native
    // event to distinguish typing from paste, replacements and IME updates.
    const beforeInput = (event: InputEvent) => {
      const previousDash = typedEmDash.current;
      typedEmDash.current = null;
      if (event.defaultPrevented || !event.cancelable || event.isComposing || event.inputType !== 'insertText' || event.data !== '-') return;
      const { selectionStart: start, selectionEnd: end, selectionDirection, value } = field;
      const extend = previousDash?.value === value && previousDash.caret === start && start === end;
      if (!extend && (value[start - 1] !== '-' || value[start - 2] === '-' || value[end] === '-')) return;

      // Replacing through the browser's editor keeps this edit in native Undo.
      // Its input event also publishes the final value through the usual onChange.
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
    // With an outer scrollport the native field can grow without its own height cap.
    // Avoid measuring a second textarea (and resetting scroll) on modern WebKit.
    if (sharedScroll && getComputedStyle(field).getPropertyValue('field-sizing') === 'content') return;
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
      const scrollTop = sharedScroll ? 0 : field.scrollTop;
      // Measure outside normal flow so transient heights never move the transcript.
      measurement.style.width = `${field.getBoundingClientRect().width}px`;
      measurement.value = field.value;
      field.after(measurement);
      try {
        const borderHeight = measurement.offsetHeight - measurement.clientHeight;
        field.style.height = `${measurement.scrollHeight + borderHeight}px`;
      } finally {
        measurement.remove();
      }
      if (sharedScroll) {
        // Old WebKit can wrap the live text differently from an unfocused copy.
        // Leave selection and scrolling to the native field and the outer port.
        const clippedHeight = field.scrollHeight - field.clientHeight;
        if (clippedHeight > 0) field.style.height = `${field.offsetHeight + clippedHeight}px`;
      } else field.scrollTop = scrollTop;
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
  }, [autoSize, value, textScale, sharedScroll]);

  const input = <textarea {...props} style={speechColor ? props.style : { ...style, ...props.style }} ref={attachTextarea} value={value}
    onCompositionStart={event => { setComposing(true); props.onCompositionStart?.(event); }}
    onCompositionEnd={event => { setComposing(false); props.onCompositionEnd?.(event); }}
    onBlur={event => {
      setComposing(false);
      typedEmDash.current = null;
      onBlur?.(event);
    }} onChange={event => onValueChange(event.currentTarget.value)} />;
  if (!speechColor) return input;
  const editor = <div className={!sharedScroll && supportsComposerScrollTimeline ? 'composer-text composer-text-timeline' : 'composer-text'} style={style}>
    {input}
    {!composing && <ComposerSpeech value={value} textScale={textScale} textarea={textarea} sharedScroll={sharedScroll} />}
  </div>;
  // Both layers ride the same native scroll surface, including elastic motion.
  return sharedScroll ? <ComposerViewportScroll style={style} value={value} identity={textIdentity} keyboardHeight={keyboardHeight}>
    {editor}
  </ComposerViewportScroll> : editor;
}

function measureOverlay(field: HTMLTextAreaElement, layer: HTMLDivElement) {
  const gutter = field.offsetWidth - field.clientWidth;
  layer.style.right = `${gutter}px`;
  if (supportsComposerScrollTimeline) {
    layer.style.setProperty('--composer-speech-scroll-end', `${field.clientHeight - field.scrollHeight}px`);
    // The highlight can mount already scrolled, before the timeline's first sample.
    layer.style.setProperty('--composer-speech-scroll-position', `${-field.scrollTop}px`);
  } else layer.scrollTop = field.scrollTop;
}

function scrollComposer(field: HTMLTextAreaElement, top: number | 'end') {
  const sharedPort = field.closest('.composer-scrollport');
  const port = sharedPort ?? field;
  port.scrollTop = top === 'end' ? port.scrollHeight : top;
  const layer = field.parentElement?.querySelector<HTMLDivElement>('.composer-speech');
  if (!sharedPort && layer) measureOverlay(field, layer);
}

export function focusComposerAtEnd(field: HTMLTextAreaElement) {
  field.focus({ preventScroll: true });
  field.setSelectionRange(field.value.length, field.value.length);
  scrollComposer(field, 'end');
}

export function readComposerPosition(field: HTMLTextAreaElement) {
  const { value, selectionStart, selectionEnd, selectionDirection } = field;
  const top = (field.closest('.composer-scrollport') ?? field).scrollTop;
  return { value, selectionStart, selectionEnd, selectionDirection, top };
}

export function restoreComposerPosition(field: HTMLTextAreaElement, saved: ReturnType<typeof readComposerPosition>) {
  if (field.value !== saved.value) return;
  field.setSelectionRange(saved.selectionStart, saved.selectionEnd, saved.selectionDirection);
  scrollComposer(field, saved.top);
}

function ComposerSpeech({ value, textScale, textarea, sharedScroll }: {
  value: string; textScale: ChatTextScale | undefined; textarea: RefObject<HTMLTextAreaElement | null>; sharedScroll: boolean;
}) {
  const mirror = useRef<HTMLDivElement>(null);
  const paintedText = useMemo(() => {
    // Native textarea values display CRLF and CR as one newline.
    const source = value.replace(/\r\n?/g, '\n');
    const ranges = directSpeechRanges(source);
    if (!ranges.length) return null;
    let end = 0;
    const parts = ranges.flatMap(range => {
      const before = source.slice(end, range.start);
      end = range.end;
      return [before, <span className="direct-speech" key={range.start}>{source.slice(range.start, end)}</span>];
    });
    parts.push(source.slice(end));
    return parts;
  }, [value]);

  const painting = paintedText !== null;
  useLayoutEffect(() => {
    const field = textarea.current;
    const layer = mirror.current;
    if (sharedScroll || !painting || !field || !layer) return;
    const syncScroll = () => { layer.scrollTop = field.scrollTop; };
    const observer = new ResizeObserver(() => measureOverlay(field, layer));
    observer.observe(field);
    if (!supportsComposerScrollTimeline) field.addEventListener('scroll', syncScroll, { passive: true });
    return () => {
      observer.disconnect();
      field.removeEventListener('scroll', syncScroll);
    };
  }, [sharedScroll, painting, textarea]);

  useLayoutEffect(() => {
    const field = textarea.current;
    const layer = mirror.current;
    // Content and font size can change the scroll range while the field stays capped.
    if (!sharedScroll && field && layer) measureOverlay(field, layer);
  }, [sharedScroll, paintedText, textScale, textarea]);

  return painting ? <div ref={mirror} className="composer-speech" aria-hidden="true">
    <div className="composer-speech-text">{paintedText}</div>
  </div> : null;
}
