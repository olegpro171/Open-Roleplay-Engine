import type { Nodes } from 'mdast';
import { editSchema } from '../shared/contracts.js';
import { message } from '../shared/localization.js';
import { turnPictureKey, turnPictureMarkdown } from '../shared/turn-pictures.js';
import { AppError } from './errors.js';
import { parseMarkdown } from './model-text.js';

// Follow the same Markdown grammar as display and model filtering. Code, unused
// definitions and plain links do not keep an attachment alive.
export function turnPictureKeys(text: string): Set<string> {
  const keys = new Set<string>();
  if (!text.includes('![')) return keys;
  const references = new Set<string>();
  const definitions = new Map<string, string>();
  function collect(url: string) {
    const key = turnPictureKey(url);
    if (key) keys.add(key);
  }
  function visit(node: Nodes) {
    if (node.type === 'image') collect(node.url);
    if (node.type === 'imageReference') references.add(node.identifier);
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    if ('children' in node) node.children.forEach(visit);
  }
  visit(parseMarkdown(text));
  for (const id of references) collect(definitions.get(id) ?? '');
  return keys;
}

export function appendTurnPictures(text: string, keys: string[]): string {
  const result = [...(text ? [text] : []), ...keys.map(turnPictureMarkdown)].join('\n\n');
  if (!editSchema.shape.text.safeParse(result).success) {
    throw new AppError(422, 'turn_picture_length', message('turn_pictures.too_long'));
  }
  const rendered = turnPictureKeys(result);
  if ([...keys, ...turnPictureKeys(text)].some(key => !rendered.has(key))) {
    throw new AppError(422, 'turn_picture_placement', message('turn_pictures.placement'));
  }
  return result;
}
