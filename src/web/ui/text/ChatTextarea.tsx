import type { ChatTextScale } from '../../../shared/appearance';
import { useLocale } from '../../localization/localization';
import { directSpeechRanges } from './direct-speech';
import { ComposerViewportScroll, withTextLines } from './ComposerViewportScroll';
import type { SearchRange } from './remark-search-match';
import { resetTextUndo } from '../../platform/input/text-undo';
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
    if (!composing && field === document.activeElement && (sharedScroll || navigator.vendor === 'Apple Computer, Inc.')) {
      // WebKit can keep a soft break from before the edit, even in plain drafts.
      // Switching between equivalent zero indents invalidates line layout before sizing.
      field.style.textIndent = field.style.textIndent === '0%' ? '' : '0%';
    }
    if (getComputedStyle(field).getPropertyValue('field-sizing') === 'content') {
      if (field.style.height) field.style.removeProperty('height');
      return;
    }
    return fitFixedTextarea(field, sharedScroll);
  }, [autoSize, value, textScale, sharedScroll, composing]);

  useLayoutEffect(() => {
    const field = textarea.current;
    if (sharedScroll || !speechColor || !field) return;
    // The content can change scroll range while the sized field stays capped.
    const layer = field.parentElement?.querySelector<HTMLDivElement>('.composer-speech');
    if (layer) measureOverlay(field, layer);
  }, [value, textScale, sharedScroll, composing, speechColor]);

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
    {!composing && <ComposerSpeech value={value} textarea={textarea} sharedScroll={sharedScroll} />}
  </div>;
  // Both layers ride the same native scroll surface, including elastic motion.
  return sharedScroll ? <ComposerViewportScroll style={style} value={value} identity={textIdentity} keyboardHeight={keyboardHeight}>
    {editor}
  </ComposerViewportScroll> : editor;
}

// For engines without content sizing, measure a copy to leave the live
// selection, scroll position and surrounding transcript in place.
function fitFixedTextarea(field: HTMLTextAreaElement, sharedScroll: boolean) {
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

export function focusSearchRange(field: HTMLTextAreaElement, source: string, match: SearchRange) {
  // The textarea API counts LF where an imported source can contain CRLF.
  const start = source.slice(0, match.start).replace(/\r\n/g, '\n').length;
  const end = start + source.slice(match.start, match.end).replace(/\r\n/g, '\n').length;
  field.focus({ preventScroll: true });
  field.setSelectionRange(start, end);
  const port = field.closest('.composer-scrollport') ?? field;
  withTextLines(field, (lineAt, _halfLine, top) => {
    const goal = lineAt(start) - top - port.clientHeight / 2;
    scrollComposer(field, Math.max(0, goal));
  });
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

// Safari can leave the dialogue stroke on narration while dropping its fill.
// Keep ordinary glyphs on the base layer there and clip the stroke to speech.
const nativeSpeechPaint = typeof navigator !== 'undefined' && navigator.vendor !== 'Apple Computer, Inc.'
  && typeof CSS !== 'undefined' && !!CSS.highlights
  && typeof StaticRange !== 'undefined' && typeof Highlight !== 'undefined' && typeof Highlight.prototype.add === 'function';

// Paint through speech rectangles over
// a copy of the whole text. Neither copy splits the text at speech boundaries.
function clipSpeechRanges(content: HTMLElement, ranges: Range[]) {
  const update = () => {
    const origin = content.getBoundingClientRect();
    const paths = ranges.flatMap(range => Array.from(range.getClientRects(), rect => {
      const x = rect.left - origin.left;
      const y = rect.top - origin.top;
      return `M${x} ${y}h${rect.width}v${rect.height}h${-rect.width}Z`;
    }));
    content.style.setProperty('--speech-clip', `path("${paths.join(' ')}")`);
  };
  update();
  const observer = new ResizeObserver(update);
  observer.observe(content);
  const direction = new MutationObserver(update);
  direction.observe(document.documentElement, { attributes: true, attributeFilter: ['dir', 'lang'] });
  return () => { observer.disconnect(); direction.disconnect(); };
}

function ComposerSpeech({ value, textarea, sharedScroll }: {
  value: string; textarea: RefObject<HTMLTextAreaElement | null>; sharedScroll: boolean;
}) {
  const mirror = useRef<HTMLDivElement>(null);
  const textElement = useRef<HTMLDivElement>(null);
  // Offsets must address exactly the text the native field displays.
  const source = value.replace(/\r\n?/g, '\n');
  const speech = useMemo(() => directSpeechRanges(source), [source]);
  const painting = speech.length > 0;
  useLayoutEffect(() => {
    const content = textElement.current;
    if (!content) return;
    // Create the ranges off-document so registering each one cannot relayout
    // a long visible draft. Publish the entire painted text before the frame.
    const text = document.createTextNode(source);
    if (!nativeSpeechPaint) {
      const ranges = speech.map(({ start, end }) => {
        const range = new Range();
        range.setStart(text, start);
        range.setEnd(text, end);
        return range;
      });
      content.replaceChildren(text);
      return clipSpeechRanges(content, ranges);
    }

    // Highlight narration. WebKit and Chromium paint its ordinary fill, while
    // unhighlighted dialogue retains the originating element's text stroke.
    const name = 'composer-narration';
    const highlight = new Highlight();
    const addNarration = (startOffset: number, endOffset: number) => {
      highlight.add(new StaticRange({ startContainer: text, startOffset, endContainer: text, endOffset }));
    };
    let end = 0;
    for (const range of speech) {
      if (end < range.start) addNarration(end, range.start);
      end = range.end;
    }
    if (end < text.length) addNarration(end, text.length);
    content.replaceChildren(text);
    CSS.highlights.set(name, highlight);
    return () => {
      // Detach first so clearing the old ranges does not repaint a long draft.
      text.remove();
      if (CSS.highlights.get(name) === highlight) CSS.highlights.delete(name);
    };
  }, [speech, source]);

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

  return painting ? <div ref={mirror} className="composer-speech" aria-hidden="true">
    <div ref={textElement} className="composer-speech-text" data-speech-source={nativeSpeechPaint ? undefined : source} />
  </div> : null;
}
