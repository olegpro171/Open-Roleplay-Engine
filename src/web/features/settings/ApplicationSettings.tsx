import { finishEditorFieldOnEnter } from '../../ui/editors/editor-field-keys';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { LocalizedError, useTextState, errorText, t, message as msg, useLocale } from '../../localization/localization';
import { LibraryImport } from '../../ui/files/LibraryImport';
import { LanguageSettings } from './LanguageSettings';
import type { MessageKey } from '../../../shared/localization';
import { newId } from '../../platform/uuid';
import { About } from './About';
import { BackupFileDialog, BackupRestoreDialog, type BackupFileAction } from '../backups/BackupFileDialog';
import { BackupInspection } from '../backups/BackupInspection';
import type { BackupFileInfo } from '../backups/BackupFileSummary';
import { BackupUploadError, uploadBackup } from '../backups/backup-upload';
import { Icon } from '../../ui/Icon';
import { startDownload } from '../../platform/downloads';
import { LanSettings } from './LanSettings';
import { OperatorSettings, type OperatorEditor } from './OperatorSettings';
import { ChatAppearanceSettings, InterfaceAppearanceSettings } from './ChatAppearanceSettings';
import { ChatBehaviorSettings } from './ChatBehaviorSettings';
import { NewChatDefaultsSettings } from './NewChatDefaultsSettings';
import type { ChatDefaultsStatus } from '../../../shared/chat-defaults';
import type { ChatBehaviorStatus } from '../../../shared/chat-behavior';
import { appearanceSchema, type Appearance, type AppearanceStatus } from '../../../shared/appearance';
import type { SettingsAutosave } from '../../workspace/sync/settings-autosave';
import { useSettingsState } from '../../workspace/sync/useSettingsAutosave';
import type { LanSettings as LanConfiguration, LanStatus } from '../../../shared/lan';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { backupReviewSchema, dataCommandSchema, type BackupReview, type DataOutcome } from '../../../shared/backups';
import { api, ApiError } from '../../platform/api';
import { z } from 'zod';
import { ConditionWarning, WarningDialog } from '../../ui/dialogs/WarningDialog';
import { useConfirmation } from '../../ui/dialogs/Confirmation';

const commandSchema = z.object({ path: z.string().regex(/^\/data\/(wipe|stages\/[0-9a-f-]+\/import)$/), body: dataCommandSchema });
type Command = z.infer<typeof commandSchema>;
const commandKey = 'ore-data-management-command';
const appearanceFields = appearanceSchema.keyof().options;
const settingsCategories = [
  { id: 'interface-heading', label: 'application_settings.interface' },
  { id: 'chats_presets-heading', label: 'application_settings.chats_presets' },
  { id: 'access-heading', label: 'application_settings.access' },
  { id: 'data-heading', label: 'application_settings.data' },
] as const satisfies readonly { id: string; label: MessageKey }[];
type SettingsCategory = (typeof settingsCategories)[number]['id'];

function settingsScrollInset(panel: HTMLElement) {
  return Number.parseFloat(getComputedStyle(panel).scrollPaddingTop) || 0;
}

function recoveredCommand(): Command | null {
  try { const saved = localStorage.getItem(commandKey); return saved ? commandSchema.parse(JSON.parse(saved)) : null; }
  catch { return null; }
}
export function ApplicationSettings({ desktop, serverConnection, serverUnavailable, openLibraries, appearance, chatBehavior, chatDefaults, lan, operator, signOut, signingOutDisabled, presetRevision, presetCatalog, runCommand, onDataCommandRecoveryChange }: {
  desktop: boolean;
  serverConnection: number;
  serverUnavailable: boolean;
  openLibraries: () => void;
  signOut: () => void;
  signingOutDisabled: boolean;
  presetRevision: number;
  presetCatalog?: string;
  runCommand: (action: () => Promise<unknown>) => Promise<boolean>;
  onDataCommandRecoveryChange: (recovering: boolean) => void;
  appearance: SettingsAutosave<Appearance, AppearanceStatus>;
  chatBehavior: SettingsAutosave<ChatBehaviorStatus['settings'], ChatBehaviorStatus>;
  chatDefaults: SettingsAutosave<ChatDefaultsStatus['settings'], ChatDefaultsStatus>;
  lan: SettingsAutosave<LanConfiguration, LanStatus>;
  operator: OperatorEditor;
}) {
  useLocale();
  const [review,setReview] = useState<(BackupReview & { file: BackupFileInfo }) | null>(null);
  const [offset,setOffset] = useState(0);
  const [busy,setBusy] = useState(false), [error,setError] = useTextState('');
  const [errorDetails,setErrorDetails] = useTextState('');
  const [uncertain,setUncertain] = useState<Command|null>(recoveredCommand);
  const [progressId, setProgressId] = useState<string>();
  const [uploaded, setUploaded] = useState<number | null>(null);
  const [loading,setLoading] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [fileAction, setFileAction] = useState<BackupFileAction | null>(null);
  const recoveringDataCommand = restoreOpen || uncertain !== null;
  useLayoutEffect(() => {
    // The epoch can change before this tab receives its command response.
    // Keep the command's dialog and receipt recovery ahead of the generic reload warning.
    onDataCommandRecoveryChange(recoveringDataCommand);
    return () => onDataCommandRecoveryChange(false);
  }, [onDataCommandRecoveryChange, recoveringDataCommand]);
  const mounted = useRef(true), pending = useRef(false), stage = useRef<string|null>(null);
  const confirm = useConfirmation();
  const scrollPanel = useRef<HTMLDivElement>(null);
  const settingsContent = useRef<HTMLDivElement>(null);
  const categoryNav = useRef<HTMLElement>(null);
  const jumpPosition = useRef<number | null>(null);
  const [editedAppearanceField, setEditedAppearanceField] = useState<keyof Appearance>();
  const { pendingChanges: pendingAppearance } = useSettingsState(appearance);
  const appearanceField = editedAppearanceField
    ?? appearanceFields.find(field => field in pendingAppearance)
    ?? 'theme';
  function updateAppearance<K extends keyof Appearance>(field: K, value: Appearance[K]) {
    setEditedAppearanceField(field);
    appearance.update({ [field]: value });
  }
  const [currentCategory, setCurrentCategory] = useState<SettingsCategory>(settingsCategories[0].id);

  const syncCurrentCategory = useCallback(() => {
    const panel = scrollPanel.current;
    if (!panel || panel.scrollTop === jumpPosition.current) return;
    jumpPosition.current = null;
    const visibleTop = panel.getBoundingClientRect().top + settingsScrollInset(panel) + 1;
    const atEnd = panel.scrollTop > 0 && panel.scrollTop + panel.clientHeight >= panel.scrollHeight - 1;
    let current: SettingsCategory = settingsCategories[0].id;
    for (const { id } of settingsCategories) {
      const heading = panel.querySelector<HTMLElement>(`#${id}`);
      if (heading && (atEnd || heading.getBoundingClientRect().top <= visibleTop)) current = id;
    }
    setCurrentCategory(current);
  }, []);

  useEffect(() => {
    const panel = scrollPanel.current;
    const content = settingsContent.current;
    if (!panel || !content) return;
    const observer = new ResizeObserver(syncCurrentCategory);
    observer.observe(panel);
    observer.observe(content);
    return () => observer.disconnect();
  }, [syncCurrentCategory]);

  useEffect(() => {
    const nav = categoryNav.current;
    const sidebar = nav?.parentElement;
    const button = nav?.querySelector('[aria-current="location"]');
    if (!nav || !sidebar || !button) return;
    const revealCurrent = () => {
      const active = button.getBoundingClientRect();
      if (nav.scrollWidth > nav.clientWidth) {
        const rail = nav.getBoundingClientRect();
        if (active.left < rail.left) nav.scrollLeft += active.left - rail.left;
        else if (active.right > rail.right) nav.scrollLeft += active.right - rail.right;
      }
      if (sidebar.scrollHeight > sidebar.clientHeight) {
        const bounds = sidebar.getBoundingClientRect();
        if (active.top < bounds.top) sidebar.scrollTop += active.top - bounds.top;
        else if (active.bottom > bounds.bottom) sidebar.scrollTop += active.bottom - bounds.bottom;
      }
    };
    revealCurrent();
    const observer = new ResizeObserver(revealCurrent);
    observer.observe(nav);
    observer.observe(sidebar);
    observer.observe(button);
    return () => observer.disconnect();
  }, [currentCategory]);

  function scrollToCategory(category: SettingsCategory, headingId: string = category) {
    const panel = scrollPanel.current;
    const heading = panel?.querySelector<HTMLElement>(`#${headingId}`);
    if (!panel || !heading) return;
    heading.focus({ preventScroll: true });
    const target = panel.scrollTop + heading.getBoundingClientRect().top - panel.getBoundingClientRect().top - settingsScrollInset(panel);
    panel.scrollTop = target;
    // A short final section may share the same clamped scroll position as its neighbor.
    jumpPosition.current = Math.abs(panel.scrollTop - target) > 1 ? panel.scrollTop : null;
    setCurrentCategory(category);
  }
  const reviewId = review?.stageId;
  useLayoutEffect(() => {
    if (reviewId) scrollToCategory('data-heading', 'backup-review-heading');
  }, [reviewId]);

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
    finally { pending.current = false; if (mounted.current) { setProgressId(undefined); setBusy(false); } }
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
      if (!mounted.current) { await api(`/data/stages/${value.stageId}`,'DELETE',{}); return; }
      stage.current = value.stageId; setOffset(0); setReview({ ...value, file: { name: file.name, size: file.size } }); setUncertain(null); setFileAction(null);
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
    localStorage.setItem(commandKey,JSON.stringify(command));
    let result: DataOutcome;
    try { result = await api<DataOutcome>(command.path,'POST',command.body); }
    catch (error) {
      if (error instanceof ApiError && error.status < 500) { localStorage.removeItem(commandKey); setUncertain(null); }
      throw error;
    }
    if (result.ok) {
      localStorage.removeItem(commandKey); if (stage.current && command.path === '/data/wipe') await api(`/data/stages/${stage.current}`,'DELETE',{}); stage.current = null; setUncertain(null); setReview(null);
      // Reload all authoritative state only after committed success. Browser drafts retain their old epoch for review.
      window.location.reload();
    }
  }
  function restore(command: Command) {
    if (pending.current) return;
    setRestoreOpen(true);
    void run(() => execute(command));
  }
  const recovery = uncertain && !busy && !restoreOpen && <ConditionWarning
    message={msg('application_settings.the_command_may_have_committed_retry_this')}
    recovery={{ label: t('application_settings.retry_data_command'), run: () => {
      if (uncertain.path === '/data/wipe') void run(() => execute(uncertain));
      else restore(uncertain);
    } }}>{error && <p>{error}</p>}</ConditionWarning>;
  return <main className="library-layout application-settings">
    <aside className="library-sidebar">
      <p className="eyebrow" id="application-settings-heading">{t("application_settings.application_settings")}</p>
      <nav className="library-tabs" ref={categoryNav} aria-label={t("application_settings.settings_categories")}>
        {settingsCategories.map(({ id, label }) => <button key={id} type="button"
          aria-current={id === currentCategory ? 'location' : undefined} onClick={() => scrollToCategory(id)}>{t(label)}</button>)}
      </nav>
    </aside>
    <div className="document-panel library-panel settings-panel" ref={scrollPanel} onScroll={syncCurrentCategory} aria-labelledby="application-settings-heading">
    <div className="settings-content" ref={settingsContent} onKeyDown={finishEditorFieldOnEnter}>
    {recovery}
    {error && !uncertain && !restoreOpen && !fileAction && <WarningDialog message={error} close={() => setError('')}>
      {errorDetails && <details className="backup-error-details"><DisclosureSummary>{t("application_settings.details")}</DisclosureSummary><pre>{errorDetails}</pre></details>}
    </WarningDialog>}
    <section className="settings-group" aria-labelledby="interface-heading">
      <h2 id="interface-heading" tabIndex={-1}>{t('application_settings.interface')}</h2>
      <LanguageSettings serverUnavailable={serverUnavailable} />
      <InterfaceAppearanceSettings autosave={appearance} feedbackField={appearanceField} update={updateAppearance} />
    </section>
    <section className="settings-group" aria-labelledby="chats_presets-heading">
      <h2 id="chats_presets-heading" tabIndex={-1}>{t('application_settings.chats_presets')}</h2>
      <ChatAppearanceSettings autosave={appearance} feedbackField={appearanceField} update={updateAppearance} />
      <ChatBehaviorSettings autosave={chatBehavior} />
      <NewChatDefaultsSettings autosave={chatDefaults} />
      <div className="settings-row preset-restore">
        <button type="button" className="secondary" disabled={!presetCatalog || busy || signingOutDisabled} aria-haspopup="dialog" aria-describedby="preset-restore-help"
          onClick={event => {
            confirm({
              title: msg('builtin_presets.restore_title'), message: msg('builtin_presets.restore_warning'),
              actionLabel: msg('libraries.restore_original'), returnFocus: event.currentTarget,
              onConfirm: () => {
                void runCommand(() => api('/library/builtin/restore', 'POST', { revision: presetRevision, catalog: presetCatalog }));
              },
            });
          }}>{t('builtin_presets.restore')}</button>
        <p id="preset-restore-help" className="small muted">{t('builtin_presets.restore_help')}</p>
      </div>
    </section>
    <section className="settings-group" aria-labelledby="access-heading">
      <h2 id="access-heading" tabIndex={-1}>{t('application_settings.access')}</h2>
      <LanSettings desktop={desktop} autosave={lan} serverUnavailable={serverUnavailable} />
      {desktop && <OperatorSettings autosave={operator} serverUnavailable={serverUnavailable} />}
      <section className="settings-section settings-session" aria-labelledby="session-heading">
        <h3 id="session-heading">{t('application_settings.session')}</h3>
        <button type="button" className="secondary" disabled={signingOutDisabled} onClick={signOut}>{t('app.sign_out')}</button>
      </section>
    </section>
    <section className="settings-group" aria-labelledby="data-heading">
      <h2 id="data-heading" tabIndex={-1}>{t('application_settings.data')}</h2>
      <section className="settings-section" aria-labelledby="data-backup-heading">
        <h3 id="data-backup-heading">{t("application_settings.data_backup")}</h3>
        <div className="backup-entry">
          {desktop && <section aria-labelledby="save-backup-heading"><div><h4 id="save-backup-heading">{t('application_settings.save_backup')}</h4>
            <p>{t('application_settings.backup_contents')}</p></div>
            <button className="secondary" type="button" disabled={busy || loading} aria-haspopup="dialog" onClick={event => {
              event.currentTarget.focus({ preventScroll: true });
              setError(''); setErrorDetails(''); setFileAction({ kind: 'save' });
            }}><Icon name="SaveOutline" />{t('application_settings.open_save_backup')}</button>
          </section>}
          <section aria-labelledby="import-backup-heading"><div><h4 id="import-backup-heading" tabIndex={-1}>{t('application_settings.import_backup')}</h4>
            <p>{t('backup.import_help')}</p></div>
            <LibraryImport label={t('application_settings.select_backup_file')} dialogTitle={t('application_settings.import_backup')}
              accept=".orebackup,.sqlite,.db,application/octet-stream"
              disabled={busy || loading || Boolean(uncertain)} onChange={event => {
                const file = event.target.files?.[0]; event.target.value = '';
                if (file) { setError(''); setErrorDetails(''); setFileAction({ kind: 'import', file }); }
              }} />
          </section>
        </div>
        {review && <BackupInspection key={review.stageId} review={review} file={review.file} offset={offset} loading={loading}
          disabled={busy || loading || Boolean(uncertain)}
          refresh={next => void refresh(next)} openLibraries={openLibraries}
          cancel={() => void run(async () => {
            await discardStage();
            if (mounted.current) scrollToCategory('data-heading', 'import-backup-heading');
          })}
          commit={() => confirm({
            title: msg(review.overlaps ? 'application_settings.overwrite_overlapping_records' : 'application_settings.import_backup_2'),
            message: msg('application_settings.additions_and_overwrites_overlapping_chats_lose_all', { additions: review.additions, overlaps: review.overlaps }),
            actionLabel: msg(review.overlaps ? 'application_settings.overwrite_and_import' : 'application_settings.import_backup'),
            onConfirm: () => restore({ path: `/data/stages/${review.stageId}/import`, body: { requestId: newId(), digest: review.digest, token: review.token, overwrite: review.overlaps > 0 } }),
          })} />}
      </section>
      {desktop && <section className="settings-section settings-danger" aria-labelledby="wipe-data-heading">
        <h3 id="wipe-data-heading">{t("application_settings.wipe_application_data")}</h3>
        <p>{t("application_settings.delete_all_chats_memory_libraries_api_keys")}</p>
        <p>{t("application_settings.save_backup_above_before_continuing")}</p>
        <button className="danger" disabled={busy || Boolean(uncertain)} onClick={() => void run(async () => {
          const preview = await api<{ token: string; digest: string }>('/data/wipe-preview');
          confirm({ title: t("application_settings.wipe_application_data_2"),message: t("application_settings.all_saved_story_content_libraries_api_keys"),actionLabel: t("application_settings.wipe_application_data"),onConfirm: () => void run(() => execute({ path: '/data/wipe',body: { ...preview,requestId: newId(),overwrite: true } })) });
        })}>{t("application_settings.wipe_application_data")}</button>
      </section>}
    </section>
    <About serverConnection={serverConnection} /></div></div>
  {restoreOpen && <BackupRestoreDialog busy={busy} error={error} close={() => { setRestoreOpen(false); setError(''); }} />}
  {fileAction && <BackupFileDialog action={fileAction} progressId={progressId} uploaded={uploaded} busy={busy} error={error} errorDetails={errorDetails}
    cancel={() => { if (!pending.current) { setFileAction(null); setError(''); setErrorDetails(''); } }}
    submit={(password, confirmation) => { if (fileAction.kind === 'save') void download(password, confirmation); else void select(fileAction.file, password); }} />}
  </main>;
}
