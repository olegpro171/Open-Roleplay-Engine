import { standardPresetIds } from './standard-preset-ids.js';
import { englishContextPreset, russianContextPreset } from './default-context-preset.js';
import { factoryPrompt } from './default-prompt.js';
import { englishPrompt } from './default-prompt-en.js';
import type { ContextPreset } from './context.js';
import type { PromptPreset } from './library.js';

export type StandardPreset = {
  id: string;
  locale: 'ru' | 'en';
  version: number;
} & ({ kind: 'prompts'; data: PromptPreset } | { kind: 'contexts'; data: ContextPreset });

// These are library identities. The version records the shipped content independently of an owner's edits.
export const standardPresets: readonly StandardPreset[] = [
  { id: standardPresetIds.ru.prompts, kind: 'prompts', locale: 'ru', version: 2, data: factoryPrompt },
  { id: standardPresetIds.ru.contexts, kind: 'contexts', locale: 'ru', version: 2, data: russianContextPreset },
  { id: standardPresetIds.en.prompts, kind: 'prompts', locale: 'en', version: 2, data: englishPrompt },
  { id: standardPresetIds.en.contexts, kind: 'contexts', locale: 'en', version: 1, data: englishContextPreset },
];
