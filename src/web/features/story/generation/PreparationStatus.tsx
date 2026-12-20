import { useEffect, useState, type ReactNode, type RefObject } from 'react';
import type { StoryPreparation } from '../../../../shared/transcript';
import { keepDraftFocus } from '../composer/ComposerNotices';
import { Icon } from '../../../ui/Icon';
import { t, useLocale } from '../../../localization/localization';

export function TranscriptNotices({ transcript, hasOlderTurns, children }: {
  transcript: RefObject<HTMLDivElement | null>;
  hasOlderTurns: boolean;
  children: ReactNode;
}) {
  const [olderControlVisible, setOlderControlVisible] = useState(false);
  useEffect(() => {
    if (!hasOlderTurns) return;
    const scroller = transcript.current;
    const control = scroller?.querySelector('[data-history-direction="older"]');
    if (!scroller || !control) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setOlderControlVisible(entry.isIntersecting);
    }, { root: scroller });
    observer.observe(control);
    return () => observer.disconnect();
  }, [hasOlderTurns, transcript]);
  return <div className="transcript-notices" data-older-control-visible={hasOlderTurns && olderControlVisible ? '' : undefined}>{children}</div>;
}

export function PreparationStatus({ preparation, forSuggestion, disabled, stop, openMemory }: {
  preparation: StoryPreparation;
  forSuggestion: boolean;
  disabled: boolean;
  stop: () => void;
  openMemory: () => void;
}) {
  useLocale();
  const { phase, retrying, deletionReviewToken, generationId, automatic } = preparation;
  const title = forSuggestion ? t('story_preparation.suggestion')
    : generationId ? t('story_preparation.reply')
    : automatic ? t('story_preparation.next_turn') : t('app.preparing_memory');
  const stopLabel = forSuggestion ? t('story_preparation.cancel_suggestion')
    : generationId ? t('story_preparation.cancel_reply') : t('story_preparation.stop');
  const activity = deletionReviewToken ? t('memory.preparation_deletion_waiting')
    : retrying ? t('story_preparation.retry_wait')
    : phase ? t(`repair_review.phase_${phase}`) : '';
  return <div className="inline-notice memory-preparation-status">
    <div className="preparation-progress" role="status" aria-atomic="true">
      {!deletionReviewToken && <span className="preparation-spinner" aria-hidden="true" />}
      <div>
        <strong className="notice-title">
          {deletionReviewToken && <Icon name="ErrorOutline" />}
          {title}
        </strong>
        {activity && <p>{activity}</p>}
      </div>
    </div>
    <div className="notice-action">
      {deletionReviewToken && <button type="button" className="secondary" disabled={disabled} onClick={openMemory}>{t('app.inspect_memory')}</button>}
      <button type="button" className="secondary" disabled={disabled} onMouseDown={keepDraftFocus} onClick={event => {
        if (event.detail === 0) document.getElementById('turn-input')?.focus({ preventScroll: true });
        stop();
      }}>{stopLabel}</button>
    </div>
  </div>;
}
