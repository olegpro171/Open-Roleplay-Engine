import { FadingLabel } from '../../ui/controls/FadingLabel';
import { actionShortcut } from '../../platform/input/action-shortcuts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { characterLabel } from '../../../shared/library';
import { locale, t, useLocale } from '../../localization/localization';

export function cardShortcutProps(index?: number) {
  if (index === undefined || index >= 10) return {};
  const digit = (index + 1) % 10;
  const keys = 'Shift+' + digit;
  return { 'aria-keyshortcuts': actionShortcut(keys) + ' ' + keys, 'data-card-hint': '⇧' + digit };
}

export function LibraryCard({ title, description, picture, tools, details, titleAction, tokenEstimate, open, disabled, shortcutIndex, heading = 'h2' }: {
  title: { name: string; titleComment?: string };
  description: string;
  picture?: ReactNode;
  tools?: ReactNode;
  details?: ReactNode;
  titleAction?: ReactNode;
  tokenEstimate?: number;
  open?: () => void;
  disabled?: boolean;
  shortcutIndex?: number;
  heading?: 'h2' | 'h3';
}) {
  useLocale();
  const Heading = heading;
  const titleText = <span className="library-card-title">{title.name}
    {title.titleComment && <span className="character-comment"> — {title.titleComment}</span>}
  </span>;
  const label = titleAction ? <FadingLabel label={characterLabel(title)} className="preset-name" /> : titleText;
  const titleHeading = <Heading title={characterLabel(title)}>
    {open ? <button type="button" className="library-card-open" {...cardShortcutProps(shortcutIndex)} disabled={disabled}
      aria-description={titleAction ? t('builtin_presets.available') : undefined} onClick={open}>{label}</button> : label}
  </Heading>;
  return <article className="library-card">
    <div className="library-card-body">
      {picture}
      <div className="library-card-content">
        <div className="library-card-heading">
          {titleAction ? <div className="preset-title-row">{titleHeading}{titleAction}</div> : titleHeading}
          {tokenEstimate !== undefined && <span className="library-card-token-estimate">
            {t('libraries.participant_card_token_estimate', { tokens: tokenEstimate.toLocaleString(locale()) })}
          </span>}
          {tools && <div className="library-card-tools">{tools}</div>}
        </div>
        <LibraryDescription text={description} />
        {details && <p className="library-card-details">{details}</p>}
      </div>
    </div>
  </article>;
}

function LibraryDescription({ text }: { text: string }) {
  const node = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const element = node.current;
    if (!element) return;
    const measure = () => setOverflow(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);
  return <div ref={node} className={`library-card-description${overflow ? ' overflows' : ''}`}><p>{text}</p></div>;
}
