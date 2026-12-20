import { message, MessageError } from '../../../shared/localization';

export function parseLibraryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new MessageError(message('library_import.invalid_json'));
  }
}
