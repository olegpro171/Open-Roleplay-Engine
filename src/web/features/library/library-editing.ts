import type { MessageText } from '../../localization/localization';
import type { PromptEditorTab } from './presets/PromptEditor';
import { defaultConnection } from './connections/connection-form';
import { newLibraryLabel } from '../../localization/localization-labels';
import { t } from '../../localization/localization';
import type { ConnectionRecord } from '../../../shared/contracts';
import { defaultPrompt, markerLabel, type LibraryCharacter, type LibraryPersona, type LibraryKind, type LibrarySnapshot, type PromptPreset } from '../../../shared/library';
import type { ConnectionTab } from './connections/ConnectionFields';
import type { CharacterTab } from './characters/CharacterEditor';
import type { ContextPreset } from '../../../shared/context';
import { newContextPresetDefaults } from '../../../shared/default-context-preset';
import { newLorebook, type Lorebook } from '../../../shared/lorebook';
import type { LorebookView } from './lorebooks/LorebookEditor';
import type { SetupReturn } from './library-draft';

export type LibraryNotice = { message: MessageText; returnFocus?: HTMLElement | null };
export type Run = (action: () => Promise<unknown>) => Promise<boolean>;
export type LibraryRecord = LibraryCharacter | LibraryPersona | PromptPreset | ConnectionRecord | ContextPreset | Lorebook;
export type LibraryCategory = LibraryKind | 'chats';

export type LibraryEditorView = { kind: 'characters'; tab: CharacterTab } | { kind: 'lorebooks'; view: LorebookView }
  | { kind: 'connections'; tab: ConnectionTab } | { kind: 'prompts'; tab: PromptEditorTab };
export type LibraryEditing = {
  kind: LibraryKind; id?: string; recordRevision?: number; revision: number; data: LibraryRecord; hasApiKey?: boolean; returnTo?: SetupReturn;
  listScrollTop?: number; view?: LibraryEditorView;
};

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

export function savedEditor(library: LibrarySnapshot, kind: LibraryKind, id: string, returnTo?: SetupReturn): LibraryEditing | null {
  const record = library[kind].find(record => record.id === id);
  if (!record) return null;
  const { id: _id, revision: recordRevision, hasApiKey, ...data } = { ...record, hasApiKey: 'hasApiKey' in record && record.hasApiKey };
  return { kind, id, recordRevision, revision: library.revision, data, hasApiKey, returnTo };
}

export function newEditor(kind: LibraryKind, revision: number): LibraryEditing {
  if (kind === 'contexts') {
    return { kind, revision, data: { ...structuredClone(newContextPresetDefaults), name: newLibraryLabel('contexts') } };
  }
  const data = kind === 'lorebooks' ? newLorebook()
    : kind === 'connections' ? defaultConnection
    : kind === 'prompts' ? newPrompt()
    : kind === 'personas' ? { name: '', titleComment: '', description: '' }
    : { name: '', titleComment: '', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', lorebookId: null };
  return { kind, revision, data };
}
