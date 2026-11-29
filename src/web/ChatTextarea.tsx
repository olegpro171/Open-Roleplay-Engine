import type { ChatTextScale } from '../shared/appearance';
import { useLocale } from './localization';
import { useLayoutEffect, useRef, type CSSProperties, type TextareaHTMLAttributes } from 'react';

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'defaultValue' | 'onChange'> & {
  value: string;
  onValueChange: (value: string) => void;
  autoSize?: boolean;
  textScale?: ChatTextScale;
  textIdentity?: string;
};

/** Typographic substitution belongs to live typing, never to loading saved prose. */
export function ChatTextarea({ value, onValueChange, autoSize = false, textScale, textIdentity, onBlur, ...props }: Props) {
  useLocale();
  const style: CSSProperties & { '--chat-text-scale'?: number } = { ...props.style, '--chat-text-scale': textScale === undefined ? undefined : textScale / 100 };
  const textarea = useRef<HTMLTextAreaElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const typedEmDash = useRef<{ value: string; caret: number; identity: string | undefined } | null>(null);

  useLayoutEffect(() => {
    const field = textarea.current;
    if (!autoSize || !field) return;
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
    window.addEventListener('resize', fitContent);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', fitContent);
    };
  }, [autoSize, value, textScale]);

  useLayoutEffect(() => {
    if (pendingCaret.current === null) return;
    textarea.current?.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  });

  return <textarea {...props} style={style} ref={textarea} value={value} onBlur={event => {
    typedEmDash.current = null;
    onBlur?.(event);
  }} onChange={event => {
    const input = event.nativeEvent;
    const field = event.currentTarget;
    const caret = field.selectionStart;
    const previousDash = typedEmDash.current;
    typedEmDash.current = null;
    if (input instanceof InputEvent && !input.isComposing && input.inputType === 'insertText'
      && input.data === '-' && caret === field.selectionEnd) {
      const pair = field.value.slice(caret - 2, caret);
      // Only the em dash created by the previous edit can be extended into a separator.
      if (pair === '—-' && previousDash?.value === value && previousDash.caret === caret - 1 && previousDash.identity === textIdentity) {
        field.setRangeText('---', caret - 2, caret, 'end');
        pendingCaret.current = caret + 1;
      } else if (pair === '--' && field.value[caret - 3] !== '-' && field.value[caret] !== '-') {
        field.setRangeText('—', caret - 2, caret, 'end');
        pendingCaret.current = caret - 1;
        typedEmDash.current = { value: field.value, caret: caret - 1, identity: textIdentity };
      }
    }
    onValueChange(field.value);
  }} />;
}
