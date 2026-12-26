import { useLayoutEffect, useMemo, useRef, useSyncExternalStore, type RefObject } from 'react';
import { directSpeechRanges } from './direct-speech';
import type { SpeechRange } from './quoted-speech';

type Textarea = RefObject<HTMLTextAreaElement | null>;
type SpeechProps = { speech: SpeechRange[]; textarea: Textarea };

// OpaqueRange is newer than the project's DOM declarations. Feature-detect
// the actual form-control API, independent of the browser or device name.
type ValueRange = AbstractRange & { disconnect(): void };
type RangeField = HTMLTextAreaElement & { createValueRange?(start: number, end: number): ValueRange };
const prototype: RangeField | undefined = typeof HTMLTextAreaElement === 'undefined' ? undefined : HTMLTextAreaElement.prototype;
const nativeSpeech = typeof prototype?.createValueRange === 'function' && typeof CSS !== 'undefined'
  && !!CSS.highlights && typeof Highlight !== 'undefined' && typeof Highlight.prototype.add === 'function';

const forcedColors = typeof matchMedia === 'function' ? matchMedia('(forced-colors: active)') : undefined;
function observeForcedColors(update: () => void) {
  forcedColors?.addEventListener('change', update);
  return () => forcedColors?.removeEventListener('change', update);
}

export const supportsScrollTimeline = !nativeSpeech && typeof CSS !== 'undefined' && CSS.supports(
  '(scroll-timeline: --composer-scroll y) and (timeline-scope: --composer-scroll) and (animation-timeline: --composer-scroll)',
);

export function ComposerSpeech({ value, textarea }: { value: string; textarea: Textarea }) {
  // Even an unstyled custom highlight can become a solid system highlight.
  const plain = useSyncExternalStore(observeForcedColors, () => forcedColors?.matches);
  // The textarea API counts LF even when the loaded text contains CRLF.
  const source = value.replace(/\r\n?/g, '\n');
  const speech = useMemo(() => plain ? [] : directSpeechRanges(source), [plain, source]);
  if (!speech.length) return null;
  return nativeSpeech ? <NativeSpeech speech={speech} textarea={textarea} />
    : <SpeechOverlay source={source} speech={speech} textarea={textarea} />;
}

function NativeSpeech({ speech, textarea }: SpeechProps) {
  const active = useRef<{ field: RangeField; ranges: ValueRange[]; release(): void } | null>(null);
  useLayoutEffect(() => () => {
    active.current?.release();
    active.current = null;
  }, []);
  useLayoutEffect(() => {
    const field: RangeField | null = textarea.current;
    if (!field?.createValueRange) return;
    // Value ranges follow native edits. Reuse them only if every boundary
    // still agrees with the parser, including after replacements and Undo.
    const previous = active.current;
    if (previous?.field === field && previous.ranges.length === speech.length
      && previous.ranges.every((range, i) => range.startOffset === speech[i].start && range.endOffset === speech[i].end)) return;
    previous?.release();
    const highlight = new Highlight();
    const ranges: ValueRange[] = [];
    for (const { start, end } of speech) {
      const range = field.createValueRange(start, end);
      ranges.push(range);
      highlight.add(range);
    }
    const name = 'composer-dialogue';
    CSS.highlights.set(name, highlight);
    active.current = {
      field, ranges,
      release() {
        if (CSS.highlights.get(name) === highlight) CSS.highlights.delete(name);
        for (const range of ranges) range.disconnect();
      },
    };
  }, [speech, textarea]);
  return null;
}

// When the browser cannot color textarea ranges, keep the overlay aligned
// after a resize, a content change at the height cap or a restored position.
export function syncComposerSpeech(field: HTMLTextAreaElement) {
  if (nativeSpeech) return;
  const layer = field.parentElement?.querySelector<HTMLDivElement>('.composer-speech');
  if (layer) measureOverlay(field, layer);
}

function syncSelection(field: HTMLTextAreaElement, layer: HTMLDivElement) {
  // WebKit can restore a range after focus without another select event.
  // Track it independently and let :focus control visibility.
  layer.toggleAttribute('data-selection', field.selectionStart !== field.selectionEnd);
}

function measureOverlay(field: HTMLTextAreaElement, layer: HTMLDivElement) {
  // Changing documents or restoring a position can also change the range
  // without an input event. Read the new selection before the first paint.
  syncSelection(field, layer);
  const gutter = field.offsetWidth - field.clientWidth;
  layer.style.insetInlineEnd = `${gutter}px`;
  if (supportsScrollTimeline) {
    layer.style.setProperty('--composer-speech-scroll-end', `${field.clientHeight - field.scrollHeight}px`);
    // The highlight can mount already scrolled, before the timeline's first sample.
    layer.style.setProperty('--composer-speech-scroll-position', `${-field.scrollTop}px`);
  } else layer.scrollTop = field.scrollTop;
}

// Safari can leave the dialogue stroke on narration while dropping its fill.
// Keep ordinary glyphs on the base layer there and clip the stroke to speech.
const highlightNarration = typeof navigator !== 'undefined' && navigator.vendor !== 'Apple Computer, Inc.'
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

function SpeechOverlay({ source, speech, textarea }: SpeechProps & { source: string }) {
  const mirror = useRef<HTMLDivElement>(null);
  const textElement = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const content = textElement.current;
    if (!content) return;
    // Create the ranges off-document so registering each one cannot relayout
    // a long visible draft. Publish the entire painted text before the frame.
    const text = document.createTextNode(source);
    if (!highlightNarration) {
      const ranges = speech.map(({ start, end }) => {
        const range = new Range();
        range.setStart(text, start);
        range.setEnd(text, end);
        return range;
      });
      content.replaceChildren(text);
      return clipSpeechRanges(content, ranges);
    }

    // Highlight narration so only dialogue retains the element's text stroke.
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
    if (!field || !layer) return;
    // Let WebKit draw the whole selection and its surroundings together,
    // including during rubber-banding. Never rewrite or move the selection.
    const updateSelection = () => syncSelection(field, layer);
    const events = ['selectionchange', 'select', 'input'];
    for (const name of events) field.addEventListener(name, updateSelection);
    updateSelection();
    const syncScroll = () => { layer.scrollTop = field.scrollTop; };
    const observer = new ResizeObserver(() => measureOverlay(field, layer));
    observer.observe(field);
    if (!supportsScrollTimeline) field.addEventListener('scroll', syncScroll, { passive: true });
    return () => {
      observer.disconnect();
      for (const name of events) field.removeEventListener(name, updateSelection);
      field.removeEventListener('scroll', syncScroll);
    };
  }, [textarea]);

  return <div ref={mirror} className="composer-speech" aria-hidden="true">
    <div ref={textElement} className="composer-speech-text" data-speech-source={highlightNarration ? undefined : source} />
  </div>;
}
