import type { BackupManagement } from './useBackupManagement';
import { DisclosureSummary } from '../../../ui/DisclosureSummary';
import { t, message as msg, useLocale } from '../../../localization/localization';
import { LibraryImport } from '../../../ui/files/LibraryImport';
import { BackupFileDialog, BackupRestoreDialog } from './BackupFileDialog';
import { BackupInspection } from './BackupInspection';
import { Icon } from '../../../ui/Icon';
import { ConditionWarning, WarningDialog } from '../../../ui/dialogs/WarningDialog';

export function BackupNotices({ manager }: { manager: BackupManagement }) {
  useLocale();
  const { uncertain, busy, restoreOpen, fileAction, error, errorDetails } = manager;
  if (restoreOpen) return null;
  if (uncertain) return busy ? null : <ConditionWarning
    message={msg('application_settings.the_command_may_have_committed_retry_this')}
    recovery={{ label: t('application_settings.retry_data_command'), run: manager.retry }}>
    {error && <p>{error}</p>}
  </ConditionWarning>;
  return error && !fileAction ? <WarningDialog message={error} close={manager.dismissError}>
    {errorDetails && <details className="backup-error-details"><DisclosureSummary>{t("application_settings.details")}</DisclosureSummary><pre>{errorDetails}</pre></details>}
  </WarningDialog> : null;
}

export function BackupDialogs({ manager }: { manager: BackupManagement }) {
  const { restoreOpen, busy, fileAction, progressId, uploaded, error, errorDetails } = manager;
  return <>
    {restoreOpen && <BackupRestoreDialog busy={busy} error={error} close={manager.closeRestore} />}
    {fileAction && <BackupFileDialog action={fileAction} progressId={progressId} uploaded={uploaded} busy={busy}
      error={error} errorDetails={errorDetails} cancel={() => manager.chooseFileAction(null)} submit={manager.submitFile} />}
  </>;
}

export function BackupSettings({ manager, desktop, openLibraries, onDiscard }: {
  manager: BackupManagement;
  desktop: boolean;
  openLibraries: () => void;
  onDiscard: () => void;
}) {
  useLocale();
  const { review, busy, loading, uncertain, offset, chooseFileAction } = manager;
  return <section className="settings-group" aria-labelledby="data-heading">
    <h2 id="data-heading" tabIndex={-1}>{t('application_settings.data')}</h2>
    <section className="settings-section" aria-labelledby="data-backup-heading">
      <h3 id="data-backup-heading">{t("application_settings.data_backup")}</h3>
      <div className="backup-entry">
        {desktop && <section aria-labelledby="save-backup-heading"><div><h4 id="save-backup-heading">{t('application_settings.save_backup')}</h4>
          <p>{t('application_settings.backup_contents')}</p></div>
          <button className="secondary" type="button" disabled={busy || loading} aria-haspopup="dialog" onClick={event => {
            event.currentTarget.focus({ preventScroll: true });
            chooseFileAction({ kind: 'save' });
          }}><Icon name="SaveOutline" />{t('application_settings.open_save_backup')}</button>
        </section>}
        <section aria-labelledby="import-backup-heading"><div><h4 id="import-backup-heading" tabIndex={-1}>{t('application_settings.import_backup')}</h4>
          <p>{t('backup.import_help')}</p></div>
          <LibraryImport label={t('application_settings.select_backup_file')} dialogTitle={t('application_settings.import_backup')}
            accept=".orebackup,.sqlite,.db,application/octet-stream"
            disabled={busy || loading || Boolean(uncertain)} onChange={event => {
              const file = event.target.files?.[0]; event.target.value = '';
              if (file) chooseFileAction({ kind: 'import', file });
            }} />
        </section>
      </div>
      {review && <BackupInspection key={review.stageId} review={review} file={review.file} offset={offset} loading={loading}
        disabled={busy || loading || Boolean(uncertain)}
        refresh={manager.refresh} openLibraries={openLibraries}
        cancel={() => manager.cancelReview(onDiscard)} commit={manager.commitReview} />}
    </section>
    {desktop && <section className="settings-section settings-danger" aria-labelledby="wipe-data-heading">
      <h3 id="wipe-data-heading">{t("application_settings.wipe_application_data")}</h3>
      <p>{t("application_settings.delete_all_chats_memory_libraries_api_keys")}</p>
      <p>{t("application_settings.save_backup_above_before_continuing")}</p>
      <button className="danger" disabled={busy || Boolean(uncertain)} onClick={manager.requestWipe}>
        {t("application_settings.wipe_application_data")}
      </button>
    </section>}
  </section>;
}
