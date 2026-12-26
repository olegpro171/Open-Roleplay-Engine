import { z } from 'zod';
import { appearanceStatusSchema } from '../shared/appearance.js';
import { authorNoteStatusSchema } from '../shared/author-note.js';
import { dataCommandSchema } from '../shared/backups.js';
import { analysisInput, compareInput, loreInput } from './operator-inspection.js';
import { libraryFilter, detailInput } from './operator-output.js';
import { previewCardCommand, operatorCardCommand } from './operator-cards.js';
import { exportOptions } from './library-export.js';
import { readActions } from './operator-reads.js';
import { waitSchema } from './operator-wait.js';
import { libraryActions } from './operator-library.js';
import { librarySearch, operatorSearch } from './operator-search.js';
import { manualTurnSchema, manualVariantSchema } from '../shared/manual-turns.js';
import { copyBranchSchema, deleteChatSchema, renameBranchSchema } from '../shared/branches.js';
import { chatBehaviorStatusSchema } from '../shared/chat-behavior.js';
import { chatDefaultCommandSchema } from '../shared/chat-defaults.js';
import { composerDraftSaveSchema } from '../shared/composer-draft.js';
import { connectionImportSchema } from '../shared/connection-files.js';
import { generationPageSchema, impersonateSchema, regenerateSchema, retrySchema, submissionSchema } from '../shared/contracts.js';
import { turnEditCommandSchema } from '../shared/guidance.js';
import { lanCommandSchema } from '../shared/lan.js';
import { createChatSchema, importBranchSchema, importChatSchema, libraryCommandSchema } from '../shared/library.js';
import { libraryDeletionCommandSchema, libraryDeletionQuerySchema } from '../shared/library-deletion.js';
import type { OperatorPermissions } from '../shared/operator.js';
import { protectedFilePasswordSchema } from '../shared/protected-files.js';
import { regenerationDraftSaveSchema } from '../shared/regeneration-draft.js';
import { inspectorHistoryQuery } from '../shared/request-history.js';
import { summaryImportCommandSchema } from '../shared/summary-file.js';
import { turnPinSchema } from '../shared/transcript.js';
import { diagnoseCommand, modelsCommand, prepareCommand, repairCommand, selectionCommand } from './command-schemas.js';

export type Permission = keyof OperatorPermissions;
export type Action = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  input?: z.ZodType | string;
  permissions?: Permission[];
};
type Group = {
  description: string;
  permissions: Permission[];
  actions: Record<string, Action>;
};
const chat = '/chats/:chatId';
const turn = chat + '/turns/:id';
const memory = chat + '/context';
const job = '/context/jobs/:id';
const generation = '/generations/:id';
const library = '/library';
const request = chat + '/requests/:source/:id';
const revision = '{revision}';
const read = (path: string, input?: Action['input'], permissions?: Permission[]): Action => ({ method: 'GET', path, input, permissions });
const post = (path: string, input?: Action['input'], permissions?: Permission[]): Action => ({ method: 'POST', path, input, permissions });
const put = (path: string, input: Action['input'], permissions?: Permission[]): Action => ({ method: 'PUT', path, input, permissions });
const patch = (path: string, input: Action['input']): Action => ({ method: 'PATCH', path, input });
const remove = (path: string, input: Action['input']): Action => ({ method: 'DELETE', path, input });

// Only named operations are reachable. /operator paths are in-process only.
export const operatorGroups: Record<string, Group> = {
  ore_read: {
    description: 'Read saved ORE state. Start with list_chats, overview and list_library. story and memory default to compact. Use detail full for web snapshots. Use story for the latest turns, search for older text and memory for summaries. Use library with input {kind,id,fields?} for one record. Pass the parent library record as id for entries, blocks and greetings.',
    permissions: [],
    actions: {
      list_chats: read(library), list_library: read(library),
      library: read(library, libraryFilter),
      ...readActions,
      compare_generations: read('/operator/:chatId/compare', compareInput),
      inspect_lore: read('/operator/:chatId/lore', loreInput), analyze_prompt: read('/operator/:chatId/analyze', analysisInput),
      ...libraryActions.ore_read,
      wait_for_operation: read('/operator/wait', waitSchema),
      search: read('/operator/:chatId/search', operatorSearch), search_library: read('/operator/search-library', librarySearch),
      pins: read(chat + '/pins', detailInput), turn_source: read(turn + '/source', revision),
      draft: read(chat + '/draft'), regeneration_draft: read(chat + '/regeneration-draft'),
      suggestion: read(chat + '/suggestions/:sessionId', '{selected? or version?}'),
      author_note: read(chat + '/author-note'),
      guidance_versions: read(chat + '/guidance/versions', '{before?}'),
      compare_guidance: read(chat + '/guidance/versions/:version'),
      preview: post(chat + '/preview', '{revision, text?, opening?:true, continuationTurnId?, inspection?:boolean, detail?:"compact" (estimate, default)|"estimate"|"full"}'),
      prompt_diagnostics: post(chat + '/prompt-diagnostics', '{revision, settings} as in change_selections'),
      requests: read(chat + '/requests', inspectorHistoryQuery),
      request: read(request, detailInput), response: read(request + '/response'), reasoning: read(request + '/reasoning'),
      generations: read(chat + '/generations', generationPageSchema),
      generation_reasoning: read(chat + '/generations/:id/reasoning'),
      memory_plan: read(memory + '/plan', detailInput),
      job: read(job, detailInput), job_progress: read(job + '/progress'), job_frames: read(memory + '/jobs/:id/frames', detailInput),
      job_deletion: read(job + '/deletion'),
      summary_tokens: read(memory + '/summaries/:id/versions/:revision/token-count'),
      selection_impact: post(chat + '/settings/memory-impact', '{revision,contextPresetId:string|null}'),
      turn_deletion_impact: post(turn + '/deletion-impact', revision),
      context_impact: post(library + '/contexts/:id/impact', '{revision,data} with context preset data'),
      library_deletion: read(library + '/:id/deletion', libraryDeletionQuerySchema),
      tag_preview: read(library + '/characters/:id/tags/preview'),
      cache_statistics: read(library + '/connections/:id/cache-statistics'),
      character_picture: read(library + '/characters/:id/picture/:key/:kind', 'Use the character id and picture key from library with input {kind:"characterPictures"}. Pass kind thumbnail, preview or original.'),
      preview_picture: post('/pictures/preview', '{base64}'),
      preview_card: post(library + '/characters/preview', previewCardCommand),
      preview_lorebook_extraction: read(library + '/characters/:id/extract'),
      preview_lorebook: post(library + '/lorebooks/preview', '{value} with parsed JSON'),
      export_record: read(library + '/:kind/:id/export', exportOptions),
      export_connection: post(library + '/connections/:id/export', protectedFilePasswordSchema),
      export_transcript: post(chat + '/export', revision),
      export_summaries: post(memory + '/summaries/export', '{revision,format?:"json"|"text"}'),
      appearance: read('/application/appearance'), chat_defaults: read('/application/chat-defaults'),
      chat_behavior: read('/application/chat-behavior'), phone_access: read('/application/lan', undefined, ['network']),
      wipe_preview: read('/data/wipe-preview', undefined, ['wipe', 'delete']),
    },
  },
  ore_edit: {
    description: 'Create and change stories, branches, turns, drafts, summaries and library records. add_turn and add_variant save handwritten replies without generation. add_variant selects by default. edit_turn uses part user or assistant. With API access off, edits skip automatic guidance. Imports take content supplied by the client, never filesystem paths.',
    permissions: ['edit'],
    actions: {
      ...libraryActions.ore_edit,
      add_variant: post(turn + '/variants', manualVariantSchema), add_turn: post(chat + '/manual-turns', manualTurnSchema),
      create_chat: post('/chats', createChatSchema),
      change_selections: put(chat + '/selections', selectionCommand),
      import_chat: post('/chats/import', importChatSchema),
      import_branch: post('/chat-groups/:groupId/branches/import', importBranchSchema),
      fork_branch: post(chat + '/branches', copyBranchSchema), rename_branch: patch(chat + '/branch', renameBranchSchema),
      edit_turn: patch(turn + '/:part', turnEditCommandSchema), pin_turn: put(turn + '/pin', turnPinSchema),
      select_variant: post(turn + '/variants/:variantId/select', revision),
      save_draft: put(chat + '/draft', composerDraftSaveSchema),
      save_regeneration_draft: put(chat + '/regeneration-draft', regenerationDraftSaveSchema),
      dismiss_suggestion: post(chat + '/suggestions/:attemptId/dismiss'),
      save_author_note: put(chat + '/author-note', authorNoteStatusSchema),
      restore_guidance: post(chat + '/guidance/versions/:version/restore', revision),
      dismiss_guidance: post(chat + '/guidance/:id/dismiss'),
      cancel_guidance: post(chat + '/guidance/:id/cancel'),
      cancel_generation: post(generation + '/cancel'), cancel_job: post(job + '/cancel'),
      edit_summary: patch(memory + '/summaries/:id', '{revision,summaryRevision,text}'),
      import_summaries: post(memory + '/summaries/import', summaryImportCommandSchema),
      repair_action: post(job + '/repair', repairCommand),
      resolve_refusals: post(memory + '/refusals', '{revision,filterVersion,summaries:[{id,revision}],action:"keep"|"regenerate"|"delete"}'),
      create_record: post(library, libraryCommandSchema), update_record: put(library + '/:id', libraryCommandSchema),
      duplicate_character: post(library + '/characters/:id/duplicate', revision),
      duplicate_connection: post(library + '/connections/:id/duplicate', revision, ['connections']),
      import_connection: post(library + '/connections/import', connectionImportSchema, ['connections']),
      import_card: post(library + '/import', operatorCardCommand),
      import_lorebook: post(library + '/lorebooks/import', '{revision,requestId,value} with parsed JSON'),
      extract_lorebook: post(library + '/characters/:id/extract', retrySchema),
      import_context: post(library + '/contexts/import', '{revision,data} with context preset data'),
      restore_builtins: post(library + '/builtin/restore', '{revision,catalog}', ['delete']),
      update_builtin: post(library + '/builtin/:id/update', '{revision,catalog,confirmModified:boolean}'),
      create_tag: post(library + '/tags', '{revision,name}'), rename_tag: put(library + '/tags/:id', '{revision,name}'),
      set_tags: put(library + '/characters/:id/tags', '{revision,tagIds:string[]}'),
      apply_tags: post(library + '/characters/:id/tags/apply', '{revision,tagPolicy:"all"|"existing"|"none"}'),
    },
  },
  ore_generate: {
    description: 'Start ORE provider work, including normal memory preparation, retries and possible charges. Pass a fresh UUID requestId and reuse it only for an identical retry. Use wait_for_operation with generationId or jobId as operationId to observe completion.',
    permissions: ['edit', 'api'],
    actions: {
      send: post(chat + '/turns', submissionSchema), retry: post(chat + '/retry', retrySchema),
      generate_opening: post(chat + '/opening', retrySchema), impersonate: post(chat + '/impersonate', impersonateSchema),
      regenerate: post(turn + '/regenerate', regenerateSchema), continue: post(turn + '/continue', retrySchema),
      prepare_memory: post(memory + '/prepare', prepareCommand),
      confirm_job_deletion: post(job + '/deletion', '{token} from job_deletion', ['delete']),
    },
  },
  ore_provider: {
    description: 'Contact an ORE model provider. A test may incur charges. Reuse a saved connectionId without providing its key. For a ChatGPT Connection, include the saved chatgptAccountId for plan model discovery and tests.',
    permissions: ['api'],
    actions: {
      models: post('/models', modelsCommand.omit({ apiKey: true })),
      diagnose: post('/connections/diagnose', diagnoseCommand.omit({ apiKey: true })),
    },
  },
  ore_delete: {
    description: 'Permanently remove saved ORE data. For library deletion first read library_deletion and use its action token and choice. For wipe use wipe_preview.',
    permissions: ['delete'],
    actions: {
      ...libraryActions.ore_delete,
      delete_chat: remove(chat, deleteChatSchema), delete_branch: remove(chat + '/branch', revision),
      delete_turn: remove(turn, '{revision,memoryImpactToken?} from turn_deletion_impact'),
      clear_memory: post(memory + '/clear', revision),
      delete_summary: remove(memory + '/summaries/:id', '{revision,summaryRevision}'),
      delete_record: post(library + '/:id/deletion', libraryDeletionCommandSchema),
      delete_tags: post(library + '/tags/delete', '{revision,tagIds:string[]}'),
      reset_statistics: post(library + '/connections/:id/cache-statistics/reset', '{token} from cache_statistics', ['connections']),
      wipe: post('/data/wipe', dataCommandSchema, ['wipe']),
    },
  },
  ore_settings: {
    description: 'Change application preferences. Read the corresponding current settings and revision first.',
    permissions: ['settings'],
    actions: {
      set_appearance: put('/application/appearance', appearanceStatusSchema),
      set_chat_defaults: put('/application/chat-defaults', chatDefaultCommandSchema),
      set_chat_behavior: put('/application/chat-behavior', chatBehaviorStatusSchema),
    },
  },
  ore_network: {
    description: 'Change ORE phone access and its local HTTPS certificate. Read phone_access first.',
    permissions: ['network'],
    actions: {
      set_phone_access: put('/application/lan', lanCommandSchema),
      manage_certificate: post('/application/lan/certificate', '{revision,action:"create"|"replace"|"delete"}'),
    },
  },
};

// Only the routed target determines ownership. A caller can also supply
// unrelated identifiers in the shared tool envelope.
export function groupTarget(tool: string, { path }: Action) {
  if (tool === 'ore_read') return;
  if (path === chat || path.startsWith(chat + '/')) return 'branch';
  if (path.startsWith(job + '/')) return 'job';
  if (path.startsWith(generation + '/')) return 'generation';
}

export function additionalPermissions(action: string, input: Record<string, unknown>): Permission[] {
  const result: Permission[] = [];
  if (input.kind === 'connections' && ['create_record', 'update_record', 'patch_record', 'delete_record'].includes(action)) result.push('connections');
  const removePicture = action === 'update_record' && z.object({ mode: z.literal('remove') }).safeParse(input.picture).success;
  if (removePicture || input.memoryImpactToken !== undefined || (action === 'resolve_refusals' && input.action === 'delete')
    || (action === 'import_summaries' && input.token !== undefined) || (action === 'update_builtin' && input.confirmModified === true)) result.push('delete');
  // Approval may immediately dispatch the next repair in the queue.
  if (action === 'repair_action' && input.action !== 'close') result.push('api');
  return result;
}
