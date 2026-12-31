import type { WorkspaceSnapshots } from './useWorkspaceSnapshots';
import { type MessageText, formatMessage, errorText, message as msg } from '../../localization/localization';
import { useCallback, useState } from 'react';
import { datasetChanged } from '../../platform/api';
import { type RefreshQueue, workspaceRefresh } from './refresh-queue';

// A successful action is followed by workspace reconciliation. An action
// failure is reported centrally and still requests a fresh snapshot.
export type RunCommand = (action: () => Promise<unknown>) => Promise<boolean>;

type AppFailure =
  | { kind: 'loading'; message: MessageText; timedOut?: string[] }
  | { kind: 'action'; message: MessageText; guidanceDismissal?: string };

export function useWorkspaceCommands(refreshQueue: RefreshQueue, { libraryCache, snapshotRef }: WorkspaceSnapshots) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AppFailure | null>(null);
  const error = formatMessage(failure?.message);
  const reportLoadFailure = useCallback((message: MessageText, timedOut?: string[]) => {
    // A failed background read must not replace the action the user needs to resolve.
    setFailure(current => {
      if (current?.kind === 'action') return current;
      return { kind: 'loading', message, timedOut: timedOut && [...new Set([...(current?.timedOut ?? []), ...timedOut])] };
    });
  }, []);

  function reconcileTimeouts(requiredReads: Map<string, boolean>, storyPath: string | null) {
    setFailure(current => {
      if (current?.kind !== 'loading' || !current.timedOut) return current;
      const remaining = current.timedOut.filter(path => !requiredReads.get(path) && (!path.startsWith('/chats/') || path === storyPath));
      if (remaining.length === 0) return null;
      return remaining.length === current.timedOut.length ? current : { ...current, timedOut: remaining };
    });
  }

  const execute = useCallback(async <T>(action?: () => Promise<T>, observed?: (result: T) => boolean): Promise<boolean> => {
    setBusy(true); setFailure(null);
    try {
      // Some dialogs handle validation and commit locally. They still need a
      // fresh workspace batch before another action can use the library.
      let confirmed: (() => boolean) | undefined;
      if (action) {
        const result = await action();
        if (observed) confirmed = () => observed(result);
      }
      await refreshQueue.requestBatch(workspaceRefresh, confirmed);
      return true;
    } catch (error) {
      setFailure({ kind: 'action', message: errorText(error, msg("app.the_request_failed")) });
      await refreshQueue.requestBatch(workspaceRefresh);
      return false;
    } finally { setBusy(false); }
  }, [refreshQueue]);

  const command: RunCommand = execute;
  const branchCommand = useCallback((id: string, action: () => Promise<{ revision: number }>) => {
    return execute(action, ({ revision }) => {
      const story = snapshotRef.current;
      const branch = libraryCache.current?.chats.find(branch => branch.id === id);
      return !datasetChanged() && story?.id === id && story.revision >= revision && Boolean(branch && branch.revision >= revision);
    });
  }, [execute, snapshotRef, libraryCache]);

  return {
    command, branchCommand, reconcileChange: () => execute(),
    busy, setBusy, failure, error, setFailure, reportLoadFailure, reconcileTimeouts,
  };
}

export type WorkspaceCommands = ReturnType<typeof useWorkspaceCommands>;
