import { message, MessageError } from '../../../shared/localization';

export function parseLibraryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new MessageError(message('library_import.invalid_json'));
  }
}

export async function readLibraryJson(file: File): Promise<unknown> {
  const bytes = await file.arrayBuffer();
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new MessageError(message('library_import.invalid_utf8')); }
  return parseLibraryJson(text);
}
