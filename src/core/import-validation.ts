import { z } from 'zod';
import { localizedMessageSchema, message, MessageError, type LocalizedMessage } from '../shared/localization.js';
import { validationMessage } from '../shared/localization-validation.js';
import { AppError } from './errors.js';

export function parseImport<T>(kind: 'card' | 'lorebook', parse: () => T): T {
  try { return parse(); }
  catch (error) {
    if (error instanceof z.ZodError || error instanceof AppError) throw error;
    const fallback = kind === 'card' ? 'errors.invalid_card' : 'errors.the_imported_lorebook_could_not_be_read';
    throw new AppError(400, 'invalid_' + kind, error instanceof MessageError ? error.localized : message(fallback));
  }
}

type ImportIssue = { path: string; location?: LocalizedMessage; localized: LocalizedMessage };

export class ImportValidationError extends AppError {
  constructor(readonly issues: ImportIssue[]) {
    super(400, 'invalid_input', issues.map(({ path, localized }) => path ? `${path}: ${localized.fallback}` : localized.fallback).join(' '));
  }
}

// Use source order, starting at 1. Never include imported prose, filenames or map keys.
export function importPositions(indices: number[]) {
  const ranges: string[] = [];
  for (let i = 0; i < indices.length; i++) {
    if (ranges.length === 8) return `${ranges.join(', ')}, … (+${indices.length - i})`;
    const start = indices[i];
    while (indices[i + 1] === indices[i] + 1) i++;
    ranges.push(start === indices[i] ? String(start) : `${start}–${indices[i]}`);
  }
  return ranges.join(', ');
}

function explanation(issue: z.core.$ZodIssue) {
  if (issue.code === 'custom') {
    const authored = localizedMessageSchema.safeParse(issue.params?.localized);
    if (authored.success) return authored.data;
  }
  if (issue.code === 'too_small' && issue.path.at(-1) === 'name' && issue.minimum === 1) return message('importErrors.name');
  if (issue.code === 'invalid_type') {
    if (issue.expected === 'never') return message('importErrors.ambiguous_entry_mixes_standard_and_world_info_field');
    if (issue.expected === 'boolean') return message('importErrors.boolean');
  }
  return validationMessage(issue);
}

/** Group repeated file errors before the API issue limit, including errors in World Info maps. */
export function parseImported<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const groups = new Map<string, { field: string; list: string; indices: number[]; localized: LocalizedMessage }>();
  let omitted = 0;
  for (const issue of parsed.error.issues) {
    const [list, index] = issue.path;
    const indexed = typeof index === 'number' && (list === 'entries' || list === 'personas' || list === 'alternate_greetings');
    const field = issue.path.slice(indexed ? 2 : 0).join('.');
    const localized = explanation(issue);
    const key = JSON.stringify([indexed ? list : '', field, localized]);
    let group = groups.get(key);
    if (!group) {
      if (groups.size === 12) { omitted++; continue; }
      group = { field, list: indexed ? String(list) : '', indices: [], localized };
      groups.set(key, group);
    }
    if (indexed && group.indices.at(-1) !== index + 1) group.indices.push(index + 1);
  }
  const issues: ImportIssue[] = Array.from(groups.values(), ({ field, list, indices, localized }) => {
    if (!list) return { path: field, localized };
    const key = list === 'entries' ? 'importErrors.entries' : list === 'personas' ? 'importErrors.personas' : 'importErrors.greetings';
    const location = message(key, { positions: importPositions(indices), suffix: field ? ` — ${field}` : '' });
    return { path: location.fallback, location, localized };
  });
  if (omitted) issues.push({ path: '', localized: message('importErrors.more', { omitted }) });
  throw new ImportValidationError(issues);
}
