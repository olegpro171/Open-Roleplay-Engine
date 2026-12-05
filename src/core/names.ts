import type { LocalizedMessage } from '../shared/localization.js';
import { AppError } from './errors.js';

export function replaceNameMacros(text: string, user: string, character: string): string {
  return text.replace(/{{\s*(user|char)\s*}}/gi, (_match, key: string) => key.toLowerCase() === 'user' ? user : character);
}

export function expandActionMacros(template: string, pattern: RegExp, values: Record<string, string>, lengthError: LocalizedMessage): string {
  let length = template.length;
  return template.replace(pattern, (match, key: string) => {
    const value = values[key.toLowerCase()];
    length += value.length - match.length;
    // Bound repeated insertions before allocating the expanded string.
    if (length > 4_000_000) throw new AppError(422, 'instruction_too_long', lengthError);
    return value;
  });
}
