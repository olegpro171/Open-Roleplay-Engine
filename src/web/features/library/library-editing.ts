import type { SetupReturn } from '../../workspace/library/library-navigation';
import { type MessageText, t } from '../../localization/localization';
import type { PromptEditorTab } from './presets/PromptEditor';
import { defaultConnection } from './connections/connection-form';
import { newLibraryLabel } from '../../localization/localization-labels';
import { defaultPrompt, markerLabel, type LibraryKind, type LibrarySnapshot, type WorkspaceLibrary, type PromptPreset } from '../../../shared/library';
import type { ConnectionTab } from './connections/ConnectionFields';
import type { CharacterTab } from './characters/CharacterEditor';
import { newContextPresetDefaults } from '../../../shared/default-context-preset';
import { newLorebook } from '../../../shared/lorebook';
import type { LorebookView } from './lorebooks/LorebookEditor';

export type LibraryNotice = { message: MessageText; returnFocus?: HTMLElement | null };
export type LibraryEditorView = { kind: 'characters'; tab: CharacterTab } | { kind: 'lorebooks'; view: LorebookView }
  | { kind: 'connections'; tab: ConnectionTab } | { kind: 'prompts'; tab: PromptEditorTab };

// The category determines the shape of both a saved record and a new editor.
// Keep revision and key-presence metadata out of editable fields.
type SavedRecord<K extends LibraryKind> = LibrarySnapshot[K][number] & { hasApiKey?: boolean };
export type LibraryEditing<K extends LibraryKind = LibraryKind> = {
  [Kind in K]: {
    kind: Kind;
    data: Omit<SavedRecord<Kind>, 'id' | 'revision' | 'hasApiKey'>;
    id?: string;
    recordRevision?: number;
    revision: number;
    hasApiKey?: boolean;
    returnTo?: SetupReturn;
    listScrollTop?: number;
    view?: LibraryEditorView;
  }
}[K];
export type LibraryRecord = LibraryEditing['data'];

function newPrompt(): PromptPreset {
  const sourceMarkers = defaultPrompt.blocks.filter(block => block.kind === 'marker')
    .map(block => ({ ...structuredClone(block), name: markerLabel(block.marker) }));
  return {
    name: newLibraryLabel('prompts'),
    blocks: [
      { id: 'pre-history-instructions', name: t('libraries.pre_history_instructions'), enabled: true, kind: 'text', role: 'system', text: '' },
      ...sourceMarkers,
      { id: 'post-history-instructions', name: t('libraries.post_history_instructions'), enabled: true, kind: 'text', role: 'system', text: '' },
    ],
  };
}

export function savedEditor<K extends LibraryKind>(library: WorkspaceLibrary, kind: K, id: string, returnTo?: SetupReturn): LibraryEditing<K> | null {
  const records: readonly SavedRecord<K>[] | undefined = library.records[kind];
  const record = records?.find(item => item.id === id);
  if (!record) return null;
  const { id: recordId, revision: recordRevision, hasApiKey, ...data } = record;
  return { kind, id: recordId, recordRevision, revision: library.revision, data, hasApiKey, returnTo };
}

export function newEditor(kind: LibraryKind, revision: number): LibraryEditing {
  switch (kind) {
    case 'characters': return { kind, revision, data: {
      name: '', titleComment: '', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', lorebookId: null,
    } };
    case 'personas': return { kind, revision, data: { name: '', titleComment: '', description: '' } };
    case 'lorebooks': return { kind, revision, data: newLorebook() };
    case 'connections': return { kind, revision, data: defaultConnection };
    case 'prompts': return { kind, revision, data: newPrompt() };
    case 'contexts': return { kind, revision, data: { ...structuredClone(newContextPresetDefaults), name: newLibraryLabel(kind) } };
  }
}
