import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import { useBackupManagement } from './backups/useBackupManagement';
import { BackupNotices, BackupSettings, BackupDialogs } from './backups/BackupSettings';
import { settingsCategories, useSettingsNavigation } from './useSettingsNavigation';
import { finishEditorFieldOnEnter } from '../../ui/editors/editor-field-keys';
import { t, message as msg, useLocale } from '../../localization/localization';
import { LanguageSettings } from './LanguageSettings';
import { About } from './About';
import { OwnerPassword } from './OwnerPassword';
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
import { Icon } from '../../ui/Icon';
import { api } from '../../platform/api';
import { useConfirmation } from '../../ui/dialogs/Confirmation';

const appearanceFields = appearanceSchema.keyof().options;

export function ApplicationSettings({ desktop, serverConnection, serverUnavailable, openLibraries, appearance, chatBehavior, chatDefaults, lan, operator, signOut, signingOutDisabled, presetRevision, presetCatalog, runCommand, onDataCommandRecoveryChange }: {
  desktop: boolean;
  serverConnection: number;
  serverUnavailable: boolean;
  openLibraries: () => void;
  signOut: () => void;
  signingOutDisabled: boolean;
  presetRevision: number;
  presetCatalog?: string;
  runCommand: RunCommand;
  onDataCommandRecoveryChange: (recovering: boolean) => void;
  appearance: SettingsAutosave<Appearance, AppearanceStatus>;
  chatBehavior: SettingsAutosave<ChatBehaviorStatus['settings'], ChatBehaviorStatus>;
  chatDefaults: SettingsAutosave<ChatDefaultsStatus['settings'], ChatDefaultsStatus>;
  lan: SettingsAutosave<LanConfiguration, LanStatus>;
  operator: OperatorEditor;
}) {
  useLocale();
  const confirm = useConfirmation();
  const backups = useBackupManagement(onDataCommandRecoveryChange);
  const { categoryNav, scrollPanel, settingsContent, currentCategory, scrollToCategory, syncCurrentCategory } =
    useSettingsNavigation(backups.review?.stageId);
  const appearanceState = useSettingsState(appearance);
  const behavior = useSettingsState(chatBehavior);
  const defaults = useSettingsState(chatDefaults);
  const network = useSettingsState(lan);
  const permissions = useSettingsState(operator);
  const appearanceField = appearanceFields.find(field => field in appearanceState.lastEdit) ?? 'theme';
  const interfaceField = appearanceField === 'theme' || appearanceField === 'appIconTheme';
  const hasFailure = (state: { pending: boolean; error: unknown }) => state.pending && state.error != null;
  const failures = {
    'interface-heading': hasFailure(appearanceState) && interfaceField,
    'chats_presets-heading': hasFailure(behavior) || hasFailure(defaults) || (hasFailure(appearanceState) && !interfaceField),
    'access-heading': hasFailure(network) || (desktop && hasFailure(permissions)),
    'data-heading': false,
  };
  function updateAppearance<K extends keyof Appearance>(field: K, value: Appearance[K]) {
    appearance.update({ [field]: value });
  }

  return <main className="library-layout application-settings">
    <aside className="library-sidebar">
      <p className="eyebrow" id="application-settings-heading">{t("application_settings.application_settings")}</p>
      <span className="sr-only" id="settings-failure-label">{t('settings.save_failed')}</span>
      <nav className="library-tabs" ref={categoryNav} aria-label={t("application_settings.settings_categories")}>
        {settingsCategories.map(({ id, label }) => <button key={id} type="button"
          aria-current={id === currentCategory ? 'location' : undefined}
          aria-describedby={failures[id] ? 'settings-failure-label' : undefined}
          onClick={() => scrollToCategory(id)}>
          {t(label)}
          {failures[id] && <Icon name="ErrorOutline" />}
        </button>)}
      </nav>
    </aside>
    <div className="document-panel library-panel settings-panel" ref={scrollPanel} onScroll={syncCurrentCategory} aria-labelledby="application-settings-heading">
      <div className="settings-content" ref={settingsContent} onKeyDown={finishEditorFieldOnEnter}>
        <BackupNotices manager={backups} />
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
            <button type="button" className="secondary" disabled={!presetCatalog || backups.busy || signingOutDisabled} aria-haspopup="dialog" aria-describedby="preset-restore-help"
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
          {desktop && network.status && <OwnerPassword status={network.status} lan={lan} offline={serverUnavailable} />}
          <LanSettings desktop={desktop} autosave={lan} serverUnavailable={serverUnavailable} />
          {!desktop && <section className="settings-section settings-session" aria-labelledby="session-heading">
            <h3 id="session-heading">{t('application_settings.session')}</h3>
            <button type="button" className="secondary" disabled={signingOutDisabled} onClick={signOut}>{t('app.sign_out')}</button>
          </section>}
          {desktop && <OperatorSettings autosave={operator} serverUnavailable={serverUnavailable} />}
        </section>
        <BackupSettings manager={backups} desktop={desktop} openLibraries={openLibraries}
          onDiscard={() => scrollToCategory('data-heading', 'import-backup-heading')} />
        <About serverConnection={serverConnection} />
      </div>
    </div>
    <BackupDialogs manager={backups} />
  </main>;
}
