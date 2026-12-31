import type { WorkspaceView } from '../navigation';
import { type RefObject, useCallback, useEffect, useEffectEvent, useState } from 'react';
import type { SessionAccess } from './useSession';
import { changeSchema } from '../../../shared/changes';
import { observeServerEvents } from '../../platform/server-events';
import type { LauncherUpdate } from '../../../shared/launcher-update';
import { fullRefresh, scopeForChange, type RefreshScope, type ResumeRefresh } from './refresh-queue';

type Options = {
  access: SessionAccess;
  refresh: (scope?: RefreshScope, resume?: ResumeRefresh) => Promise<void>;
  selectedChat: RefObject<string | null>;
  visibleView: RefObject<WorkspaceView>;
  observedDraftChat: RefObject<string | null>;
  refreshDraft: (id: string) => Promise<void>;
  notifyDraft: (id: string, revision: number, observed: boolean) => void;
  refreshGuidance: (revision?: number) => void;
};

// Subscribe once per authenticated session. Branch navigation changes which
// notifications matter, without reopening the event stream.
export function useServerNotifications({
  access, refresh, selectedChat, visibleView, observedDraftChat, refreshDraft, notifyDraft, refreshGuidance,
}: Options) {
  const { session, connectionWarning, refreshSession, clearServerError, reportServerError } = access;
  const [serverConnection, setServerConnection] = useState(0);
  const [online, setOnline] = useState(false);
  const [launcherUpdate, setLauncherUpdate] = useState<LauncherUpdate | null>(null);
  const connected = online && !connectionWarning;
  const refreshRegeneration = useEffectEvent((id?: string, revision?: number) => {
    if (!id || id === selectedChat.current) refreshGuidance(revision);
  });
  const recoverConnection = useCallback(async () => {
    if (await refreshSession()) {
      if (observedDraftChat.current) void refreshDraft(observedDraftChat.current);
      await refresh();
    }
  }, [refreshSession, refresh, refreshDraft, observedDraftChat]);
  useEffect(() => {
    if (!connectionWarning) return;
    let checking = false;
    const timer = setInterval(() => {
      if (!checking) { checking = true; void recoverConnection().finally(() => { checking = false; }); }
    }, 2_000);
    return () => clearInterval(timer);
  }, [connectionWarning, recoverConnection]);
  useEffect(() => {
    if (!session?.authenticated) return;
    // Reading saved state must also work when the observer cannot connect.
    void refresh();
    const opened = () => {
      setServerConnection(value => value + 1);
      refreshRegeneration();
      setOnline(true); clearServerError(); void refresh();
      if (observedDraftChat.current) void refreshDraft(observedDraftChat.current);
    };
    const changed = (event: MessageEvent) => {
      let scope: RefreshScope | null = fullRefresh;
      try {
        const parsed = changeSchema.safeParse(JSON.parse(event.data));
        if (parsed.success) {
          const change = parsed.data;
          if (change.kind === 'regeneration-draft') refreshRegeneration(change.chatId, change.revision);
          if (change.kind === 'draft' && selectedChat.current === change.chatId) {
            notifyDraft(change.chatId, change.revision, observedDraftChat.current === change.chatId);
          }
          scope = scopeForChange(change, selectedChat.current, visibleView.current === 'story');
        }
      } catch { /* Unknown/older notifications reconcile from authoritative state. */ }
      if (scope) void refresh(scope);
    };
    const stopEvents = observeServerEvents(opened, () => { setOnline(false); void refreshSession(); }, changed, setLauncherUpdate);
    const resume = () => {
      const check = refreshSession();
      void refresh(fullRefresh, 'initial');
      return check;
    };
    const resumed = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      void resume().then(authenticated => {
        if (authenticated && observedDraftChat.current) void refreshDraft(observedDraftChat.current);
      });
    };
    window.addEventListener('pageshow', resumed);
    const visible = () => { if (document.visibilityState === 'visible') void resume(); };
    const offline = reportServerError;
    const online = () => { void recoverConnection(); };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    if (!navigator.onLine) offline();
    return () => {
      stopEvents();
      window.removeEventListener('pageshow', resumed);
      setOnline(false);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
    };
  }, [session?.authenticated, refresh, refreshDraft, notifyDraft, refreshSession, clearServerError, reportServerError, recoverConnection,
    observedDraftChat, selectedChat, visibleView]);
  return { online, serverConnection, connected, launcherUpdate };
}
