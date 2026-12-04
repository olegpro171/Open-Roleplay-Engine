import { useEffect, useRef, useState } from 'react';
import type { NumberedGenerationPage } from '../shared/contracts';
import { api, datasetChanged } from './api';
import { errorText, type MessageText } from './localization';

// The inspector is keyed by chat. Commit page navigation only when its page arrives.
export function useGenerationHistory(chatId: string, change: string, selectedId: string) {
  const [history, setHistory] = useState<{ key: string; data: NumberedGenerationPage } | null>(null);
  const [failure, setFailure] = useState<{ error: MessageText; page: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const page = history?.data.page ?? 1;
  const destination = useRef(1);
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
      const data = await api<NumberedGenerationPage>(`/chats/${chatId}/generations?${parameters}`, 'GET', undefined, controller.signal);
      if (current()) {
        destination.current = data.page;
        setHistory({ key: identity, data });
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
    void load(destination.current);
    return () => request.current?.abort();
  }, [identity]);

  const data = history?.data;
  return { page, totalPages: data?.totalPages ?? 1, items: data?.items ?? [], selected: data?.selected,
    missingSelected: history?.key === identity && data?.selected === null,
    loading, error: failure?.error, move: load, retry: () => void load(failure?.page ?? page) };
}
