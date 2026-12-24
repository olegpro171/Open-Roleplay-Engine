import { useEffect, useState } from 'react';
import { operatorPermissionKeys, operatorStatusSchema, standardOperatorPermissions, type OperatorStatus } from '../../../shared/operator';
import { api } from '../../platform/api';
import { CopyText } from '../../ui/CopyText';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { InlineNotice, ReadFailure } from '../../ui/InlineNotice';
import { errorText, locale, t, useLocale } from '../../localization/localization';
import { SettingsSaveStatus, useSettingsAutosave, useSettingsState } from '../../workspace/sync/useSettingsAutosave';

const path = '/application/operator';

// Autosave rebases individual fields. A stale checkbox must not restore another
// permission the owner has since revoked in a different window.
function editorStatus(value: unknown) {
  const { settings: { enabled, permissions }, ...status } = operatorStatusSchema.parse(value);
  return { ...status, settings: { enabled, ...permissions } };
}
type EditorStatus = ReturnType<typeof editorStatus>;
export function useOperatorAutosave() {
  return useSettingsAutosave<EditorStatus['settings'], EditorStatus>({
    status: null, path, parse: editorStatus,
    body: ({ revision, settings: { enabled, ...permissions } }) => ({ revision, settings: { enabled, permissions } }),
  });
}
export type OperatorEditor = ReturnType<typeof useOperatorAutosave>;

const presets = ['read', 'standard', 'full'] as const;
function presetPermissions(preset: typeof presets[number]) {
  const permissions = { ...standardOperatorPermissions };
  if (preset !== 'standard') for (const key of operatorPermissionKeys) permissions[key] = preset === 'full';
  return permissions;
}

function SetupField({ label, value, copy }: { label: string; value: string; copy: string }) {
  return <div className="operator-field">
    <label>{label}<input readOnly spellCheck={false} dir="ltr" value={value} /></label>
    <CopyText text={() => value} label={copy} manualLabel={t('operator.copy_manually')} />
  </div>;
}

function Setup({ setup }: { setup: NonNullable<OperatorStatus['setup']> }) {
  return <>
    <a href={setup.url}>{t('operator.connect')}</a>
    <p className="small">{t('operator.setup')}</p>
    <details>
      <DisclosureSummary>{t('operator.manual')}</DisclosureSummary>
      <p className="small">{t('operator.manual_help')}</p>
      <SetupField label={t('operator.command')} value={setup.command} copy={t('operator.copy_command')} />
      {setup.args.map((argument, index) => <SetupField key={index} label={t('operator.argument', { index: index + 1 })}
        value={argument} copy={t('operator.copy_argument', { index: index + 1 })} />)}
      <SetupField label={t('operator.marketplace')} value={setup.marketplace} copy={t('operator.copy_marketplace')} />
    </details>
  </>;
}

function Activity({ history, clear, disabled }: {
  history: OperatorStatus['history']; clear: () => void; disabled: boolean;
}) {
  const date = new Intl.DateTimeFormat(locale(), { dateStyle: 'short', timeStyle: 'medium' });
  return <details>
    <DisclosureSummary>{t('operator.history')}</DisclosureSummary>
    {history.length ? <>
      <button type="button" className="secondary" onClick={clear} disabled={disabled}>{t('operator.clear')}</button>
      <ol className="operator-activity small">
        {history.map(({ at, action, outcome }, index) => <li key={index}>
          <time className="muted">{date.format(at)}</time>
          <code>{action}</code>
          <span>{t(`operator.${outcome}`)}</span>
        </li>)}
      </ol>
    </> : <p className="small muted">{t('operator.empty')}</p>}
  </details>;
}

export function OperatorSettings({ autosave, serverUnavailable }: { autosave: OperatorEditor; serverUnavailable: boolean }) {
  useLocale();
  const { status, draft, saving, pending, error, lastEdit, pendingChanges } = useSettingsState(autosave);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<unknown>(null);
  const disabled = serverUnavailable || clearing;
  useEffect(() => {
    if (disabled) return;
    void autosave.refresh();
    const timer = setInterval(() => void autosave.refresh(), 5000);
    return () => clearInterval(timer);
  }, [autosave, disabled]);

  async function clear() {
    setClearing(true);
    setClearError(null);
    try { autosave.observe(editorStatus(await api(`${path}/clear`, 'POST', {}))); }
    catch (error) { setClearError(error); }
    finally { setClearing(false); }
  }

  const edited = operatorPermissionKeys.filter(key => key in lastEdit);
  const several = operatorPermissionKeys.filter(key => key in pendingChanges).length > 1;
  const feedback = pending && <SettingsSaveStatus saving={saving} error={error} retry={autosave.retry}
    group={several ? t('operator.permissions') : undefined} />;
  const selected = presets.find(preset => {
    const permissions = presetPermissions(preset);
    return operatorPermissionKeys.every(key => draft?.[key] === permissions[key]);
  }) ?? 'custom';
  return <section className="settings-section operator-settings" aria-labelledby="operator-heading">
    <h3 id="operator-heading">{t('operator.heading')}</h3>
    <InlineNotice role="status" messageId="operator-privacy" message={t('operator.privacy')} />
    {!status && !error && <p role="status">{t('operator.loading')}</p>}
    {!pending && !serverUnavailable && error != null && <ReadFailure message={errorText(error)} retry={autosave.retry} />}
    {status && draft && <div className="settings-row">
      <label className="checkbox"><input type="checkbox" checked={draft.enabled} disabled={disabled}
        aria-describedby="operator-privacy" onChange={event => autosave.update({ enabled: event.target.checked })} />
        {t('operator.enable')}</label>
      {'enabled' in lastEdit && feedback}
      {draft.enabled && status.setup && !serverUnavailable && <Setup setup={status.setup} />}
      <details>
        <DisclosureSummary>{t('operator.permissions')}<small className="muted">{t(`operator.${selected}`)}</small></DisclosureSummary>
        <fieldset className="settings-row" disabled={disabled} aria-label={t('operator.permissions')}>
          <p className="small">{t('operator.autonomy')}</p>
          <div className="settings-update">
            <div className="actions">
              {presets.map(preset => <button key={preset} type="button" className="secondary" aria-pressed={preset === selected}
                onClick={() => autosave.update(presetPermissions(preset))}>{t(`operator.${preset}`)}</button>)}
            </div>
            {edited.length > 1 && feedback}
          </div>
          {operatorPermissionKeys.map(key => <div className="settings-update" key={key}>
            <label className="checkbox">
              <input type="checkbox" checked={draft[key]} onChange={event => autosave.update({ [key]: event.target.checked })}
                aria-describedby={key === 'api' ? 'operator-api-help' : undefined} />
              {t(`operator.${key}`)}
            </label>
            {edited.length === 1 && edited[0] === key && feedback}
            {key === 'api' && <p id="operator-api-help" className="field-help small muted">{t('operator.api_help')}</p>}
          </div>)}
        </fieldset>
      </details>
      <Activity history={status.history} clear={() => void clear()} disabled={disabled || pending} />
      {clearError != null && <InlineNotice message={errorText(clearError)} />}
    </div>}
  </section>;
}
