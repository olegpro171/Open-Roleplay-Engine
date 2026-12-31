import type { Store } from '../persistence/store.js';
import type { BranchRegexSearch } from './branch-search-work.js';
import type { GenerationCoordinator } from './coordinator.js';
import { executeLibrary } from './operator-library.js';
import { inspectOperator } from './operator-inspection.js';
import { executeRead, readActions } from './operator-reads.js';
import { waitForOperation } from './operator-wait.js';
import { searchLibrary, searchStories } from './operator-search.js';
import { requestStatus } from './command-schemas.js';

export type LocalCommand = {
  action: string; write: boolean; chatId?: string; id?: string; input: Record<string, unknown>; signal: AbortSignal;
};

// Internal actions use the same store and coordinators as the web handlers.
// Never register these paths on either HTTP listener.
export function executeLocal(store: Store, coordinator: GenerationCoordinator, regex: BranchRegexSearch, command: LocalCommand) {
  const { action, chatId, input, signal } = command;
  signal.throwIfAborted();
  if (Object.hasOwn(readActions, action)) return executeRead(store, action, command);
  if (action === 'wait_for_operation') return waitForOperation(store, coordinator, input, signal);
  if (action === 'request_status') return store.operatorRequests.lookup(requestStatus.parse(input));
  if (chatId && ['compare_generations', 'inspect_lore', 'analyze_prompt'].includes(action)) {
    return inspectOperator(store, coordinator, chatId, action, input, signal);
  }
  if (action === 'search' && chatId) return searchStories(store, regex, chatId, input, signal);
  if (action === 'search_library') return searchLibrary(store, input);
  const result = executeLibrary(store, action, command);
  if (command.write) coordinator.changed({ kind: 'library' });
  return result;
}
