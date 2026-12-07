import { errorText, t, useLocale } from './localization';
import { useEffect } from 'react';
import { lanSettingsSchema, type LanSettings as Settings, type LanStatus } from '../shared/lan';
import { SettingsSaveStatus, useSettingsState } from './useSettingsAutosave';
import { Dropdown, NumberInput } from './Controls';
import type { SettingsAutosave } from './settings-autosave';
import { ConditionWarning, WarningDetails } from './WarningDialog';

export function LanSettings({ autosave, serverUnavailable }: { serverUnavailable: boolean; autosave: SettingsAutosave<Settings, LanStatus> }) {
  useLocale();
  const { status, draft, saving, pending, error } = useSettingsState(autosave);
  useEffect(() => {
    if (serverUnavailable) return;
    void autosave.refresh();
    const timer = setInterval(() => void autosave.refresh(), 5000);
    return () => clearInterval(timer);
  }, [autosave, serverUnavailable]);
  const disabled = !status?.canConfigure;
  const options = [{ value: '', label: t("lan_settings.select_a_local_network") }, ...(status?.interfaces.map(item => ({ value: item.id, label: `${item.name} · ${item.address}/${item.prefix}` })) ?? [])];
  if (draft?.interfaceId && !options.some(option => option.value === draft.interfaceId)) options.push({ value: draft.interfaceId, label: `${draft.interfaceId} (unavailable)` });
  return <section className="settings-section lan-settings" aria-labelledby="lan-heading">
    <h3 id="lan-heading">{t("application_settings.phone_lan_access")}</h3>
    <p>{t("lan_settings.use_ore_on_a_phone_connected_to")}</p>
    {!status && !error && <p role="status">{t("lan_settings.loading_lan_settings")}</p>}
    {pending && <SettingsSaveStatus saving={saving} error={error} retry={autosave.retry} />}
    {!pending && !serverUnavailable && error != null && <ConditionWarning message={errorText(error)}
      recovery={{ label: t('app.retry_loading'), run: autosave.retry }} />}
    {status && !status.canConfigure && <p>{t("lan_settings.change_lan_settings_from_ore_s_local")}</p>}
    {status?.runtime.state === 'unavailable' && error == null && !saving && <ConditionWarning message={status.runtime.localized ?? status.runtime.message}
      recovery={status.canConfigure && draft ? { label: t('settings.retry'), run: () => autosave.update(draft, true) } : undefined} />}
    {draft && <div className="settings-rows">
      <div className="settings-row">
        <label className="checkbox"><input type="checkbox" checked={draft.enabled} disabled={disabled} onChange={event => autosave.update({ enabled: event.target.checked })} />{t("lan_settings.enable_http_access_from_the_local_network")}</label>
      </div>
      <div className="settings-row">
        <label className="checkbox"><input type="checkbox" checked={draft.automatic} disabled={disabled} onChange={event => autosave.update({ automatic: event.target.checked, port: event.target.checked ? 3000 : draft.port, interfaceId: event.target.checked ? null : draft.interfaceId ?? status?.interfaces[0]?.id ?? null })} />{t("lan_settings.select_network_automatically")}</label>
        {!draft.automatic && <div className="form-grid lan-network-fields">
          <label>{t("lan_settings.local_network")}<Dropdown aria-label={t("lan_settings.local_network")} value={draft.interfaceId ?? ''} disabled={disabled} options={options} onChange={value => autosave.update({ interfaceId: value || null })} /></label>
          <NumberInput autosaveLabel={t('lan_settings.lan_port')} className="settings-number" min={1024} max={65535} required value={draft.port} disabled={disabled} onChange={port => { if (lanSettingsSchema.shape.port.safeParse(port).success) autosave.update({ port }); }} />
        </div>}
      </div>
    </div>}
    {status?.runtime.state === 'listening' && <div className="settings-row">
      {status.runtime.hostname.state === 'available'
        ? <label className="lan-address">{t('lan_settings.hostname_recommended')}<input aria-label={t('lan_settings.hostname_address')} aria-describedby="lan-address-help" type="text" readOnly spellCheck={false} value={status.runtime.hostname.url} /></label>
        : <WarningDetails message={status.runtime.hostname.localized} />}
      <label className="lan-address">{t('lan_settings.ipv4_fallback')}<input aria-label={t('lan_settings.ipv4_address')} aria-describedby="lan-address-help" type="text" readOnly spellCheck={false} value={status.runtime.ipv4Url} />
        <small id="lan-address-help">{t('lan_settings.address_help')}</small>
      </label>
      <p className="lan-troubleshooting field-help">{t('lan_settings.firewall_help', { port: new URL(status.runtime.ipv4Url).port, subnet: status.runtime.subnet })}</p>
    </div>}
    {draft?.enabled && <fieldset className="settings-row" aria-describedby="lan-vpn-help">
      <p id="lan-vpn-help" className="lan-troubleshooting">{t('lan_settings.vpn_help')}</p>
      {status?.runtime.state === 'listening' && <label className="lan-address">{t('lan_settings.local_subnet')}
        <input className="settings-field" aria-label={t('lan_settings.local_subnet')} aria-describedby="lan-vpn-help" type="text" readOnly spellCheck={false} value={status.runtime.subnet} />
      </label>}
    </fieldset>}
    {status && !draft?.automatic && status.interfaces.length === 0 && <p>{t("lan_settings.no_supported_private_ipv4_network_is_available")}</p>}
  </section>;
}
