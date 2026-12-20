import { createContext, useContext } from 'react';
import type { RequestEstimate, SuggestionChoice, MemorySnapshot } from '../../../shared/contracts';
import type { ContextHistory, ContextInspection } from '../../../shared/context';
import type { PinList } from '../../../shared/transcript';
import type { InspectorHistoryPage, InspectorSavedRequest, InspectorResponse } from '../../../shared/request-history';
import type { GuideVersion } from '../../../shared/guidance';
import type { BuildInfo } from '../../../shared/build-info';
import type { BranchSearchQuery } from '../../../shared/branch-search';

export type BranchSearchView = Pick<BranchSearchQuery, 'query' | 'matchCase' | 'wholeWord' | 'regex' | 'includeHistorical' | 'scope' | 'status'> & {
  offset: number;
  selected: number | null;
  revision: number | null;
};

// Values are JSON from the server. Stop measuring as soon as the retention
// budget is exceeded, without serializing a second copy of a large payload.
function fits(value: unknown, remaining: { units: number }): boolean {
  remaining.units -= typeof value === 'string' ? value.length + 1 : 8;
  if (remaining.units < 0) return false;
  if (value && typeof value === 'object') {
    for (const key in value) {
      remaining.units -= key.length;
      if (!fits((value as Record<string, unknown>)[key], remaining)) return false;
    }
  }
  return true;
}

export class RecentReads<T> {
  private readonly values = new Map<string, T>();
  constructor(private readonly capacity = 1, private readonly maxUnits = 512_000) {}
  get(key: string) { return this.values.get(key); }
  forget(key: string) { this.values.delete(key); }
  save(key: string, value: T) {
    this.values.delete(key);
    if (!fits(value, { units: this.maxUnits - key.length })) return;
    if (this.values.size >= this.capacity) this.values.delete(this.values.keys().next().value!);
    this.values.set(key, value);
  }
}

export class SuggestionReads {
  choices = new RecentReads<SuggestionChoice>(3, 4_010_000);
  selection?: { attempt: string; number: number };
}

// App replaces this object on branch, authenticated-session and dataset changes.
// Streams, failed reads, and full live prompt previews have no retained slot.
export class BranchReads {
  search: BranchSearchView = { query: '', includeHistorical: false, matchCase: false, wholeWord: false, regex: false,
    scope: 'all', status: 'all', offset: 0, selected: null, revision: null };
  searchScrollTop = 0;
  estimates = new RecentReads<RequestEstimate>(3);
  memory = new RecentReads<{ snapshot: MemorySnapshot; refreshId: number }>(1, 1_000_000);
  plan = new RecentReads<ContextInspection>();
  frames = new RecentReads<ContextHistory>();
  counts = new RecentReads<number>(64);
  requests = new RecentReads<InspectorSavedRequest | null>(1, 1_000_000);
  responses = new RecentReads<InspectorResponse>(1);
  history = new RecentReads<InspectorHistoryPage>();
  pins = new RecentReads<PinList>();
  reasoning = new RecentReads<string>();
  guidePages = new RecentReads<GuideVersion[]>();
  comparisons = new RecentReads<{ previous: string; text: string }>();
}

export class WorkspaceReads {
  about = new RecentReads<BuildInfo>();
  searches: Record<string, string> = {};
  characterFilters: string[] = [];
}

export const BranchReadsContext = createContext<BranchReads | null>(null);
export const WorkspaceReadsContext = createContext<WorkspaceReads | null>(null);
export function useBranchReads() {
  const reads = useContext(BranchReadsContext);
  if (!reads) throw new Error('Missing branch reads provider');
  return reads;
}
export function useWorkspaceReads() {
  const reads = useContext(WorkspaceReadsContext);
  if (!reads) throw new Error('Missing workspace reads provider');
  return reads;
}
