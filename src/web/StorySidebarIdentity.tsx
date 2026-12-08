import { useLayoutEffect, useRef } from 'react';
import { z } from 'zod';

const layoutKey = 'ore-story-sidebar-layout';
const layoutSchema = z.object({
  chatId: z.string(),
  hasPicture: z.boolean(),
  titleLines: z.int().min(1).max(64),
  connectionLines: z.int().min(1).max(64),
  contextHasSubtitle: z.boolean().optional(),
});

export function readStorySidebarLayout(chatId: string | null) {
  try {
    const layout = layoutSchema.safeParse(JSON.parse(sessionStorage.getItem(layoutKey) ?? 'null')).data;
    if (layout?.chatId === chatId) return layout;
  } catch { /* Use the default layout when tab storage is unavailable. */ }
  return undefined;
}

function lineCount(element: HTMLElement) {
  return Math.round(element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight)) || undefined;
}

export function StorySidebarIdentity({ title, connection, hasPicture, contextHasSubtitle, rememberForChat }: {
  title: string;
  connection: string;
  hasPicture: boolean;
  contextHasSubtitle: boolean;
  rememberForChat?: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const subtitle = useRef<HTMLParagraphElement>(null);

  useLayoutEffect(() => {
    const titleElement = heading.current;
    const connectionElement = subtitle.current;
    if (!rememberForChat || !titleElement || !connectionElement) return;
    const chatId = rememberForChat;
    const record = () => {
      const previous = readStorySidebarLayout(chatId);
      const desktop = !window.matchMedia('(max-width: 800px)').matches;
      // Keep geometry only. The session check can render placeholders before reading any chat content.
      const value = JSON.stringify({
        chatId, hasPicture, contextHasSubtitle,
        titleLines: (desktop && lineCount(titleElement)) || previous?.titleLines || 1,
        connectionLines: (desktop && lineCount(connectionElement)) || previous?.connectionLines || 1,
      });
      try {
        if (sessionStorage.getItem(layoutKey) !== value) sessionStorage.setItem(layoutKey, value);
      } catch { /* A later reload will use the default layout. */ }
    };
    record();
    const observer = new ResizeObserver(record);
    observer.observe(titleElement);
    observer.observe(connectionElement);
    return () => observer.disconnect();
  }, [rememberForChat, hasPicture, contextHasSubtitle]);

  return <><h1 ref={heading}>{title}</h1><p ref={subtitle}>{connection}</p></>;
}
