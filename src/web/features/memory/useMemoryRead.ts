import type { StorySnapshot } from '../../../shared/transcript';
import type { SessionAccess } from '../../workspace/sync/useSession';
import type { WorkspaceTab } from '../../workspace/navigation';
import type { BranchReads } from '../../workspace/sync/retained-reads';
import { useRetainedRead } from '../../workspace/sync/useRetainedRead';
import { formatMessage } from '../../localization/localization';
import { useLayoutEffect, useRef } from 'react';
import type { MemorySnapshot } from '../../../shared/contracts';
import { api } from '../../platform/api';

type Options = {
  snapshot: StorySnapshot | null;
  chatId: string | null;
  tab: WorkspaceTab;
  access: SessionAccess;
  branchReads: BranchReads;
  toolRefresh: number;
};

export function useMemoryRead({ snapshot, chatId, tab, access, branchReads, toolRefresh }: Options) {
  const { session, dataChanged } = access;
  const memoryKey = snapshot && snapshot.id === chatId && tab === 'memory' && session?.authenticated && !dataChanged
    ? JSON.stringify([snapshot.revision, snapshot.memory.revision, toolRefresh]) : null;
  const memoryRead = useRetainedRead(branchReads.memory, memoryKey, async signal => ({
    snapshot: await api<MemorySnapshot>(`/chats/${chatId}/tools?detail=memory`, 'GET', undefined, signal), refreshId: toolRefresh,
  }), { fallback: 'app.cannot_load_chat_tools' });
  // Keep the currently open Memory editor available to copy after a dataset replacement.
  const displayedMemory = useRef<typeof memoryRead.value>(undefined);
  const displayed = dataChanged && tab === 'memory' && displayedMemory.current?.snapshot.id === chatId
    ? displayedMemory.current : memoryRead.value ?? memoryRead.previous;
  const toolSnapshot = displayed?.snapshot;
  useLayoutEffect(() => { displayedMemory.current = tab === 'memory' ? displayed : undefined; }, [tab, displayed]);
  const toolError = formatMessage(memoryRead.error);
  return { displayed, toolSnapshot, toolError, current: Boolean(memoryRead.value), retry: memoryRead.retry };
}

export type MemoryRead = ReturnType<typeof useMemoryRead>;
