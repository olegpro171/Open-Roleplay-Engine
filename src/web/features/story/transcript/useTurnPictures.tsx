import { useCallback, useRef, useState } from 'react';
import { pictureLimits } from '../../../../shared/pictures';
import { maxTurnPicturesPerUpload, type AttachTurnPictures } from '../../../../shared/turn-pictures';
import { errorText, message, t, useLocale, type MessageText } from '../../../localization/localization';
import { api, ApiError, datasetChanged } from '../../../platform/api';
import { newId } from '../../../platform/uuid';
import { InlineNotice, NoticeDismiss } from '../../../ui/InlineNotice';
import type { RunCommand } from '../../../workspace/sync/useWorkspaceCommands';

type Target = Omit<AttachTurnPictures, 'requestId'> & { turnId: string; ordinal: number };
export type AttachPictures = (target: Target, files: File[]) => void;
type Upload = { chatId: string; ordinal: number; path: string; body: Blob };
type State = { uploading: true; ordinal: number } | { uploading: false; error: MessageText; retry?: Upload };

export const turnPicturesPath = (chatId: string, turnId: string) =>
  `/chats/${encodeURIComponent(chatId)}/turns/${encodeURIComponent(turnId)}/pictures`;

// Keep a frozen upload across Story navigation and an uncertain response.
// File bytes never enter a draft, local storage, or another branch's command.
export function useTurnPictures(chatId: string | null, command: RunCommand, locked: boolean) {
  useLocale();
  const [states, setStates] = useState(() => new Map<string, State>());
  const inFlight = useRef(false);
  const state = chatId ? states.get(chatId) : undefined;
  const update = useCallback((id: string, next?: State) => {
    setStates(current => {
      const result = new Map(current);
      if (next) result.set(id, next);
      else result.delete(id);
      return result;
    });
  }, []);

  const save = useCallback(async (upload: Upload) => {
    if (inFlight.current || datasetChanged()) return;
    inFlight.current = true;
    const { chatId: id, ordinal } = upload;
    update(id, { uploading: true, ordinal });
    // Let the workspace refresh even after a failed acknowledgement. Report
    // errors here so they stay with the right branch and its retry action.
    try {
      await command(async () => {
        try {
          await api(upload.path, 'POST', upload.body);
          update(id);
        } catch (error) {
          const rejected = error instanceof ApiError && error.status < 500;
          update(id, { uploading: false, retry: rejected && error.status !== 429 ? undefined : upload,
            error: rejected ? errorText(error) : message('turn_controls.picture_retry', { turn: ordinal }) });
        }
      });
    } finally { inFlight.current = false; }
  }, [command, update]);

  const attach = useCallback<AttachPictures>(({ turnId, ordinal, ...target }, files) => {
    if (!chatId || !files.length) return;
    const error = files.length > maxTurnPicturesPerUpload
      ? message('turn_controls.picture_limit', { limit: maxTurnPicturesPerUpload })
      : files.some(file => file.size > pictureLimits.bytes) ? message('pictures.pictures_are_limited_to_10_mb')
      : files.some(file => !file.size) ? message('pictures.could_not_read_this_picture') : null;
    if (error) return update(chatId, { uploading: false, error });
    const input = { ...target, requestId: newId(), sizes: files.map(file => file.size) };
    const path = `${turnPicturesPath(chatId, turnId)}?command=${encodeURIComponent(JSON.stringify(input))}`;
    void save({ chatId, ordinal, path, body: new Blob(files) });
  }, [chatId, save, update]);

  const retry = state && !state.uploading ? state.retry : undefined;
  const notice = chatId && state && (state.uploading
    ? <InlineNotice tone="neutral" role="status" message={message('turn_controls.picture_upload', { turn: state.ordinal })} />
    : <InlineNotice message={state.error} dismissButton={<NoticeDismiss onClick={() => update(chatId)} />}>
      {retry && <button type="button" className="secondary" disabled={locked} onClick={() => void save(retry)}>{t('settings.retry')}</button>}
    </InlineNotice>);
  return { attach: chatId && !locked && !retry && !state?.uploading ? attach : undefined, notice };
}
