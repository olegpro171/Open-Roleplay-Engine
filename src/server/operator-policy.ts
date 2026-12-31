import { z } from 'zod';
import type { OperatorPermissions } from '../shared/operator.js';
import type { Permission } from './operator-actions.js';

type Input = Record<string, unknown>;
export type PermissionReads = {
  removesPictures: (chatId: string, turn: string, part: 'user' | 'assistant', input: Input) => boolean;
  removesItems: (id: string, input: Input) => boolean;
  bookmarked: (kind: 'contexts' | 'prompts', id: string) => boolean;
};
type Target = { chatId?: string; part?: 'user' | 'assistant'; id?: string; input?: Input };
type Condition = {
  permission: Permission;
  when: string;
  kinds?: string[];
  applies: (input: Input, id: string | undefined, reads: PermissionReads | undefined, target: Target) => boolean;
};

const connection: Condition = {
  permission: 'connections', when: 'The record is a Connection.',
  applies: input => input.kind === 'connections',
};
const memoryImpact: Condition = {
  kinds: ['contexts'],
  permission: 'delete', when: 'The command confirms memory cleanup with memoryImpactToken.',
  applies: input => input.memoryImpactToken !== undefined,
};
const conditions: Record<string, Condition[]> = {
  edit_turn: [{
    permission: 'delete', when: 'An edit removes the last occurrence of a saved picture from this message.',
    applies: (input, id, reads, { chatId, part }) => Boolean(id && chatId && part && reads?.removesPictures(chatId, id, part, input)),
  }],
  create_record: [connection],
  update_record: [connection, memoryImpact, {
    kinds: ['characters', 'prompts', 'lorebooks'],
    permission: 'delete', when: 'The update removes a picture, greeting, prompt block or lorebook entry.',
    applies: (input, id, reads) => z.object({ mode: z.literal('remove') }).safeParse(input.picture).success
      || (id !== undefined && Boolean(reads?.removesItems(id, input))),
  }],
  patch_record: [connection, memoryImpact],
  delete_record: [connection, {
    kinds: ['prompts', 'contexts'],
    permission: 'settings', when: 'Replacing a bookmarked prompt or memory preset moves its new-chat bookmark.',
    applies: ({ kind, choice }, id, reads) => id !== undefined && (kind === 'prompts' || kind === 'contexts')
      && z.object({ mode: z.literal('replace') }).safeParse(choice).success && Boolean(reads?.bookmarked(kind, id)),
  }],
  change_selections: [memoryImpact],
  resolve_refusals: [{
    permission: 'delete', when: 'The action is delete.', applies: input => input.action === 'delete',
  }],
  import_summaries: [{
    permission: 'delete', when: 'A token confirms replacement of saved memory.', applies: input => input.token !== undefined,
  }],
  update_builtin: [{
    permission: 'delete', when: 'confirmModified is true.', applies: input => input.confirmModified === true,
  }],
  repair_action: [{
    permission: 'api', when: 'Approving or regenerating can dispatch the next repair. Closing makes no call.',
    applies: input => input.action !== 'close',
  }],
};

export function describePermissions(action: string, base: Permission[], kind?: string) {
  const requiredPermissions = [...base];
  const conditionalPermissions = [];
  for (const rule of conditions[action] ?? []) {
    if (kind && rule === connection) {
      if (kind === 'connections') requiredPermissions.push(rule.permission);
    } else if (!kind || !rule.kinds || rule.kinds.includes(kind)) {
      conditionalPermissions.push({ permission: rule.permission, when: rule.when });
    }
  }
  return { requiredPermissions, conditionalPermissions };
}

export function checkPermissions(action: string, base: Permission[], args: Target,
  grants: OperatorPermissions | null, reads: PermissionReads, preview = false) {
  const required = new Set(base);
  // A denied command must not fail on an absent record before the grant
  // check. An explicit read-only preview can still describe all its effects.
  const state = grants && (preview || base.every(key => grants[key])) ? reads : undefined;
  for (const rule of conditions[action] ?? []) {
    // Actual execution can skip state reads for a grant the caller already
    // has. An exact retry may refer to an item which no longer exists.
    if (!preview && grants?.[rule.permission]) continue;
    if (rule.applies(args.input ?? {}, args.id, state, args)) required.add(rule.permission);
  }
  const missing = [...required].filter(key => !grants?.[key]);
  return { allowed: Boolean(grants) && !missing.length, missing, requiredPermissions: [...required] };
}

const recorded = new Set([
  'add_turn', 'add_variant', 'edit_turn', 'attach_turn_pictures', 'fork_branch', 'create_chat', 'import_chat', 'import_branch',
  'import_lorebook', 'extract_lorebook', 'delete_record',
]);
export function retryPolicy(tool: string, action: string) {
  if (tool === 'ore_read') return 'Read again for current state. Use ore_read_more for the same snapshot.';
  if (action === 'diagnose') return 'test requires a UUID requestId. Check request_status after a lost reply. Reuse the identical command to recover the result. Repeating check contacts the provider again.';
  if (action === 'repair_action') return 'Check request_status with requestId and jobId. Reuse the identical command and requestId to recover an accepted repair action.';
  if (recorded.has(action) || (tool === 'ore_generate' && action !== 'confirm_job_deletion')) {
    return 'Check request_status with the original requestId. Reuse that ID only for the identical command. A missing receipt does not rule out earlier work.';
  }
  if (action === 'save_draft') return 'Read the saved draft first. Keep the original baseRevision, editorId and sequence on an identical retry.';
  if (['create_record', 'update_record', 'import_card'].includes(action)) {
    return 'Character commands with requestId support identical replay. Otherwise inspect the saved library first.';
  }
  if (action === 'wipe') return 'Check request_status with the original requestId and compare the dataset epoch after a lost reply. Do not submit a new wipe.';
  if (tool === 'ore_provider') return 'Repeating contacts the provider again.';
  return 'Inspect current state before repeating. No request ID guarantees replay.';
}
