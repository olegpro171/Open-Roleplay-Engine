import { useEffect, useState } from 'react';

export type OutcomeId = { id: 'regeneration' | 'preparation' | 'guidance'; occurrence: string };

export type OutcomeReceipts = ReturnType<typeof useAcknowledgedOutcomes>;
function outcomeKey(scope: string, notice: OutcomeId) {
  return `${scope}${notice.id}:${notice.occurrence}`;
}

export function useAcknowledgedOutcomes(scope: string | null) {
  // Each attempt has its own receipt. A delayed dismissal in another tab
  // cannot overwrite the acknowledgement of a newer attempt.
  const [acknowledged] = useState(() => new Map<string, boolean>());
  const [, refreshOutcomes] = useState(0);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== null && !acknowledged.has(event.key)) return;
      if (event.storageArea !== localStorage) return;
      if (event.key === null) acknowledged.clear();
      else acknowledged.delete(event.key);
      refreshOutcomes(value => value + 1);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [acknowledged]);

  function has(notice: OutcomeId) {
    if (!scope) return false;
    const key = outcomeKey(scope, notice);
    if (!acknowledged.has(key)) {
      try { acknowledged.set(key, localStorage.getItem(key) === '1'); }
      catch { acknowledged.set(key, false); }
    }
    return acknowledged.get(key) === true;
  }
  function acknowledge(notice: OutcomeId) {
    if (!scope) return;
    const key = outcomeKey(scope, notice);
    try { localStorage.setItem(key, '1'); } catch { /* Keep the acknowledgement in memory. */ }
    acknowledged.set(key, true);
    refreshOutcomes(value => value + 1);
  }
  return { has, acknowledge };
}
