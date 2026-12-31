import type { LibraryCategory } from '../../workspace/library/library-navigation';
import { actionShortcutProps } from '../../platform/input/action-shortcuts';
import { t } from '../../localization/localization';
import { Icon } from '../../ui/Icon';
import { PersonaIcon } from '../../ui/PersonaIcon';
import { useLayoutEffect, useRef, type ReactNode } from 'react';

export const libraryIcons: Record<LibraryCategory, ReactNode> = {
  chats: <Icon name="ChatOutline" />,
  personas: <PersonaIcon />,
  characters: <Icon name="Profile" />,
  lorebooks: <Icon name="FolderOutline" />,
  prompts: <Icon name="TextbookOutline" />,
  connections: <Icon name="Link" />,
  contexts: <Icon name="FilterOutline" />,
};

export function useActiveLibraryCategory(section: LibraryCategory) {
  const active = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const selected = active.current;
    const navigation = selected?.parentElement;
    if (!selected || !navigation) return;
    // The editor adds actions below the list, even when the window size stays the same.
    const observer = new ResizeObserver(() => {
      if (navigation.clientHeight && navigation.scrollHeight > navigation.clientHeight) {
        selected.scrollIntoView({ block: 'nearest' });
      }
    });
    observer.observe(navigation);
    return () => observer.disconnect();
  }, [section]);
  return active;
}

export function useStickyLibraryHeader(active: boolean) {
  const header = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = header.current;
    const panel = element?.closest<HTMLElement>('.library-panel');
    const workspace = panel?.parentElement;
    if (!active || !element || !panel || !workspace) return;
    // Native keyboard/scroll-into-view navigation must leave focused actions
    // below the sticky controls, including translated or wrapped toolbar text.
    const measure = () => {
      const padding = getComputedStyle(element).position === 'sticky' ? `${element.offsetHeight + 12}px` : '';
      panel.style.scrollPaddingBlockStart = padding;
      workspace.style.scrollPaddingBlockStart = padding;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      panel.style.scrollPaddingBlockStart = '';
      workspace.style.scrollPaddingBlockStart = '';
    };
  }, [active]);
  return header;
}

export function LibraryHeader({ editing, children }: { editing: boolean; children: ReactNode }) {
  const header = useStickyLibraryHeader(!editing);
  return <header ref={header} className={`library-list-header${editing ? ' is-editing' : ''}`}>{children}</header>;
}

export function LibraryCreateButton({ label, disabled, onClick }: {
  label: string; disabled: boolean; onClick: () => void;
}) {
  return <button type="button" className="quiet" {...actionShortcutProps('N')} disabled={disabled}
    aria-label={label} title={label} onClick={onClick}>
    <Icon name="Plus" />
    <span>{t('libraries.new_short')}</span>
  </button>;
}

export function libraryScroller(panel: HTMLElement | null) {
  if (!panel) return null;
  // Phones scroll the heading and content together in the workspace.
  return getComputedStyle(panel).overflowY === 'visible' ? panel.parentElement : panel;
}
