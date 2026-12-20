import { useBranchReads } from '../../workspace/sync/retained-reads';
import { useEffect, useRef, useState } from 'react';
import type { InspectorHistoryPage } from '../../../shared/request-history';
import { api, datasetChanged } from '../../platform/api';
import { errorText, type MessageText } from '../../localization/localization';

// The inspector is keyed by chat. Commit page navigation only when its page arrives.
export function useRequestHistory(chatId: string, change: string, selectedId: string) {
  const retained = useBranchReads().history;
  const cached = retained.get(change);
  const [history, setHistory] = useState<{ key: string; data: InspectorHistoryPage } | null>(() => cached ? { key: change, data: cached } : null);
  const [failure, setFailure] = useState<{ error: MessageText; page: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const page = history?.data.page ?? 1;
  const knownMissing = useRef<string | undefined>(undefined);
  const destination = useRef(cached?.page ?? 1);
  const identity = JSON.stringify([chatId, change, selectedId]);
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const request = useRef<AbortController | null>(null);

  async function load(target: number) {
    destination.current = target;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setFailure(null);
    const current = () => !controller.signal.aborted && currentIdentity.current === identity && !datasetChanged();
    try {
      const parameters = new URLSearchParams({ page: String(target) });
      if (selectedId) parameters.set('selected', selectedId);
      const data = await api<InspectorHistoryPage>(`/chats/${chatId}/requests?${parameters}`, 'GET', undefined, controller.signal);
      if (current()) {
        destination.current = data.page;
        knownMissing.current = data.selected === null ? identity : undefined;
        retained.save(change, data);
        setHistory({ key: change, data });
      }
    } catch (cause) {
      if (current()) setFailure({ error: errorText(cause), page: target });
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (current()) setLoading(false);
      }
    }
  }
  useEffect(() => {
    const page = history?.key === change ? history.data : undefined;
    if (page && (!selectedId || page.items.some(item => item.id === selectedId) || page.selected?.id === selectedId)) {
      setLoading(false);
      setFailure(null);
      destination.current = page.page;
    } else {
      void load(destination.current);
    }
    return () => request.current?.abort();
  }, [identity]);

  const data = history?.data;
  return { page, totalPages: data?.totalPages ?? 1, items: data?.items ?? [], selected: data?.selected,
    missingSelected: knownMissing.current === identity,
    loading, error: failure?.error, move: load, retry: () => void load(failure?.page ?? page) };
}
