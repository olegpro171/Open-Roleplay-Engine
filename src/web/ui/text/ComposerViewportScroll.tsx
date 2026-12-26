import { Component, type ReactNode, type RefObject } from 'react';

type Props = {
  children: ReactNode;
  textarea: RefObject<HTMLTextAreaElement | null>;
  value: string;
  identity: string | undefined;
  keyboardHeight: number | undefined;
};

type Anchor = { field: HTMLTextAreaElement; offset: number; y: number };

/** The iOS keyboard changes both the scrollport height and the text's wrap width. */
export class ComposerViewportScroll extends Component<Props, object, Anchor | null> {
  getSnapshotBeforeUpdate(previous: Props): Anchor | null {
    if (previous.keyboardHeight === this.props.keyboardHeight ||
        previous.identity !== this.props.identity || previous.value !== this.props.value) return null;
    const field = this.props.textarea.current;
    if (!field || !field.clientHeight || !field.value) return null;
    const top = field.scrollTop;
    return withTextLines(field, (lineAt, halfLine) => {
      const caret = field.selectionDirection === 'backward' ? field.selectionStart : field.selectionEnd;
      const caretY = lineAt(caret) - top;
      if (field === document.activeElement && caretY >= 0 && caretY <= field.clientHeight) {
        return { field, offset: caret, y: caretY };
      }
      // An unfocused field or a draft scrolled away from its caret should
      // retain the first full line the reader can see, not jump to the caret.
      let first = 0;
      let last = field.value.length;
      while (first < last) {
        const middle = Math.floor((first + last) / 2);
        if (lineAt(middle) - top < halfLine - 0.5) first = middle + 1;
        else last = middle;
      }
      return { field, offset: first, y: lineAt(first) - top };
    });
  }

  componentDidUpdate(_previous: Props, _state: object, anchor: Anchor | null) {
    const field = this.props.textarea.current;
    if (!anchor || field !== anchor.field || !field.clientHeight) return;
    withTextLines(field, (lineAt, halfLine) => {
      const y = Math.max(halfLine, Math.min(field.clientHeight - halfLine, anchor.y));
      const top = lineAt(anchor.offset) - y;
      if (Math.abs(top - field.scrollTop) >= 1) field.scrollTop = top;
    });
  }

  render() {
    return this.props.children;
  }
}

// setRangeText can restore a caret or range offscreen. Move only as far as
// needed to reveal it, keeping the active end when the range is too tall.
export function revealRestoredSelection(field: HTMLTextAreaElement) {
  const height = field.clientHeight;
  if (field !== document.activeElement || field.scrollHeight <= height) return;
  withTextLines(field, (lineAt, halfLine) => {
    const { selectionStart, selectionEnd, selectionDirection, scrollTop } = field;
    const first = lineAt(selectionStart);
    const last = selectionStart === selectionEnd ? first : lineAt(selectionEnd);
    const fits = last - first + 2 * halfLine <= height;
    const caret = selectionDirection === 'backward' ? first : last;
    const minTop = (fits ? last : caret) + halfLine - height;
    const maxTop = (fits ? first : caret) - halfLine;
    const top = Math.max(minTop, Math.min(scrollTop, maxTop));
    if (Math.abs(top - scrollTop) >= 1) field.scrollTop = top;
  });
}

/** Measure character lines, including trailing blank lines, without disturbing selection or Undo. */
export function withTextLines<T>(field: HTMLTextAreaElement, read: (lineAt: (offset: number) => number, halfLine: number) => T): T {
  const box = document.createElement('div');
  const css = getComputedStyle(field);
  Object.assign(box.style, {
    position: 'absolute', top: '0', left: '0', width: `${field.clientWidth}px`, visibility: 'hidden', pointerEvents: 'none',
    font: css.font, lineHeight: css.lineHeight, letterSpacing: css.letterSpacing, tabSize: css.tabSize,
    padding: css.padding, whiteSpace: css.whiteSpace, overflowWrap: css.overflowWrap, wordBreak: css.wordBreak,
    direction: css.direction, unicodeBidi: css.unicodeBidi, textAlign: css.textAlign,
  });
  box.setAttribute('aria-hidden', 'true');
  // Keep the final empty line measurable when the input ends with a newline.
  const text = document.createTextNode(field.value + '\u200b');
  box.append(text);
  field.after(box);
  const halfLine = parseFloat(css.lineHeight) / 2;
  const range = document.createRange();
  try {
    const top = box.getBoundingClientRect().top;
    return read(offset => {
      const previous = text.data.charCodeAt(offset - 1);
      const current = text.data.charCodeAt(offset);
      const start = previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff ? offset - 1 : offset;
      range.setStart(text, start);
      range.setEnd(text, start + ((text.data.codePointAt(start) ?? 0) > 0xffff ? 2 : 1));
      const rect = range.getBoundingClientRect();
      return rect.top - top + rect.height / 2;
    }, halfLine);
  } finally { box.remove(); }
}
