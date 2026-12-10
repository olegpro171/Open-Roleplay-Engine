import { DisclosureSummary } from './DisclosureSummary';
import { ReadFailure } from './InlineNotice';
import { errorText, formatMessage, t, useLocale } from './localization';
import { api } from './api';
import { useConfirmation } from './Confirmation';
import { useEffect, useState } from 'react';
import { lanStatusSchema, lanSettingsSchema, type LanSettings as Settings, type LanStatus } from '../shared/lan';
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
  const confirm = useConfirmation();
  const [busy, setBusy] = useState(false);
  const [certificateError, setCertificateError] = useState<unknown>(null);
  const disabled = !status?.canConfigure || busy;
  function manage(action: 'create' | 'delete' | 'replace') {
    if (!status || pending || disabled) return;
    const revision = status.revision;
    async function submit() {
      setBusy(true);
      setCertificateError(null);
      try {
        autosave.observe(lanStatusSchema.parse(await api('/application/lan/certificate', 'POST', { action, revision })));
      } catch (error) {
        setCertificateError(error);
        await autosave.refresh();
      } finally { setBusy(false); }
    }
    if (action === 'create') { void submit(); return; }
    const title = t(action === 'delete' ? 'lan_settings.delete_cert' : 'lan_settings.replace_cert');
    confirm({ title, actionLabel: title, message: t(action === 'delete' ? 'lan_settings.delete_help' : 'lan_settings.replace_help'), onConfirm: () => void submit() });
  }
  const options = [{ value: '', label: t("lan_settings.select_a_local_network") }, ...(status?.interfaces.map(item => ({ value: item.id, label: `${item.name} (${item.address}/${item.prefix})` })) ?? [])];
  if (draft?.interfaceId && !options.some(option => option.value === draft.interfaceId)) options.push({ value: draft.interfaceId, label: `${draft.interfaceId} (unavailable)` });
  const address = status?.runtime.state === 'listening' ? new URL(status.runtime.ipv4Url) : null;
  return <section className="settings-section lan-settings" aria-labelledby="lan-heading">
    <h3 id="lan-heading">{t("application_settings.phone_lan_access")}</h3>
    <p>{t("lan_settings.use_ore_on_a_phone_connected_to")}</p>
    {!status && !error && <p role="status">{t("lan_settings.loading_lan_settings")}</p>}
    {pending && <SettingsSaveStatus saving={saving} error={error} retry={autosave.retry} />}
    {!pending && !serverUnavailable && error != null && <ReadFailure message={errorText(error)} retry={autosave.retry} />}
    {status && !status.canConfigure && <p>{t("lan_settings.change_lan_settings_from_ore_s_local")}</p>}
    {status?.runtime.state === 'unavailable' && error == null && !saving && <ConditionWarning message={status.runtime.localized ?? status.runtime.message}
      recovery={status.canConfigure && draft ? { label: t('settings.retry'), run: () => autosave.update(draft, true) } : undefined} />}
    {draft && <div className="settings-rows">
      <div className="settings-row">
        <label className="checkbox"><input type="checkbox" checked={draft.enabled} disabled={disabled || (status?.certificateRequired && !draft.enabled)} onChange={event => autosave.update({ enabled: event.target.checked })} />{t(status?.canConfigure && !status.hasCertificate && !status.certificateRequired ? 'lan_settings.create_enable' : 'lan_settings.enable_https')}</label>
      </div>
      <div className="settings-row">
        <label className="checkbox"><input type="checkbox" checked={draft.automatic} disabled={disabled} onChange={event => autosave.update({ automatic: event.target.checked, port: event.target.checked ? 3000 : draft.port, interfaceId: event.target.checked ? null : draft.interfaceId ?? status?.interfaces[0]?.id ?? null })} />{t("lan_settings.select_network_automatically")}</label>
        {!draft.automatic && <div className="form-grid lan-network-fields">
          <label>{t("lan_settings.local_network")}<Dropdown aria-label={t("lan_settings.local_network")} value={draft.interfaceId ?? ''} disabled={disabled} options={options} onChange={value => autosave.update({ interfaceId: value || null })} /></label>
          <NumberInput autosaveLabel={t('lan_settings.lan_port')} className="settings-number" min={1024} max={65535} required value={draft.port} disabled={disabled} onChange={port => { if (lanSettingsSchema.shape.port.safeParse(port).success) autosave.update({ port }); }} />
        </div>}
      </div>
    </div>}
    {certificateError != null && <p role="alert">{formatMessage(errorText(certificateError))}</p>}
    {status?.canConfigure && !status.hasCertificate && <div className="settings-row">
      {status.certificateRequired && <p>{t('lan_settings.create_first')}</p>}
      <button disabled={busy || pending} onClick={() => manage('create')}>{t('lan_settings.create_cert')}</button>
    </div>}
    {status?.hasCertificate && status.canConfigure && <div className="settings-row">
      <h4>{t('lan_settings.phone_setup')}</h4>
      <p>{t('lan_settings.trust_help')}</p>
      <a className="lan-certificate-link" href="/api/application/lan/certificate" download>{t('lan_settings.download_root')}</a>
      <details>
        <DisclosureSummary>{t('lan_settings.trust_steps')}</DisclosureSummary>
        <p>{t('lan_settings.trust_ios')}</p>
        <p>{t('lan_settings.trust_android')}</p>
      </details>
      {status.fingerprint && <p className="lan-fingerprint">{t('lan_settings.fingerprint')} <code>{status.fingerprint}</code></p>}
      <details>
        <DisclosureSummary>{t('lan_settings.manage_cert')}</DisclosureSummary>
        <div className="actions">
          <button className="secondary" disabled={busy || pending} onClick={() => manage('replace')}>{t('lan_settings.replace_cert')}</button>
          <button className="danger" disabled={busy || pending} onClick={() => manage('delete')}>{t('lan_settings.delete_cert')}</button>
        </div>
      </details>
    </div>}
    {status?.runtime.state === 'listening' && status.canConfigure && <div className="settings-row">
      <p>{t('lan_settings.scan_help')}</p>
      <img className="lan-qr" width={180} height={180} src={`/api/application/lan/qr?url=${encodeURIComponent(status.runtime.url)}`} alt={t('lan_settings.qr_alt')} />
    </div>}
    {status?.runtime.state === 'listening' && address && <div className="settings-row">
      {status.runtime.hostname.state === 'available'
        ? <label className="lan-address">{t('lan_settings.hostname_recommended')}<input aria-label={t('lan_settings.hostname_address')} aria-describedby="lan-address-help" type="text" readOnly spellCheck={false} value={status.runtime.hostname.url} /></label>
        : <WarningDetails message={status.runtime.hostname.localized} />}
      <label className="lan-address">{t('lan_settings.ipv4_fallback')}<input aria-label={t('lan_settings.ipv4_address')} aria-describedby="lan-address-help" type="text" readOnly spellCheck={false} value={status.runtime.ipv4Url} />
        <small id="lan-address-help">{t('lan_settings.address_help')}</small>
      </label>
      {status.canConfigure && <details className="lan-firewall">
        <DisclosureSummary>{t('lan_settings.firewall_title')}</DisclosureSummary>
        <p>{t('lan_settings.firewall_intro')}</p>
        <p>{t('lan_settings.ufw_preview')}</p>
        <code>sudo ufw --dry-run allow in on LAN_IFACE proto tcp from PHONE_IPV4 to {address.hostname} port {address.port}</code>
        <p>{t('lan_settings.ufw_apply')}</p>
      </details>}
    </div>}
    {draft?.enabled && <div className="settings-row">
      <p id="lan-vpn-help">{t('lan_settings.vpn_help')}</p>
      {status?.runtime.state === 'listening' && <label className="lan-address">{t('lan_settings.local_subnet')}
        <input className="settings-field" readOnly spellCheck={false} aria-describedby="lan-vpn-help" value={status.runtime.subnet} />
      </label>}
    </div>}
    {status && !draft?.automatic && status.interfaces.length === 0 && <p>{t("lan_settings.no_supported_private_ipv4_network_is_available")}</p>}
  </section>;
}
