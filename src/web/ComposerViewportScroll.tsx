import { Component, createRef, type CSSProperties, type ReactNode } from 'react';

type Props = {
  children: ReactNode;
  style: CSSProperties;
  value: string;
  identity: string | undefined;
  keyboardHeight: number | undefined;
};

type Anchor = { field: HTMLTextAreaElement; offset: number; y: number };

/** The iOS keyboard changes both the scrollport height and the text's wrap width. */
export class ComposerViewportScroll extends Component<Props, object, Anchor | null> {
  private port = createRef<HTMLDivElement>();

  getSnapshotBeforeUpdate(previous: Props): Anchor | null {
    if (previous.keyboardHeight === this.props.keyboardHeight ||
        previous.identity !== this.props.identity || previous.value !== this.props.value) return null;
    const port = this.port.current;
    const field = port?.querySelector('textarea');
    if (!port || !field || !port.clientHeight || !field.value) return null;
    const top = port.getBoundingClientRect().top + port.clientTop;
    return withTextLines(field, (lineAt, halfLine) => {
      const caret = field.selectionDirection === 'backward' ? field.selectionStart : field.selectionEnd;
      const caretY = lineAt(caret) - top;
      if (field === document.activeElement && caretY >= 0 && caretY <= port.clientHeight) {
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
    const port = this.port.current;
    if (!anchor || !port?.contains(anchor.field) || !port.clientHeight) return;
    const top = port.getBoundingClientRect().top + port.clientTop;
    withTextLines(anchor.field, (lineAt, halfLine) => {
      const y = Math.max(halfLine, Math.min(port.clientHeight - halfLine, anchor.y));
      const delta = lineAt(anchor.offset) - top - y;
      if (Math.abs(delta) >= 1) port.scrollTop += delta;
    });
  }

  render() {
    return <div ref={this.port} className="composer-scrollport" style={this.props.style}>{this.props.children}</div>;
  }
}

/** Textarea text is not in the DOM. Measure character lines without disturbing selection or Undo. */
export function withTextLines<T>(field: HTMLTextAreaElement, read: (lineAt: (offset: number) => number, halfLine: number, top: number) => T): T {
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
    return read(offset => {
      const previous = text.data.charCodeAt(offset - 1);
      const current = text.data.charCodeAt(offset);
      const start = previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff ? offset - 1 : offset;
      range.setStart(text, start);
      range.setEnd(text, start + ((text.data.codePointAt(start) ?? 0) > 0xffff ? 2 : 1));
      const rect = range.getBoundingClientRect();
      return rect.top + rect.height / 2;
    }, halfLine, box.getBoundingClientRect().top);
  } finally { box.remove(); }
}
