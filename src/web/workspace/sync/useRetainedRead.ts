import { useEffect, useEffectEvent, useState } from 'react';
import { datasetChanged } from '../../platform/api';
import { errorText, message, type MessageText } from '../../localization/localization';
import type { MessageKey } from '../../../shared/localization';
import type { RecentReads } from './retained-reads';

// The caller's key identifies every input that can change the successful result.
// A mounted view may display an oversized value, but revisiting must read it again.
export function useRetainedRead<T>(cache: RecentReads<T>, key: string | null, read: (signal: AbortSignal) => Promise<T>,
  { retain = true, fallback = 'app.the_request_failed' }: { retain?: boolean; fallback?: MessageKey } = {}) {
  const load = useEffectEvent(read);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ cache: RecentReads<T>; key: string; value: T }>();
  const [failure, setFailure] = useState<{ cache: RecentReads<T>; key: string; error: MessageText }>();
  const stored = key !== null && retain ? cache.get(key) : undefined;
  useEffect(() => {
    setFailure(undefined);
    const saved = key !== null && retain ? cache.get(key) : undefined;
    if (key === null || saved !== undefined || datasetChanged()) {
      setResult(key !== null && saved !== undefined ? { cache, key, value: saved } : undefined);
      return;
    }
    const controller = new AbortController();
    void load(controller.signal).then(value => {
      if (controller.signal.aborted || datasetChanged()) return;
      if (retain) cache.save(key, value);
      setResult({ cache, key, value });
    }).catch(cause => {
      if (!controller.signal.aborted && !datasetChanged()) setFailure({ cache, key, error: errorText(cause, message(fallback)) });
    });
    return () => controller.abort();
  }, [cache, key, attempt, retain, fallback]);
  const local = result?.cache === cache ? result : undefined;
  return { value: stored !== undefined ? stored : (local && local.key === key ? local.value : undefined),
    previous: key !== null ? local?.value : undefined,
    error: failure?.cache === cache && failure.key === key ? failure.error : undefined,
    retry: () => setAttempt(value => value + 1) };
}
