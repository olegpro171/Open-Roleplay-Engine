import { expandActionMacros } from './names.js';
import { AppError } from './errors.js';
import { modelText } from './model-text.js';
import { message } from '../shared/localization.js';
import { defaultImpersonateInstruction } from '../shared/default-prompt.js';
import { impersonateBlockIds } from '../shared/library.js';
import { inlineSettingsPrompt } from './inline-prompt.js';
import type { EngineSnapshot } from '../shared/contracts.js';

// Project the request sources before preparation so every replay/measurement sees
// the same layout as the final provider request. Stored sources remain untouched.
export function impersonationView(snapshot: EngineSnapshot, draft: string): EngineSnapshot {
  const { prompt } = snapshot.sources;
  const main = prompt ?? inlineSettingsPrompt(snapshot.settings.instructions);
  const selected = impersonateBlockIds(main.blocks);
  const blocks = main.blocks.filter(block => selected.has(block.id)).map(block => {
    // Card depth notes are instructions for the character's reply.
    if (block.kind === 'marker' && block.marker === 'messages') return { ...block, enabled: true, allowDepthPrompt: false };
    return block.enabled ? block : { ...block, enabled: true };
  });
  return {
    ...snapshot,
    sources: { ...snapshot.sources, prompt: {
      id: prompt?.id ?? 'impersonate', revision: prompt?.revision ?? 0, name: 'Impersonate', blocks,
      impersonateInstruction: prompt?.impersonateInstruction,
      includeImpersonateInstruction: prompt?.includeImpersonateInstruction,
    } },
    turnInstruction: { kind: 'impersonate', draft },
  };
}

export function impersonationInstruction(custom: string | undefined, draft: string, user: string, char: string) {
  const template = custom?.trim() ? custom : defaultImpersonateInstruction;
  const values: Record<string, string> = { draft, user, char };
  const result = expandActionMacros(template, /{{\s*(draft|user|char)\s*}}/gi, values, message('impersonate.instruction_length'));
  const content = modelText(result);
  if (!content.trim()) throw new AppError(422, 'empty_instruction', message('impersonate.empty_instruction'));
  return content;
}
