import type { englishMessages } from '../../shared/localization-en.js';

// Each key is the first segment of an ore:fact ID. Only bind names of actual
// interface controls and features here. Guide authors own search phrases.
export const technicalTopics: Record<string, {
  title: string;
  actions: string[];
  labels?: (keyof typeof englishMessages)[];
}> = {
  overview: {
    title: 'ORE concepts and scope',
    actions: ['overview', 'list_chats', 'list_library'],
  },
  chats: {
    title: 'Chat creation, selections and deletion',
    labels: ['labels.library.chats', 'libraries.new_chat', 'app.chat_settings', 'libraries.delete_chat_2'],
    actions: ['list_chats', 'overview', 'create_chat', 'request_status', 'change_selections', 'selection_impact', 'chat_deletion_impact', 'delete_chat'],
  },
  branches: {
    title: 'Branches and story search',
    labels: ['branches.title', 'branches.delete', 'search.title'],
    actions: ['list_chats', 'overview', 'story', 'search', 'fork_branch', 'import_branch', 'request_status', 'rename_branch', 'branch_deletion_impact', 'delete_branch'],
  },
  turns: {
    title: 'Turns, variants and drafts',
    labels: ['memory_timeline.turns', 'response_variants.response_versions', 'manual.turn'],
    actions: ['story', 'turn_source', 'list_turn_pictures', 'turn_picture', 'attach_turn_pictures', 'add_turn', 'add_variant', 'edit_turn', 'request_status', 'select_variant', 'turn_deletion_impact',
      'delete_turn', 'draft', 'save_draft', 'regeneration_draft', 'save_regeneration_draft'],
  },
  generation: {
    title: 'Story generation and retries',
    labels: ['chat_setup.generation', 'app.send', 'turn_controls.regenerate', 'continue.action', 'impersonate.action'],
    actions: ['send', 'retry', 'generate_opening', 'regenerate', 'continue', 'impersonate', 'suggestion', 'dismiss_suggestion',
      'cancel_generation', 'request_status', 'wait_for_operation', 'generations', 'regeneration_draft', 'save_regeneration_draft'],
  },
  prompts: {
    title: 'Prompt presets, blocks and roles',
    labels: ['labels.library.prompts', 'libraries.prompt_preset'],
    actions: ['list_prompt_blocks', 'get_prompt_block', 'create_prompt_block', 'update_prompt_block', 'move_prompt_block',
      'delete_prompt_block', 'prompt_diagnostics', 'analyze_prompt', 'preview', 'change_selections', 'patch_record'],
  },
  lorebooks: {
    title: 'Lorebooks, keyword matching and placement',
    labels: ['labels.library.lorebooks', 'libraries.lorebook', 'lorebook_editor.lorebook_entries',
      'labels.placement.before_note', 'labels.placement.after_note', 'labels.placement.unplaced'],
    actions: ['inspect_lore', 'list_lorebook_entries', 'get_lorebook_entry', 'create_lorebook_entry', 'update_lorebook_entry',
      'delete_lorebook_entry', 'preview_lorebook', 'import_lorebook', 'preview_lorebook_extraction', 'extract_lorebook', 'export_record', 'change_selections', 'prompt_diagnostics'],
  },
  characters: {
    title: 'Character cards and greetings',
    labels: ['labels.library.characters', 'app.character', 'character_editor.opening_messages'],
    actions: ['preview_card', 'import_card', 'search_library', 'preview_lorebook_extraction', 'extract_lorebook', 'duplicate_character', 'list_alternate_greetings', 'append_alternate_greeting',
      'update_alternate_greeting', 'delete_alternate_greeting', 'library', 'patch_record', 'export_record'],
  },
  personas: {
    title: 'Player personas',
    labels: ['labels.library.personas', 'libraries.persona'],
    actions: ['library', 'create_record', 'patch_record', 'import_card', 'export_record', 'change_selections'],
  },
  tags: {
    title: 'Character tags',
    labels: ['character_editor.tags', 'tags.review_tags'],
    actions: ['tag_preview', 'create_tag', 'rename_tag', 'set_tags', 'apply_tags', 'delete_tags', 'search_library'],
  },
  pictures: {
    title: 'Character and turn pictures',
    labels: ['pictures.character_picture', 'turn_controls.attach_input', 'turn_controls.attach_response'],
    actions: ['list_turn_pictures', 'turn_picture', 'attach_turn_pictures', 'edit_turn', 'character_picture', 'preview_picture', 'preview_card', 'import_card', 'patch_record'],
  },
  pins: {
    title: 'Pinned turns',
    labels: ['pins.title', 'marker_picker.pins'],
    actions: ['pins', 'pin_turn', 'preview', 'analyze_prompt'],
  },
  'author-note': {
    title: 'Author’s note and placement',
    labels: ['author_note.title'],
    actions: ['author_note', 'save_author_note', 'prompt_diagnostics', 'preview'],
  },
  guidance: {
    title: 'Automatic guidance and writing preferences',
    labels: ['guidance.title'],
    actions: ['author_note', 'save_author_note', 'guidance_versions', 'compare_guidance', 'restore_guidance',
      'dismiss_guidance', 'cancel_guidance', 'edit_turn', 'request_status', 'wait_for_operation'],
  },
  memory: {
    title: 'Memory modes and preparation',
    labels: ['memory.memory', 'memory.mode', 'labels.library.contexts', 'memory.prepare_chat'],
    actions: ['memory', 'memory_plan', 'prepare_memory', 'request_status', 'wait_for_operation', 'job', 'job_progress', 'job_frames', 'cancel_job', 'job_deletion',
      'confirm_job_deletion', 'selection_impact', 'context_impact', 'import_context', 'clear_memory_impact', 'clear_memory', 'change_selections'],
  },
  summaries: {
    title: 'Summary versions and coverage',
    labels: ['marker_picker.summary', 'memory.summary_layers', 'summary_inspection.summary_version'],
    actions: ['memory', 'get_summary', 'summary_versions', 'compare_summaries', 'summary_sources', 'summary_dependencies',
      'summary_tokens', 'edit_summary', 'import_summaries', 'export_summaries', 'summary_deletion_impact', 'delete_summary'],
  },
  repair: {
    title: 'Stale memory, refusals and repair',
    labels: ['libraries.repair_heading', 'repair_review.repair_review'],
    actions: ['repair_action', 'refusal_deletion_impact', 'resolve_refusals', 'summary_sources', 'summary_dependencies', 'compare_summaries',
      'job', 'job_progress', 'cancel_job', 'request_status', 'wait_for_operation'],
  },
  budgets: {
    title: 'Token estimates and input limits',
    labels: ['prompt_peek.input_budget', 'libraries.token_limits', 'app.input_target'],
    actions: ['analyze_prompt', 'preview', 'memory_plan', 'summary_tokens', 'selection_impact'],
  },
  cache: {
    title: 'Cache-first forecasts and statistics',
    labels: ['memory.cache', 'cache_forecast.title', 'cache_stats.title'],
    actions: ['cache_statistics', 'reset_statistics', 'memory_plan', 'requests', 'request'],
  },
  connections: {
    title: 'Model providers and Connections',
    labels: ['labels.library.connections', 'libraries.connection', 'libraries.request_parameters'],
    actions: ['models', 'diagnose', 'request_status', 'library', 'create_record', 'patch_record', 'duplicate_connection', 'import_connection',
      'export_connection', 'change_selections'],
  },
  inspection: {
    title: 'Prompt preview and request history',
    labels: ['app.prompt_peek', 'app.request_inspector'],
    actions: ['preview', 'analyze_prompt', 'prompt_diagnostics', 'inspect_lore', 'requests', 'request', 'response', 'reasoning',
      'generations', 'generation_reasoning', 'compare_generations'],
  },
  library: {
    title: 'Shared library records and standard presets',
    labels: ['app.libraries', 'builtin_presets.restore'],
    actions: ['list_library', 'search_library', 'library', 'create_record', 'patch_record', 'update_record', 'export_record',
      'library_deletion', 'delete_record', 'request_status', 'restore_builtins', 'update_builtin', 'context_impact'],
  },
  transcripts: {
    title: 'Transcript import and export',
    labels: ['transcript_import.chat', 'transcript_import.branch', 'libraries.export_chat_jsonl'],
    actions: ['import_chat', 'import_branch', 'request_status', 'export_transcript'],
  },
  appearance: {
    title: 'Chat appearance, Markdown and speech',
    labels: ['application_settings.chat_appearance'],
    actions: ['appearance', 'set_appearance', 'patch_record'],
  },
  settings: {
    title: 'Chat defaults and keyboard behavior',
    labels: ['app.settings', 'chat_defaults.heading', 'chat_behavior.heading'],
    actions: ['chat_defaults', 'set_chat_defaults', 'chat_behavior', 'set_chat_behavior'],
  },
  operator: {
    title: 'ChatGPT desktop operator and permissions',
    labels: ['operator.heading', 'operator.permissions'],
    actions: ['list_chats', 'overview', 'story', 'memory', 'request_status', 'wait_for_operation', 'list_library', 'compare_generations'],
  },
  data: {
    title: 'Local data, backups and wipe',
    labels: ['application_settings.data_backup', 'application_settings.wipe_application_data'],
    actions: ['wipe_preview', 'wipe', 'request_status'],
  },
  phone: {
    title: 'Owner password, phone access and HTTPS certificates',
    labels: ['application_settings.phone_lan_access', 'app.owner_password', 'access.create', 'access.change'],
    actions: ['phone_access', 'set_phone_access', 'manage_certificate'],
  },
};
