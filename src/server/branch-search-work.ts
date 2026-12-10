import { fork } from 'node:child_process';
import type Database from 'better-sqlite3';
import { AppError } from '../core/errors.js';
import type { BranchSearchPage, BranchSearchQuery } from '../shared/branch-search.js';
import { message, type LocalizedMessage } from '../shared/localization.js';

export type BranchSearchTask = { database: string | Buffer; chatId: string; query: BranchSearchQuery };
export type BranchSearchResult = { page: BranchSearchPage } | { status: number; code: string; localized: LocalizedMessage };

/** Run user-supplied patterns off the HTTP event loop. The child owns its SQLite read transaction. */
export class BranchRegexSearch {
  private active = 0;
  private shutdown = new AbortController();

  async read(sqlite: Database.Database, chatId: string, query: BranchSearchQuery, disconnect: AbortSignal): Promise<BranchSearchPage> {
    const signal = AbortSignal.any([this.shutdown.signal, disconnect]);
    const cancelled = () => new AppError(409, 'search_cancelled', message('search.failed'));
    if (signal.aborted) throw cancelled();
    if (this.active >= 2) throw new AppError(503, 'search_regex_busy', message('search.regex_busy'));
    // File-backed searches stream from a read-only handle, including committed WAL data.
    // An anonymous database has no file for the child to open.
    const task: BranchSearchTask = { database: sqlite.memory ? sqlite.serialize() : sqlite.name, chatId, query };
    const source = import.meta.url.endsWith('.ts');
    const script = new URL(source ? './branch-search-worker.ts' : './branch-search-worker.js', import.meta.url);
    const child = fork(script, [], { execArgv: source ? ['--import', 'tsx'] : [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' });
    this.active++;
    try {
      return await new Promise<BranchSearchPage>((resolve, reject) => {
        let result: BranchSearchResult | undefined;
        let timedOut = false;
        const abort = () => { child.kill('SIGKILL'); };
        signal.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(() => { timedOut = true; abort(); }, 4000);
        child.once('message', (response: BranchSearchResult) => { result = response; });
        child.once('error', abort);
        child.once('close', code => {
          clearTimeout(timer);
          signal.removeEventListener('abort', abort);
          if (signal.aborted) reject(cancelled());
          else if (timedOut) reject(new AppError(422, 'search_regex_timeout', message('search.regex_timeout')));
          else if (code !== 0 || !result) reject(new AppError(500, 'search_regex_failed', message('search.failed')));
          else if ('page' in result) resolve(result.page);
          else reject(new AppError(result.status, result.code, result.localized));
        });
        child.send(task, error => { if (error) abort(); });
      });
    } finally { this.active--; }
  }

  close() { this.shutdown.abort(); }
}
