import { revealSettingsFailure } from '../../workspace/sync/useSettingsAutosave';
import type { MessageKey } from '../../../shared/localization';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export const settingsCategories = [
  { id: 'interface-heading', label: 'application_settings.interface' },
  { id: 'chats_presets-heading', label: 'application_settings.chats_presets' },
  { id: 'access-heading', label: 'application_settings.access' },
  { id: 'data-heading', label: 'application_settings.data' },
] as const satisfies readonly { id: string; label: MessageKey }[];
type SettingsCategory = (typeof settingsCategories)[number]['id'];

function settingsScrollInset(panel: HTMLElement) {
  return Number.parseFloat(getComputedStyle(panel).scrollPaddingTop) || 0;
}


export function useSettingsNavigation(reviewId?: string) {
  const scrollPanel = useRef<HTMLDivElement>(null);
  const settingsContent = useRef<HTMLDivElement>(null);
  const categoryNav = useRef<HTMLElement>(null);
  const jumpPosition = useRef<number | null>(null);
  const [currentCategory, setCurrentCategory] = useState<SettingsCategory>(settingsCategories[0].id);

  const syncCurrentCategory = useCallback(() => {
    const panel = scrollPanel.current;
    if (!panel || panel.scrollTop === jumpPosition.current) return;
    jumpPosition.current = null;
    const visibleTop = panel.getBoundingClientRect().top + settingsScrollInset(panel) + 1;
    const atEnd = panel.scrollTop > 0 && panel.scrollTop + panel.clientHeight >= panel.scrollHeight - 1;
    let current: SettingsCategory = settingsCategories[0].id;
    for (const { id } of settingsCategories) {
      const heading = panel.querySelector<HTMLElement>(`#${id}`);
      if (heading && (atEnd || heading.getBoundingClientRect().top <= visibleTop)) current = id;
    }
    setCurrentCategory(current);
  }, []);

  useEffect(() => {
    const panel = scrollPanel.current;
    const content = settingsContent.current;
    if (!panel || !content) return;
    const observer = new ResizeObserver(syncCurrentCategory);
    observer.observe(panel);
    observer.observe(content);
    return () => observer.disconnect();
  }, [syncCurrentCategory]);

  useEffect(() => {
    const nav = categoryNav.current;
    const sidebar = nav?.parentElement;
    const button = nav?.querySelector('[aria-current="location"]');
    if (!nav || !sidebar || !button) return;
    const revealCurrent = () => {
      const active = button.getBoundingClientRect();
      if (nav.scrollWidth > nav.clientWidth) {
        const rail = nav.getBoundingClientRect();
        if (active.left < rail.left) nav.scrollLeft += active.left - rail.left;
        else if (active.right > rail.right) nav.scrollLeft += active.right - rail.right;
      }
      if (sidebar.scrollHeight > sidebar.clientHeight) {
        const bounds = sidebar.getBoundingClientRect();
        if (active.top < bounds.top) sidebar.scrollTop += active.top - bounds.top;
        else if (active.bottom > bounds.bottom) sidebar.scrollTop += active.bottom - bounds.bottom;
      }
    };
    revealCurrent();
    const observer = new ResizeObserver(revealCurrent);
    observer.observe(nav);
    observer.observe(sidebar);
    observer.observe(button);
    return () => observer.disconnect();
  }, [currentCategory]);

  const scrollToCategory = useCallback((category: SettingsCategory, headingId: string = category) => {
    const panel = scrollPanel.current;
    const heading = panel?.querySelector<HTMLElement>(`#${headingId}`);
    if (!panel || !heading) return;
    if (headingId === category && revealSettingsFailure(heading.closest('.settings-group'))) return;
    heading.focus({ preventScroll: true });
    const target = panel.scrollTop + heading.getBoundingClientRect().top - panel.getBoundingClientRect().top - settingsScrollInset(panel);
    panel.scrollTop = target;
    // A short final section may share the same clamped scroll position as its neighbor.
    jumpPosition.current = Math.abs(panel.scrollTop - target) > 1 ? panel.scrollTop : null;
    setCurrentCategory(category);
  }, []);

  useLayoutEffect(() => {
    if (reviewId) scrollToCategory('data-heading', 'backup-review-heading');
  }, [reviewId, scrollToCategory]);

  return { categoryNav, scrollPanel, settingsContent, currentCategory, scrollToCategory, syncCurrentCategory };
}
