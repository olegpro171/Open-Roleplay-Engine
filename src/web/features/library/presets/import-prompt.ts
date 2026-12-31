import { ZodError } from 'zod';
import { LocalizedError, message as msg } from '../../../localization/localization';
import { validationMessage } from '../../../../shared/localization-validation';
import type { PromptPreset } from '../../../../shared/library';
import { upgradePrompt } from '../../../../core/prompt-upgrade';

export function readImportedPrompt(value: unknown): PromptPreset {
  try {
    return upgradePrompt(value);
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    const issue = error.issues[0];
    const field = issue?.path.join('.');
    if (field) throw new LocalizedError(msg('library_import.invalid_prompt_field', { field }));
    if (issue?.code === 'custom') throw new LocalizedError(validationMessage(issue));
    throw new LocalizedError(msg('library_import.invalid_prompt'));
  }
}
