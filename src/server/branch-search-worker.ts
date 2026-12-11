import Database from 'better-sqlite3';
import { AppError } from '../core/errors.js';
import { searchBranch } from '../persistence/branch-search.js';
import type { BranchSearchResult, BranchSearchTask } from './branch-search-work.js';

process.once('disconnect', () => process.exit(process.exitCode ?? 0));
process.once('message', ({ database, chatId, query }: BranchSearchTask) => {
  const respond = (result: BranchSearchResult) => process.send?.(result);
  try {
    const sqlite = new Database(database, { readonly: true, fileMustExist: true });
    try { respond({ page: searchBranch(sqlite, chatId, query) }); }
    finally { sqlite.close(); }
  } catch (error) {
    if (error instanceof AppError && error.localized) respond({ status: error.status, code: error.code, localized: error.localized });
    else process.exitCode = 1;
  } finally { process.disconnect?.(); }
});
