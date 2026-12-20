import { LocalizedError, useTextState, errorText, message as msg } from '../../../localization/localization';
import { newId } from '../../../platform/uuid';
import type { BackupFileAction } from './BackupFileDialog';
import type { BackupFileInfo } from './BackupFileSummary';
import { BackupUploadError, uploadBackup } from './backup-upload';
import { startDownload } from '../../../platform/downloads';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { backupReviewSchema, dataCommandSchema, type BackupReview, type DataOutcome } from '../../../../shared/backups';
import { api, ApiError } from '../../../platform/api';
import { z } from 'zod';
import { useConfirmation } from '../../../ui/dialogs/Confirmation';

const commandSchema = z.object({ path: z.string().regex(/^\/data\/(wipe|stages\/[0-9a-f-]+\/import)$/), body: dataCommandSchema });
type Command = z.infer<typeof commandSchema>;
const commandKey = 'ore-data-management-command';

function recoveredCommand(): Command | null {
  try { const saved = localStorage.getItem(commandKey); return saved ? commandSchema.parse(JSON.parse(saved)) : null; }
  catch { return null; }
}

export function useBackupManagement(onDataCommandRecoveryChange: (recovering: boolean) => void) {
  const [review, setReview] = useState<(BackupReview & { file: BackupFileInfo }) | null>(null);
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false), [error, setError] = useTextState('');
  const [errorDetails, setErrorDetails] = useTextState('');
  const [uncertain, setUncertain] = useState<Command | null>(recoveredCommand);
  const [progressId, setProgressId] = useState<string>();
  const [uploaded, setUploaded] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [fileAction, setFileAction] = useState<BackupFileAction | null>(null);
  const recoveringDataCommand = restoreOpen || uncertain !== null;
  useLayoutEffect(() => {
    // The epoch can change before this tab receives its command response.
    // Keep the command's dialog and receipt recovery ahead of the generic reload warning.
    onDataCommandRecoveryChange(recoveringDataCommand);
    return () => onDataCommandRecoveryChange(false);
  }, [onDataCommandRecoveryChange, recoveringDataCommand]);
  const mounted = useRef(true), pending = useRef(false), stage = useRef<string | null>(null);
  const confirm = useConfirmation();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const stageId = stage.current;
      if (!stageId || pending.current) return;
      // The server can still need this file when an unacknowledged command is retried.
      if (recoveredCommand()?.path === `/data/stages/${stageId}/import`) return;
      void api(`/data/stages/${stageId}`, 'DELETE', {}).catch(() => {});
    };
  }, []);

  async function run(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(''); setErrorDetails('');
    try { await action(); } catch (error) {
      if (mounted.current) {
        setError(errorText(error, msg("application_settings.data_management_failed_try_again")));
        setErrorDetails(error instanceof BackupUploadError ? error.details ?? '' : '');
      }
    }
    finally {
      pending.current = false;
      if (mounted.current) { setProgressId(undefined); setBusy(false); }
    }
  }

  async function download(exportPassword: string, confirmedPassword: string) {
    await run(async () => {
      if (exportPassword !== confirmedPassword) throw new LocalizedError(msg('application_settings.backup_password_mismatch'));
      const id = newId(); setProgressId(id);
      const prepared = await api<unknown>('/data/backup', 'POST', { password: exportPassword, progressId: id });
      if (!mounted.current) return;
      startDownload(prepared);
      setFileAction(null);
    });
  }

  async function select(file: File, importPassword: string) {
    await run(async () => {
      setUploaded(0);
      if (stage.current) await discardStage();
      const id = newId(); setProgressId(id);
      const value = await uploadBackup(file, importPassword, id, sent => { if (mounted.current) setUploaded(sent); });
      if (!mounted.current) { await api(`/data/stages/${value.stageId}`, 'DELETE', {}); return; }
      stage.current = value.stageId;
      setOffset(0);
      setReview({ ...value, file: { name: file.name, size: file.size } });
      setUncertain(null);
      setFileAction(null);
    });
  }

  async function discardStage() {
    try { await api(`/data/stages/${stage.current}`, 'DELETE', {}); }
    catch (error) { if (!(error instanceof ApiError && error.code === 'backup_expired')) throw error; }
    stage.current = null;
    setReview(null);
  }

  async function refresh(next?: number) {
    if (!review) return;
    setLoading(true); setError(''); setErrorDetails('');
    try {
      const query = next === undefined ? '' : `?view=captured&offset=${next}`;
      const value = backupReviewSchema.parse(await api<unknown>(`/data/stages/${review.stageId}${query}`));
      if (mounted.current && stage.current === review.stageId) { setOffset(next ?? 0); setReview({ ...value, file: review.file }); }
    } catch (error) { if (mounted.current) setError(errorText(error, msg("application_settings.review_could_not_be_loaded_retry"))); }
    finally { if (mounted.current) setLoading(false); }
  }

  async function execute(command: Command) {
    setUncertain(command);
    // Persist only command identity/digests; no file bytes or credentials enter browser storage.
    localStorage.setItem(commandKey, JSON.stringify(command));
    let result: DataOutcome;
    try { result = await api<DataOutcome>(command.path, 'POST', command.body); }
    catch (error) {
      if (error instanceof ApiError && error.status < 500) { localStorage.removeItem(commandKey); setUncertain(null); }
      throw error;
    }
    if (result.ok) {
      localStorage.removeItem(commandKey);
      if (stage.current && command.path === '/data/wipe') await api(`/data/stages/${stage.current}`, 'DELETE', {});
      stage.current = null;
      setUncertain(null);
      setReview(null);
      // Reload all authoritative state only after committed success. Browser drafts retain their old epoch for review.
      window.location.reload();
    }
  }

  function restore(command: Command) {
    if (pending.current) return;
    setRestoreOpen(true);
    void run(() => execute(command));
  }

  function retry() {
    if (!uncertain) return;
    if (uncertain.path === '/data/wipe') void run(() => execute(uncertain));
    else restore(uncertain);
  }

  function requestWipe() {
    void run(async () => {
      const preview = await api<{ token: string; digest: string }>('/data/wipe-preview');
      confirm({
        title: msg('application_settings.wipe_application_data_2'),
        message: msg('application_settings.all_saved_story_content_libraries_api_keys'),
        actionLabel: msg('application_settings.wipe_application_data'),
        onConfirm: () => void run(() => execute({ path: '/data/wipe', body: { ...preview, requestId: newId(), overwrite: true } })),
      });
    });
  }

  function commitReview() {
    if (!review) return;
    confirm({
      title: msg(review.overlaps ? 'application_settings.overwrite_overlapping_records' : 'application_settings.import_backup_2'),
      message: msg('application_settings.additions_and_overwrites_overlapping_chats_lose_all', { additions: review.additions, overlaps: review.overlaps }),
      actionLabel: msg(review.overlaps ? 'application_settings.overwrite_and_import' : 'application_settings.import_backup'),
      onConfirm: () => restore({ path: `/data/stages/${review.stageId}/import`, body: { requestId: newId(), digest: review.digest, token: review.token, overwrite: review.overlaps > 0 } }),
    });
  }

  function cancelReview(onDiscard: () => void) {
    void run(async () => {
      await discardStage();
      if (mounted.current) onDiscard();
    });
  }

  function chooseFileAction(action: BackupFileAction | null) {
    if (pending.current) return;
    setError('');
    setErrorDetails('');
    setFileAction(action);
  }

  function submitFile(password: string, confirmation: string) {
    if (fileAction?.kind === 'save') void download(password, confirmation);
    else if (fileAction?.kind === 'import') void select(fileAction.file, password);
  }

  return {
    review, offset, busy, loading, uncertain, error, errorDetails, restoreOpen, fileAction, progressId, uploaded,
    retry, refresh, requestWipe, commitReview, cancelReview, chooseFileAction, submitFile,
    dismissError: () => setError(''),
    closeRestore: () => { setRestoreOpen(false); setError(''); },
  };
}

export type BackupManagement = ReturnType<typeof useBackupManagement>;
