import { ReadFailure } from '../../../ui/InlineNotice';
import { useBranchReads } from '../../../workspace/sync/retained-reads';
import { useRetainedRead } from '../../../workspace/sync/useRetainedRead';
import { openModal } from '../../../ui/dialogs/dialog-focus';
import { ModalDialog } from '../../../ui/dialogs/ModalDialog';
import { t, useLocale } from '../../../localization/localization';
import { Icon } from '../../../ui/Icon';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../../../platform/api';
import { ScrollFollow } from './scroll-follow';
import type { StreamPhase } from '../../../../shared/contracts';

export type ReasoningProps = { text: string; live: boolean; chatId: string; generationId: string; length: number };

const progressLabels = {
  connecting: 'app.waiting_for_first_token',
  processing: 'repair_review.phase_processing',
  reasoning: 'app.reasoning',
  generating: 'repair_review.phase_generating',
} as const;

export function GenerationProgress({ streaming, preparing, phase = 'connecting' }: {
  streaming: boolean; preparing?: boolean; phase?: StreamPhase;
}) {
  useLocale();
  const showCaret = streaming || (!preparing && phase === 'reasoning');
  return <>
    {!streaming && <span className="muted" role="status">
      {t(preparing ? 'app.preparing_memory' : progressLabels[phase])}
    </span>}
    {showCaret && <span className="cursor" aria-label={t('app.generating')} />}
  </>;
}

export function ReasoningPreview({ text }: { text: string }) {
  useLocale();
  return <div className="reasoning-preview" aria-label={t("reasoning.latest_model_reasoning")}>
    <span className="reasoning-heading">{t("reasoning.reasoning")}</span>
    <span className="reasoning-tail"><span>{text.replace(/(?:\r\n|[\r\n]){1,2}$/, '')}</span></span>
  </div>;
}

export function ReasoningDialog({ text: preview, live, chatId, generationId, length, close }: ReasoningProps & { close: () => void }) {
  useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const stream = useRef<HTMLDivElement>(null);
  const latestButton = useRef<HTMLButtonElement>(null);
  const follow = useRef(new ScrollFollow()).current;
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const cache = useBranchReads().reasoning;
  const key = JSON.stringify([generationId, live, length, preview]);
  const read = useRetainedRead(cache, key, async signal =>
    (await api<{ text: string }>(`/chats/${chatId}/generations/${generationId}/reasoning`, 'GET', undefined, signal)).text,
    { retain: !live, fallback: 'reasoning.could_not_load_reasoning' });
  const last = useRef<{ id: string; text: string } | null>(null);
  useLayoutEffect(() => {
    if (read.value !== undefined) last.current = { id: generationId, text: read.value };
  }, [generationId, read.value]);
  const text = read.value ?? (last.current?.id === generationId ? last.current.text : null);
  const titleId = useId();

  function updateLatestAction(node: HTMLDivElement) {
    if (follow.following && latestButton.current === document.activeElement) node.focus({ preventScroll: true });
    setAwayFromLatest(!follow.following);
  }
  function latest() {
    const node = stream.current;
    if (!node) return;
    follow.scrollToEnd(node);
    updateLatestAction(node);
  }
  useLayoutEffect(() => openModal(dialog.current), []);
  useLayoutEffect(() => {
    const node = stream.current;
    if (!node) return;
    follow.readMovement(node);
    if (follow.following) follow.scrollToEnd(node);
    updateLatestAction(node);
  }, [follow, text]);

  return createPortal(<ModalDialog ref={dialog} className="reasoning-dialog" aria-labelledby={titleId} onDismiss={close}>
    <header className="reasoning-dialog-heading"><h2 id={titleId}>{t("reasoning.model_reasoning")}</h2><button type="button" className="secondary" onClick={close} title={t("reasoning.close")}><Icon name="Close" /><span className="sr-only">{t("reasoning.close")}</span></button></header>
    {read.error && <ReadFailure message={read.error} retry={read.retry} label={t('reasoning.retry')} />}
    <div className="reasoning-stream prose" ref={stream} tabIndex={0} aria-label={t("reasoning.model_reasoning_stream")} onScroll={event => {
      if (follow.readMovement(event.currentTarget)) updateLatestAction(event.currentTarget);
    }}>{text ?? t("reasoning.loading_reasoning")}</div>
    <footer className="reasoning-dialog-footer">
      <span>{live ? t("reasoning.live_reasoning") : t("reasoning.saved_reasoning")}</span>
      <button ref={latestButton} type="button" className="quiet" inert={!awayFromLatest} onClick={latest}>
        {t("reasoning.latest_reasoning")}<Icon name="ArrowLongBottom" />
      </button>
    </footer>
  </ModalDialog>, document.body);
}
