import { useLayoutEffect, useRef } from 'react';
import { openModal } from './dialog-focus';

export function usePickerDialog(maxWidth: number, maxHeight: number, opener?: HTMLElement | null) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const viewport = window.visualViewport;
    const resize = () => {
      // Keep the controls in the visible area above a phone keyboard.
      const viewportWidth = viewport?.width ?? innerWidth;
      const viewportHeight = viewport?.height ?? innerHeight;
      const availableHeight = Math.max(0, viewportHeight - 16);
      const height = viewportWidth <= 800 ? availableHeight : Math.min(maxHeight, availableHeight);
      const width = Math.max(0, Math.min(maxWidth, viewportWidth - 16));
      node.style.width = `${width}px`;
      node.style.height = `${height}px`;
      node.style.left = `${(viewport?.offsetLeft ?? 0) + (viewportWidth - width) / 2}px`;
      node.style.top = `${(viewport?.offsetTop ?? 0) + (viewportHeight - height) / 2}px`;
    };
    resize();
    viewport?.addEventListener('resize', resize);
    viewport?.addEventListener('scroll', resize);
    window.addEventListener('resize', resize);
    return () => {
      viewport?.removeEventListener('resize', resize);
      viewport?.removeEventListener('scroll', resize);
      window.removeEventListener('resize', resize);
    };
  }, [maxWidth, maxHeight]);

  useLayoutEffect(() => openModal(dialog.current, opener), [opener]);
  return dialog;
}
