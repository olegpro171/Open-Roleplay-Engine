import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ScrollFollow } from './scroll-follow';

type Anchor = { turnId: string; offset: number; progress: number; width: number };

// Keep the visible turn and the reading position within it stable as text reflows.
export function useTranscriptScroll(chatId: string | null, content: unknown) {
  const transcript = useRef<HTMLDivElement>(null);
  const anchor = useRef<Anchor | null>(null);
  const follow = useRef(new ScrollFollow()).current;
  const previousChat = useRef<string | null>(null);
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const captureRef = useRef<(forceAnchor?: boolean) => void>(() => {});
  const restoreRef = useRef<(trackMovement?: boolean) => void>(() => {});
  function captureScroll() { captureRef.current(false); }
  function restoreScroll() { restoreRef.current(false); }
  function preservePosition(holdAnchor = false) {
    captureRef.current();
    if (holdAnchor) follow.following = false;
  }
  function followingLatest() { return follow.following; }

  function scrollToLatest() {
    follow.following = true;
    const node = transcript.current;
    if (node) follow.scrollToEnd(node);
    setAwayFromLatest(false);
  }

  useLayoutEffect(() => {
    const node = transcript.current;
    const frame = node?.parentElement;
    const conversation = frame?.parentElement;
    if (!node || !frame || !conversation || !chatId) return;
    if (previousChat.current !== chatId) {
      previousChat.current = chatId;
      anchor.current = null;
      follow.following = true;
    }
    follow.rememberPosition(node);
    let width = node.clientWidth;
    let height = node.clientHeight;
    let viewportHeight: number | undefined;
    let footerHeight: number | undefined;
    const syncLayout = () => {
      // Native text replacement can briefly shrink the composer before the
      // input event. Let only the padding depend on it. Growing the scrollport
      // in that interval would clamp scrollTop and look like a manual scroll.
      const bottom = conversation.getBoundingClientRect().bottom;
      const bounds = frame.getBoundingClientRect();
      const viewport = Math.max(0, bottom - bounds.top);
      const footer = Math.max(0, bottom - bounds.bottom);
      if (viewport !== viewportHeight) {
        viewportHeight = viewport;
        node.style.setProperty('--transcript-height', `${viewport}px`);
      }
      if (footer !== footerHeight) {
        footerHeight = footer;
        frame.style.setProperty('--composer-stack-height', `${footer}px`);
      }
    };
    const turns = () => Array.from(node.querySelectorAll<HTMLElement>('[data-turn-id]'));
    const updateLatestButton = () => {
      // Keep the floating action clear of the turn controls near the bottom.
      setAwayFromLatest(node.scrollHeight - node.scrollTop - node.clientHeight >= 80);
    };
    const captureAnchor = () => {
      const top = node.getBoundingClientRect().top;
      const turn = turns().find(turn => turn.getBoundingClientRect().bottom > top);
      const turnId = turn?.dataset.turnId;
      if (turn && turnId) {
        const rect = turn.getBoundingClientRect();
        const offset = top - rect.top;
        anchor.current = { turnId, offset, progress: offset / rect.height, width: node.clientWidth };
      }
    };
    const capture = (forceAnchor = true) => {
      if (follow.readMovement(node) || forceAnchor) captureAnchor();
    };
    const restore = (trackMovement = true) => {
      // A wider layout may already have clamped the reader to the end. Read
      // it before a shorter viewport or taller footer extends the range again.
      if (trackMovement) capture(false);
      syncLayout();
      width = node.clientWidth;
      height = node.clientHeight;
      if (follow.following) follow.scrollToEnd(node);
      else if (anchor.current) {
        const savedAnchor = anchor.current;
        const turn = turns().find(turn => turn.dataset.turnId === savedAnchor.turnId);
        if (turn) {
          const rect = turn.getBoundingClientRect();
          const widthChanged = savedAnchor.width !== width;
          // Appending text can grow this same turn. Scaling the offset in that
          // case would move the reader down even with follow paused.
          const offset = widthChanged || savedAnchor.offset >= rect.height
            ? rect.height * savedAnchor.progress : savedAnchor.offset;
          const adjustment = rect.top - node.getBoundingClientRect().top + offset;
          if (adjustment !== 0) node.scrollTop += adjustment;
          if (widthChanged) captureAnchor();
        }
      }
      if (!follow.following) follow.rememberPosition(node);
      updateLatestButton();
    };
    const onScroll = () => {
      // A resize can dispatch a scroll event before ResizeObserver runs.
      if (width !== node.clientWidth || height !== node.clientHeight) restore();
      else if (follow.readMovement(node)) {
        captureAnchor();
        updateLatestButton();
      }
    };
    captureRef.current = capture;
    restoreRef.current = restore;
    restore();
    capture();
    const observer = new ResizeObserver(() => restore());
    observer.observe(node);
    observer.observe(frame);
    observer.observe(conversation);
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      observer.disconnect();
      node.removeEventListener('scroll', onScroll);
      captureRef.current = () => {};
      restoreRef.current = () => {};
    };
  }, [chatId, follow]);

  const jumpToTurn = useCallback((turnId: string, focusMatch = false) => {
    const node = transcript.current;
    const turn = node?.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(turnId)}"]`);
    if (!node || !turn) return;
    // Align through the same transcript-only scroll path as anchor restoration.
    // scrollIntoView can also scroll the overflow-hidden document in WebKit.
    follow.following = false;
    const mark = focusMatch && turn.querySelector<HTMLElement>('mark.story-search-match');
    const rect = turn.getBoundingClientRect();
    const offset = mark ? Math.max(0, mark.getBoundingClientRect().top - rect.top - (node.parentElement?.clientHeight ?? node.clientHeight) / 3) : 0;
    anchor.current = { turnId, offset, progress: rect.height ? offset / rect.height : 0, width: node.clientWidth };
    if (mark) mark.focus({ preventScroll: true });
    restoreRef.current(false);
    // Near the end the scroller can clamp the requested alignment.
    captureRef.current();
  }, [follow]);

  useLayoutEffect(() => {
    const node = transcript.current;
    if (!node || !chatId) return;
    // Lazy images can change a turn's height after its Markdown has rendered.
    // Observe only the bounded mounted window, including newly loaded pages.
    const observer = new ResizeObserver(() => restoreRef.current());
    node.querySelectorAll<HTMLElement>('[data-turn-id]').forEach(turn => observer.observe(turn));
    return () => observer.disconnect();
  }, [content, chatId]);
  return { transcript, awayFromLatest, scrollToLatest, preservePosition, followingLatest, jumpToTurn, captureScroll, restoreScroll };
}
