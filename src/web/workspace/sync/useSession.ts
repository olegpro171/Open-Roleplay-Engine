import { useCallback, useEffect, useRef, useState } from 'react';
import { api, datasetChanged } from '../../platform/api';

export type Session = { desktop: boolean; setupRequired: boolean; authenticated: boolean };

export function useSession(invalidateSession: () => void) {
  const [dataChanged, setDataChanged] = useState(datasetChanged);
  useEffect(() => {
    const changed = () => setDataChanged(true);
    window.addEventListener('ore-dataset-changed', changed);
    return () => window.removeEventListener('ore-dataset-changed', changed);
  }, []);
  const [session, setSession] = useState<Session | null>(null);
  const [connectionWarning, setConnectionWarning] = useState<'visible' | 'dismissed' | null>(null);
  const reportServerError = useCallback(() => setConnectionWarning(current => current ?? 'visible'), []);
  const clearServerError = useCallback(() => setConnectionWarning(null), []);
  const sessionRead = useRef<Promise<boolean> | null>(null);
  const refreshSession = useCallback((afterAuthChange = false) => {
    if (sessionRead.current && !afterAuthChange) return sessionRead.current;
    const read = api<Session>('/session', 'GET', undefined, AbortSignal.timeout(5_000)).then(current => {
      if (sessionRead.current !== read) return false;
      if (!current.authenticated) invalidateSession();
      setSession(current);
      clearServerError();
      return current.authenticated;
    }).catch(() => {
      if (sessionRead.current === read) reportServerError();
      return false;
    }).finally(() => {
      if (sessionRead.current === read) sessionRead.current = null;
    });
    sessionRead.current = read;
    return read;
  }, [clearServerError, reportServerError, invalidateSession]);
  useEffect(() => { void refreshSession(); }, [refreshSession]);

  return {
    session, dataChanged, connectionWarning, refreshSession, reportServerError, clearServerError,
    dismissWarning: () => setConnectionWarning(current => current === 'visible' ? 'dismissed' : current),
  };
}

export type SessionAccess = ReturnType<typeof useSession>;
