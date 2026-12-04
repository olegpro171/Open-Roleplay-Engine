import { message, type MessageKey, type MessageParameters } from '../shared/localization.js';
import { z } from 'zod';
import { AppError } from './errors.js';
import { canonicalTagName, normalizeTagName, tagLimits, type TagCandidates } from '../shared/tags.js';

/** Modern nested data is authoritative; compatibility root fields are never combined. */
export function readEmbeddedTags(source: unknown): TagCandidates {
  const raw = z.record(z.string(), z.unknown()).parse(source);
  const data = raw.spec === 'chara_card_v2' || raw.spec === 'chara_card_v3' ? z.record(z.string(), z.unknown()).parse(raw.data) : raw;
  const candidates = new Map<string, TagCandidates['candidates'][number]>();
  const notices: TagCandidates['notices'] = [];
  let noticeCount = 0;
  function notice(key: MessageKey, params?: MessageParameters) {
    noticeCount++;
    if (notices.length < tagLimits.diagnostics) notices.push(message(key, params));
  }
  const tags = data.tags;
  if (tags !== undefined && !Array.isArray(tags)) notice('tags.metadata_not_array');
  if (Array.isArray(tags)) {
    if (tags.length > tagLimits.metadataEntries) throw new AppError(400, 'tag_metadata_limit', message("errors.embedded_tag_metadata_exceeds_entries_reduce_the_source", { metadataEntries: String(tagLimits.metadataEntries) }));
    let characters = 0;
    for (let index = 0; index < tags.length; index++) {
      const value: unknown = tags[index];
      if (typeof value !== 'string') { notice('tags.metadata_not_text', { position: index + 1 }); continue; }
      characters += value.length;
      if (characters > tagLimits.metadataCharacters) throw new AppError(400, 'tag_metadata_limit', message("errors.embedded_tag_text_exceeds_characters_reduce_the_source", { metadataCharacters: String(tagLimits.metadataCharacters) }));
      const name = normalizeTagName(value);
      if (!name) { notice('tags.metadata_blank', { position: index + 1 }); continue; }
      const key = canonicalTagName(name), existing = candidates.get(key);
      if (existing) existing.sourceIndexes.push(index);
      else {
        if (candidates.size >= tagLimits.candidates) throw new AppError(400, 'tag_metadata_limit', message("errors.embedded_tags_exceed_unique_candidates_reduce_the_source", { candidates: String(tagLimits.candidates) }));
        candidates.set(key, { name, key, sourceIndexes: [index], eligible: name.length <= tagLimits.name });
        if (name.length > tagLimits.name) notice('tags.metadata_name_limit', { position: index + 1, limit: tagLimits.name });
      }
    }
  }
  return { candidates: [...candidates.values()], notices, omittedNotices: noticeCount - notices.length };
}
