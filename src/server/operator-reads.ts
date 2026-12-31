import { z } from 'zod';
import { branchOverview, branchRevision, operatorStory } from '../persistence/operator-branch.js';
import { operatorMemory } from '../persistence/operator-memory.js';
import type { Store } from '../persistence/store.js';
import { revisionSchema } from '../shared/contracts.js';
import { transcriptInitialSize, transcriptQuerySchema, transcriptWindowLimit } from '../shared/transcript.js';
import type { Action } from './operator-actions.js';
import * as commands from './command-schemas.js';
import { textChanges } from './operator-diff.js';

const identity = z.string().min(1).max(100);
const branch = { revision: revisionSchema.optional().describe('Expected branch revision. Pass it when paging.') };
const range = {
  fromTurn: z.int().positive().optional().describe('Inclusive one-based turn number.'),
  toTurn: z.int().positive().optional().describe('Inclusive one-based turn number.'),
};
const validRange = (query: { fromTurn?: number; toTurn?: number }) => (query.fromTurn ?? 1) <= (query.toTurn ?? Infinity);
const page = { offset: z.int().nonnegative().default(0), limit: z.int().min(1).max(transcriptWindowLimit).default(20) };
const compact = z.literal('compact').optional();
const full = z.literal('full');
const story = z.strictObject({
  ...branch, ...range, detail: compact, anchor: transcriptQuerySchema.shape.anchor, shift: transcriptQuerySchema.shape.shift,
  limit: z.int().min(1).max(transcriptWindowLimit).optional()
    .describe('Defaults to a full explicit range up to the page limit, otherwise the latest Story window.'),
  includeVariants: z.boolean().default(false).describe('Include every response and indicate the selected one, even when fields is set.'),
  fields: z.array(z.enum(['id', 'ordinal', 'user', 'assistant', 'complete', 'pinned', 'archived', 'variantId', 'generationId',
    'userRevision', 'assistantRevision', 'manual', 'variants'])).min(1).optional()
    .describe('Requested fields only. user and assistant return plain text. variants includes every saved response without switching.'),
}).refine(validRange).refine(q => !q.anchor || (!q.fromTurn && !q.toTurn))
  .refine(q => !q.shift || Boolean(q.anchor && q.revision !== undefined));
const memory = z.strictObject({
  ...branch, ...range, ...page, detail: compact, level: z.int().positive().optional(),
  selectedOnly: z.boolean().optional().describe('Defaults to true unless includeHistorical. Set false to include inactive approved summaries.'),
  includeHistorical: z.boolean().default(false),
  fields: z.array(z.enum(['id', 'revision', 'level', 'coverage', 'text', 'selected', 'latest', 'stale', 'manual', 'createdAt'])).min(1).optional(),
}).refine(validRange).refine(q => !(q.selectedOnly && q.includeHistorical));
const version = { summaryRevision: revisionSchema.optional().describe('Omit to read the latest approved version of this summary.') };
const summary = z.strictObject({ ...branch, ...version, detail: z.enum(['compact', 'full']).default('compact') });
const overview = z.strictObject(branch);
const versions = z.strictObject({ ...branch, ...page });
const compare = z.strictObject({ ...branch, first: revisionSchema, second: revisionSchema, detail: z.enum(['compact', 'full']).default('compact') });
const inspect = z.strictObject({ ...branch, ...version, ...page });

const read = (input: z.ZodType, needsId = false): Action => ({ method: 'GET', path: '/operator/:chatId' + (needsId ? '/:id' : ''), input });
export const readActions: Record<string, Action> = {
  story: read(z.union([story, transcriptQuerySchema.safeExtend({ detail: full })])),
  memory: read(z.union([memory, z.strictObject({ detail: full })])),
  overview: read(overview),
  chat_deletion_impact: read(commands.chatDeletionReview),
  branch_deletion_impact: read(commands.revisionCommand),
  summary_deletion_impact: read(commands.summaryCommand, true),
  refusal_deletion_impact: read(commands.refusalTargets),
  clear_memory_impact: read(commands.revisionCommand),
  get_summary: read(summary, true),
  summary_versions: read(versions, true),
  compare_summaries: read(compare, true),
  summary_sources: read(inspect.describe('retained is the historical source when available. current is included separately when different or unknown.'), true),
  summary_dependencies: read(inspect.describe('Direct inputs and downstream consumers, including earlier context and corrections.'), true),
};

export function executeRead(store: Store, action: string, args: { chatId?: string; id?: string; input: Record<string, unknown> }) {
  const { input } = args;
  const chatId = identity.parse(args.chatId);
  if (action === 'chat_deletion_impact') return store.reviewChatDeletion(chatId, commands.chatDeletionReview.parse(input));
  return store.sqlite.transaction(() => {
    const revision = branchRevision(store, chatId, revisionSchema.optional().parse(input.revision));
    const header = { id: chatId, revision };
    if (action === 'branch_deletion_impact') return store.reviewBranchDeletion(chatId, revision);
    if (action === 'clear_memory_impact') return store.contexts.reviewClearMemory(chatId, revision);
    if (action === 'summary_deletion_impact') {
      const { summaryRevision } = commands.summaryCommand.parse(input);
      return store.contexts.reviewSummaryDeletion(chatId, revision, {
        kind: 'summary', ref: { id: z.uuid().parse(args.id), revision: summaryRevision },
      });
    }
    if (action === 'refusal_deletion_impact') {
      const { filterVersion, summaries } = commands.refusalTargets.parse(input);
      return store.contexts.reviewSummaryDeletion(chatId, revision, { kind: 'refusals', filterVersion, refs: summaries });
    }
    if (action === 'story') {
      const query = story.parse(input);
      const limit = query.limit ?? (query.fromTurn && query.toTurn ? transcriptWindowLimit : transcriptInitialSize);
      return { ...header, ...operatorStory(store, chatId, { ...query, limit }) };
    }
    const graph = operatorMemory(store, chatId);
    const state = { ...header, ...graph.status };
    if (action === 'overview') {
      overview.parse(input);
      return { ...state, ...branchOverview(store, chatId) };
    }
    if (action === 'memory') return { ...state, ...graph.list(memory.parse(input)) };
    const id = identity.parse(args.id);
    if (action === 'summary_versions') return { ...state, ...graph.versions(id, versions.parse(input)) };
    if (action === 'compare_summaries') {
      const query = compare.parse(input);
      const first = graph.find(id, query.first), second = graph.find(id, query.second);
      return {
        ...state, first: graph.describe(first), second: graph.describe(second),
        text: textChanges(graph.text(first), graph.text(second), query.detail === 'full'),
      };
    }
    if (action === 'get_summary') {
      const query = summary.parse(input);
      const node = graph.find(id, query.summaryRevision);
      return { ...state, summary: { ...(query.detail === 'full' && node), ...graph.describe(node), text: graph.text(node) } };
    }
    const query = inspect.parse(input);
    const node = graph.find(id, query.summaryRevision);
    if (action === 'summary_dependencies') return { ...state, ...graph.dependencies(node, query) };
    if (action === 'summary_sources') return { ...state, ...graph.inputs(node, query) };
    throw new Error('Unknown read action');
  })();
}
