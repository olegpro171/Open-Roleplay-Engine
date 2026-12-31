import { fullRefresh, mergeRefreshRequests, type RefreshRequest } from './refresh-queue';

export type PageRequest = {
  controller: AbortController;
  kind: 'latest' | 'search' | 'history';
};

// A page takes precedence over an ordinary refresh. Keep all scopes that
// arrive during paging, even if another page takes over before it settles.
export class StoryReadCoordinator {
  private active: symbol | PageRequest | null = null;
  private deferred: RefreshRequest | null = null;

  constructor(private readonly showPage: (page: PageRequest | null) => void) {}

  get page() { return typeof this.active === 'symbol' ? null : this.active; }
  get refreshPending() { return this.deferred !== null; }

  beginRefresh(request: RefreshRequest) {
    if (this.page) {
      this.deferred = mergeRefreshRequests(this.deferred, request);
      return null;
    }
    const read = Symbol();
    this.active = read;
    return read;
  }

  beginPage(kind: PageRequest['kind']) {
    this.page?.controller.abort();
    const page = { controller: new AbortController(), kind };
    this.active = page;
    this.showPage(page);
    return page;
  }

  isCurrent(read: symbol | PageRequest) {
    return this.active === read && (typeof read === 'symbol' || !read.controller.signal.aborted);
  }

  finishPage(page: PageRequest, conflict = false): RefreshRequest | null {
    // A superseded page may finish after its successor has already started.
    if (this.page !== page) return null;
    const deferred = this.release();
    // A conflict may be the only notice of a changed branch. An unrelated
    // settings notification must not narrow that recovery read.
    return conflict ? mergeRefreshRequests(deferred, { scope: fullRefresh }) : deferred;
  }

  // A command acknowledgement or a new branch supersedes all in-flight reads.
  retire() {
    this.page?.controller.abort();
    return this.release();
  }

  private release() {
    const deferred = this.deferred;
    this.deferred = null;
    if (this.page) this.showPage(null);
    this.active = null;
    return deferred;
  }
}
