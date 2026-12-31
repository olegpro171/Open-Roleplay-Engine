import { RequestSourcePicker, attemptLabel } from './RequestHistoryPicker';
import { useRequestSource } from './useRequestHistory';
import { requestWireBody } from '../../../shared/chatgpt';
import { ReadFailure } from '../../ui/InlineNotice';
import { lazy, Suspense, useMemo, useState, type ReactNode } from 'react';
import type { RequestPreview } from '../../../shared/contracts';
import { t, useLocale } from '../../localization/localization';

const TextComparison = lazy(() => import('../../ui/TextComparison').then(module => ({ default: module.TextComparison })));

function CompareBodies({ saved, target, label }: { saved: RequestPreview; target: RequestPreview; label: string }) {
  useLocale();
  const original = useMemo(() => JSON.stringify(requestWireBody(saved), null, 2), [saved]);
  const next = useMemo(() => JSON.stringify(requestWireBody(target), null, 2), [target]);
  return <Suspense fallback={<p role="status">{t('inspector.loading_compare')}</p>}>
    <TextComparison initiallyCollapsed original={original} value={next}
      originalLabel={t('inspector.saved')} modifiedLabel={label} />
  </Suspense>;
}

export function CompareRequests({ chatId, change, from, request, live, liveStatus }: {
  chatId: string; change: string; from: string; request: RequestPreview; live: RequestPreview | null; liveStatus: ReactNode;
}) {
  useLocale();
  const [targetId, setTargetId] = useState('');
  const { history, selected: target, saved } = useRequestSource(chatId, change, targetId);
  const body = targetId ? saved.result?.saved?.request : live;
  const error = saved.result?.error || history.error;
  const label = target ? attemptLabel(target) : t(targetId ? 'inspector.saved' : 'inspector.next_story_request');
  return <>
    <h2>{t('inspector.compare_bodies')}</h2>
    <RequestSourcePicker history={history} selectedId={targetId} compareFrom={from} label={label} select={setTargetId} />
    {body ? <CompareBodies saved={request} target={body} label={label} /> : !targetId ? liveStatus
      : error ? <ReadFailure message={error} retry={saved.result?.error ? saved.retry : history.retry} />
      : <p role="status">{t(history.missingSelected ? 'errors.saved_response_request_not_found' : 'inspector.loading_saved')}</p>}
  </>;
}
