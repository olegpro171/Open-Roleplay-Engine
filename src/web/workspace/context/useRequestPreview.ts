import { useEffect, useRef, useState } from 'react';
import type { RequestEstimate, RequestPreview, TurnInstruction } from '../../../shared/contracts';
import { requestEstimate } from '../../../shared/contracts';
import type { StorySnapshot } from '../../../shared/transcript';
import { api, datasetChanged } from '../../platform/api';
import { errorText, type MessageText } from '../../localization/localization';
import type { RecentReads } from '../sync/retained-reads';

type Inspection = {
  owner: RecentReads<RequestEstimate>; chatId: string | null; key: string; estimateRevision?: number;
  estimate: RequestEstimate | null; request: RequestPreview | null; error: MessageText;
};

export function useRequestPreview(estimates: RecentReads<RequestEstimate>, snapshot: StorySnapshot | null, draft: string, enabled: boolean, full: boolean, instruction?: TurnInstruction) {
  const pending = snapshot?.latestTurn?.complete === false;
  // The next composer draft is not part of the pending turn's model input.
  const input = pending || instruction || !draft.trim() ? '' : draft;
  const continuationTurnId = instruction?.kind === 'continuation' ? instruction.turnId : undefined;
  const opening = instruction?.kind === 'opening';
  const [settled, setSettled] = useState('');
  const inputReady = !input || input === settled;
  const [retry, setRetry] = useState(0);
  const [inspection, setInspection] = useState<Inspection>({ owner: estimates, chatId: null, key: '', estimate: null, request: null, error: '' });
  const cached = useRef(inspection);
  useEffect(() => {
    const empty = { owner: estimates, chatId: null, key: '', estimate: null, request: null, error: '' };
    cached.current = empty;
    setInspection(empty);
  }, [estimates]);
  const key = JSON.stringify([snapshot?.id, snapshot?.revision, snapshot?.memory.revision, snapshot?.connection, input, instruction, retry]);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(input), 1000);
    return () => clearTimeout(timer);
  }, [input]);
  useEffect(() => {
    if (!full && cached.current.request) {
      const released = { ...cached.current, request: null };
      cached.current = released;
      setInspection(released);
    }
    if (!enabled || !snapshot?.connection || !inputReady) return;
    const previous = cached.current;
    if (previous.key === key && !previous.error && (!full || previous.request)) return;
    const saved = estimates.get(key);
    if (!full && saved) {
      const next = { owner: estimates, chatId: snapshot.id, key, estimateRevision: snapshot.revision, estimate: saved, request: null, error: '' };
      cached.current = next;
      setInspection(next);
      return;
    }
    const controller = new AbortController();
    void api<RequestPreview | RequestEstimate>(`/chats/${snapshot.id}/preview`, 'POST', {
      revision: snapshot.revision, inspection: true, detail: full ? 'full' : 'estimate',
      ...(opening ? { opening: true } : continuationTurnId ? { continuationTurnId } : !pending ? { text: input } : {}),
    }, controller.signal).then(result => {
      if (controller.signal.aborted || datasetChanged()) return;
      const estimate = 'body' in result ? requestEstimate(result) : result;
      estimates.save(key, estimate);
      const next = { owner: estimates, chatId: snapshot.id, key, estimateRevision: snapshot.revision, estimate, request: 'body' in result ? result : null, error: '' };
      cached.current = next;
      setInspection(next);
    }).catch(error => {
      if (controller.signal.aborted || datasetChanged()) return;
      const retained = cached.current.chatId === snapshot.id ? cached.current : null;
      const next = { owner: estimates, chatId: snapshot.id, key, estimateRevision: retained?.estimateRevision,
        estimate: retained?.estimate ?? null, request: retained?.request ?? null, error: errorText(error) };
      cached.current = next;
      setInspection(next);
    });
    return () => controller.abort();
  }, [estimates, key, inputReady, enabled, full]);
  const matching = inspection.owner === estimates && inspection.chatId === snapshot?.id;
  const savedEstimate = estimates.get(key);
  const exact = matching && inspection.key === key && !inspection.error;
  return {
    estimate: savedEstimate ?? (matching ? inspection.estimate : null),
    estimateCurrent: Boolean(savedEstimate || (exact && inspection.estimate)),
    estimateAtRevision: Boolean(savedEstimate || (matching && inspection.estimate && inspection.estimateRevision === snapshot?.revision)),
    request: matching ? inspection.request : null,
    current: (!full && Boolean(savedEstimate)) || (exact && (!full || Boolean(inspection.request))),
    error: matching && inspection.key === key ? inspection.error : '',
    retry: () => setRetry(value => value + 1),
  };
}
