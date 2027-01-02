import { LocalizedError, errorText, message as msg } from '../../localization/localization';
import { chatBehaviorStatusSchema } from '../../../shared/chat-behavior';
import { appearanceStatusSchema } from '../../../shared/appearance';
import { chatDefaultsStatusSchema } from '../../../shared/chat-defaults';
import { api, ApiError } from '../../platform/api';
import { fullRefresh, type RefreshScope } from './refresh-queue';
import type { LibraryView, WorkspaceLibrary, UnchangedLibrary } from '../../../shared/library';
import { transcriptInitialSize, type StorySnapshot } from '../../../shared/transcript';

export function storyHasPicture(library: WorkspaceLibrary, chatId: string | null) {
  const characterId = library.chats.find(chat => chat.id === chatId)?.characterId;
  return Boolean(characterId && library.characterPictures.some(picture => picture.characterId === characterId));
}

// The parallel metadata batch and each subsequent transcript read get
// independent deadlines. Only the active phase can report a timeout.
export function workspaceLoad(view: LibraryView, cancellation: AbortSignal) {
  const deadline = () => AbortSignal.any([cancellation, AbortSignal.timeout(15_000)]);
  let signal = deadline();
  const requiredReads = new Map<string, boolean>();
  const read = <T>(path: string) => api<T>(path, 'GET', undefined, signal);
  const readRequired = async <T>(path: string, query = '') => {
    requiredReads.set(path, false);
    const value = await read<T>(path + query);
    requiredReads.set(path, true);
    return value;
  };

  async function loadMetadata(cached: WorkspaceLibrary | null, requested: RefreshScope, requestedChat: string | null) {
    const scope = cached ? requested : fullRefresh;
    // Every category includes the index. Never send a known revision for
    // missing records, even if a different category has the same revision.
    const compatible = cached && (view === 'index' || cached.view === view);
    // Creation and import can select a branch before a queued refresh sees it in the library.
    const readLibrary = !compatible || scope.library || (requestedChat && !cached?.chats.some(branch => branch.id === requestedChat));
    const libraryQuery = new URLSearchParams({ view });
    if (compatible && cached.builtinPresetCatalog) {
      libraryQuery.set('knownRevision', String(cached.revision));
      libraryQuery.set('knownBuiltinCatalog', cached.builtinPresetCatalog);
    }
    const [update, appearanceResult, defaults, behaviorResult] = await Promise.all([
      readLibrary ? readRequired<WorkspaceLibrary | UnchangedLibrary>('/library', `?${libraryQuery}`) : null,
      scope.appearance ? read<unknown>('/application/appearance')
        .then(value => ({ value: appearanceStatusSchema.parse(value), error: null }))
        .catch(error => ({ value: null, error: errorText(error, msg("app.chat_appearance_could_not_be_loaded")) })) : null,
      scope['chat-defaults'] ? readRequired<unknown>('/application/chat-defaults').then(value => chatDefaultsStatusSchema.parse(value)) : null,
      scope['chat-behavior'] ? read<unknown>('/application/chat-behavior')
        .then(value => ({ value: chatBehaviorStatusSchema.parse(value), error: null }))
        .catch(error => ({ value: null, error: errorText(error, msg('chat_behavior.read_failed')) })) : null,
    ]);
    let items: WorkspaceLibrary;
    if (!update) {
      if (!cached) throw new LocalizedError(msg('app.library_refresh_has_no_matching_saved_version'));
      items = cached;
    } else if ('unchanged' in update) {
      if (!compatible || cached.revision !== update.revision) throw new LocalizedError(msg("app.library_refresh_has_no_matching_saved_version"));
      items = { ...cached, chats: update.chats };
    } else items = update;
    const selected = items.chats.find(branch => branch.id === requestedChat)?.id ?? null;
    return { scope, items, changed: Boolean(update), selected, appearanceResult, behaviorResult, defaults };
  }

  async function loadStory(path: string, parameters: URLSearchParams, isCurrent: () => boolean) {
    signal = deadline();
    try {
      const story = await readRequired<StorySnapshot>(path, `?${parameters}`);
      return { story, windowReset: false };
    } catch (error) {
      if (!isCurrent() || !(error instanceof ApiError) || error.status !== 409) throw error;
      // The anchor disappeared. Keep the draft and edit revisions on the fallback read.
      parameters.delete('anchor');
      parameters.delete('limit');
      signal = deadline();
      const story = await readRequired<StorySnapshot>(path, `?${parameters}`);
      return { story, windowReset: true };
    }
  }

  return { timedOut: () => signal.aborted && !cancellation.aborted, requiredReads, loadMetadata, loadStory };
}

export function storyParameters(
  current: StorySnapshot | null, selected: string, knownDraftRevision: number,
  editingTurnId: string | undefined, followingLatest: boolean,
) {
  const page = current?.id === selected ? current.page : undefined;
  const parameters = new URLSearchParams({
    limit: String(Math.max(transcriptInitialSize, page?.turns.length ?? 0)),
    knownDraftRevision: String(knownDraftRevision),
  });
  if (editingTurnId) parameters.set('editingTurnId', editingTurnId);
  if (page?.turns[0] && (page.hasNewer || !followingLatest || editingTurnId)) {
    parameters.set('anchor', page.turns[0].id);
  }
  return parameters;
}
