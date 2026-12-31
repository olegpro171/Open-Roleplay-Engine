import { NumberInput } from '../../ui/controls/NumberInput';
import { type ReactNode, useEffect, useState } from 'react';
import { lanSettingsSchema, lanStatusSchema, type LanSettings as Settings, type LanStatus } from '../../../shared/lan';
import { api } from '../../platform/api';
import { useConfirmation } from '../../ui/dialogs/Confirmation';
import { CopyText } from '../../ui/CopyText';
import { Dropdown } from '../../ui/controls/Dropdown';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { InlineNotice, ReadFailure } from '../../ui/InlineNotice';
import { errorText, formatMessage, t, useLocale } from '../../localization/localization';
import type { SettingsAutosave } from '../../workspace/sync/settings-autosave';
import { SettingsSaveStatus, useSettingsState } from '../../workspace/sync/useSettingsAutosave';
import { WarningDetails } from '../../ui/dialogs/WarningDialog';

type Listener = Extract<LanStatus['runtime'], { state: 'listening' }>;

function PhoneSetup({ open, setOpen }: { open: boolean; setOpen: (open: boolean) => void }) {
  return <details className="lan-setup" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>{t('lan_settings.phone_setup')}</DisclosureSummary>
    <div className="lan-detail-body">
      <h4>{t('lan_settings.trust_computer')}</h4>
      <p>{t('lan_settings.trust_help')}</p>
      <a className="lan-certificate-link" href="/api/application/lan/certificate" download>{t('lan_settings.download_root')}</a>
      <details><DisclosureSummary>{t('lan_settings.iphone_instructions')}</DisclosureSummary><p>{t('lan_settings.trust_ios')}</p></details>
      <details><DisclosureSummary>{t('lan_settings.android_instructions')}</DisclosureSummary><p>{t('lan_settings.trust_android')}</p></details>
    </div>
  </details>;
}

function PhoneAddress({ listener, desktop }: { listener: Listener; desktop: boolean }) {
  const bookmark = listener.hostname.state === 'available';
  return <div className="lan-connect">
    {desktop && <h4>{t('lan_settings.open_phone')}</h4>}
    <div className="lan-address-pair">
      {desktop && <img className="lan-qr" width={180} height={180} src={`/api/application/lan/qr?url=${encodeURIComponent(listener.url)}`} alt={t('lan_settings.qr_alt')} />}
      <div>
        {desktop && <p>{t('lan_settings.scan_help')}</p>}
        <label className="lan-address">{t(bookmark ? 'lan_settings.hostname_recommended' : 'lan_settings.ipv4_address')}
          <input readOnly spellCheck={false} value={listener.url} aria-describedby={!bookmark ? 'lan-primary-ip-help' : undefined} />
        </label>
        {listener.hostname.state === 'unavailable' && <>
          <small id="lan-primary-ip-help">{t('lan_settings.address_help')}</small>
          <WarningDetails message={listener.hostname.localized} quiet />
        </>}
        {desktop && <small>{t('lan_settings.check_certificate')}</small>}
      </div>
    </div>
  </div>;
}

function LinuxFirewallHelp({ listener }: { listener: Listener }) {
  // Only render literal interface names safe for both a shell and UFW (which supports wildcard interfaces).
  const safeName = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,14}$/.test(listener.interfaceName);
  const rule = `allow in on ${listener.interfaceName} proto tcp from ${listener.subnet} to any port ${new URL(listener.ipv4Url).port}`;
  const allow = `sudo ufw ${rule}`;
  const undo = `sudo ufw delete ${rule}`;
  return <details className="lan-firewall">
    <DisclosureSummary>{t('lan_settings.firewall_title')}</DisclosureSummary>
    <p>{t('lan_settings.firewall_intro')}</p>
    {safeName ? <div key={rule}>
      <p>{t('lan_settings.ufw_scope')}</p>
      <code>{allow}</code>
      <CopyText text={() => allow} label={t('lan_settings.copy_allow')} manualLabel={t('lan_settings.copy_manually')} />
      <p>{t('lan_settings.ufw_undo')}</p>
      <code>{undo}</code>
      <CopyText text={() => undo} label={t('lan_settings.copy_undo')} manualLabel={t('lan_settings.copy_manually')} />
    </div> : <p>{t('lan_settings.ufw_unavailable')}</p>}
  </details>;
}

function ConnectionHelp({ listener, desktop, firewallHelp }: {
  listener: Listener | null; desktop: boolean; firewallHelp: LanStatus['firewallHelp'];
}) {
  const address = listener && new URL(listener.ipv4Url);
  return <details>
    <DisclosureSummary>{t(desktop ? 'lan_settings.troubleshooting' : 'lan_settings.connection_details')}</DisclosureSummary>
    <div className="lan-detail-body">
      {desktop && <p>{t('lan_settings.same_network')}</p>}
      {listener?.hostname.state === 'available' && <label className="lan-address">{t(desktop ? 'lan_settings.ipv4_fallback' : 'lan_settings.ipv4_address')}
        <input readOnly spellCheck={false} value={listener.ipv4Url} aria-describedby="lan-address-help" />
        <small id="lan-address-help">{t('lan_settings.address_help')}</small>
      </label>}
      {desktop && <p id="lan-vpn-help">{t('lan_settings.vpn_help')}</p>}
      {listener && <label className="lan-address">{t('lan_settings.local_subnet')}
        <input className="settings-field" readOnly spellCheck={false} aria-describedby={desktop ? 'lan-vpn-help' : undefined} value={listener.subnet} />
      </label>}
      {desktop && address && firewallHelp === 'win32' && <details className="lan-firewall">
        <DisclosureSummary>{t('lan_settings.windows_firewall_title')}</DisclosureSummary>
        <p>{t('lan_settings.windows_network_profile')}</p>
        <p>{t('lan_settings.windows_inbound_rule', { address: address.hostname, port: address.port })}</p>
      </details>}
      {desktop && listener && firewallHelp === 'linux' && <LinuxFirewallHelp listener={listener} />}
    </div>
  </details>;
}

function NetworkSettings({ draft, interfaces, disabled, update, feedback, lastEdit }: {
  feedback: ReactNode; lastEdit: Partial<Settings>;
  draft: Settings; interfaces: LanStatus['interfaces']; disabled: boolean; update: (patch: Partial<Settings>) => void;
}) {
  const options = [{ value: '', label: t('lan_settings.select_a_local_network') }, ...interfaces.map(item => ({ value: item.id, label: `${item.name} (${item.address}/${item.prefix})` }))];
  if (draft.interfaceId && !options.some(option => option.value === draft.interfaceId)) {
    options.push({ value: draft.interfaceId, label: t('lan_settings.unavailable_interface', { name: draft.interfaceId }) });
  }
  return <details>
    <DisclosureSummary>{t('lan_settings.network_settings')}</DisclosureSummary>
    <div className="lan-detail-body settings-row">
      <label className="checkbox"><input type="checkbox" checked={draft.automatic} disabled={disabled} onChange={event => {
        const automatic = event.target.checked;
        update({ automatic, port: automatic ? 3000 : draft.port, interfaceId: automatic ? null : draft.interfaceId ?? interfaces[0]?.id ?? null });
      }} />{t('lan_settings.select_network_automatically')}</label>
      {'automatic' in lastEdit && feedback}
      {!draft.automatic && <div className="lan-network-fields">
        <div className="settings-update">
          <label>{t('lan_settings.local_network')}<Dropdown aria-label={t('lan_settings.local_network')} value={draft.interfaceId ?? ''} disabled={disabled} options={options} onChange={value => update({ interfaceId: value || null })} /></label>
          {!('automatic' in lastEdit) && 'interfaceId' in lastEdit && feedback}
        </div>
        <div className="settings-update">
          <NumberInput autosaveLabel={t('lan_settings.lan_port')} className="settings-number" min={1024} max={65535} required value={draft.port} disabled={disabled} onChange={port => { if (lanSettingsSchema.shape.port.safeParse(port).success) update({ port }); }} />
          {!('automatic' in lastEdit) && 'port' in lastEdit && feedback}
        </div>
        {interfaces.length === 0 && <p>{t('lan_settings.no_supported_private_ipv4_network_is_available')}</p>}
      </div>}
    </div>
  </details>;
}

export function LanSettings({ autosave, serverUnavailable, desktop }: { desktop: boolean; serverUnavailable: boolean; autosave: SettingsAutosave<Settings, LanStatus> }) {
  useLocale();
  const { status, draft, saving, pending, error, lastEdit } = useSettingsState(autosave);
  const feedback = pending && <SettingsSaveStatus saving={saving} error={error} retry={autosave.retry} />;
  useEffect(() => {
    if (serverUnavailable) return;
    void autosave.refresh();
    const timer = setInterval(() => void autosave.refresh(), 5000);
    return () => clearInterval(timer);
  }, [autosave, serverUnavailable]);
  const confirm = useConfirmation();
  const [busy, setBusy] = useState(false);
  const [certificateError, setCertificateError] = useState<unknown>(null);
  // Setup is expanded for a local enable/create action. Reopening Settings starts collapsed.
  const [setupOpen, setSetupOpen] = useState(false);
  const canManage = desktop && status?.canConfigure;
  const disabled = !canManage || busy || serverUnavailable;
  function manage(action: 'create' | 'delete' | 'replace') {
    if (!status || pending || disabled) return;
    const revision = status.revision;
    async function submit() {
      setBusy(true);
      setCertificateError(null);
      try {
        autosave.observe(lanStatusSchema.parse(await api('/application/lan/certificate', 'POST', { action, revision })));
        setSetupOpen(action !== 'delete');
      } catch (error) {
        setCertificateError(error);
        await autosave.refresh();
      } finally { setBusy(false); }
    }
    if (action === 'create') { void submit(); return; }
    const title = t(action === 'delete' ? 'lan_settings.delete_cert' : 'lan_settings.replace_cert');
    confirm({ title, actionLabel: title, message: t(action === 'delete' ? 'lan_settings.delete_help' : 'lan_settings.replace_help'), onConfirm: () => void submit() });
  }

  const stale = serverUnavailable || (!pending && error != null);
  const runtime = stale ? null : status?.runtime;
  const listener = runtime?.state === 'listening' ? runtime : null;
  const enabled = saving ? status?.settings.enabled : draft?.enabled;
  const required = status?.certificateRequired;
  function availability() {
    if (stale) return t('lan_settings.status_unknown');
    if (listener) return t(desktop ? 'lan_settings.available' : 'lan_settings.connected');
    if (runtime?.state === 'unavailable' || status?.settings.enabled) return t('lan_settings.unavailable');
    return t('lan_settings.off');
  }
  const createButton = <button disabled={disabled || pending} onClick={() => manage('create')}>{t('lan_settings.create_cert')}</button>;
  return <section className="settings-section lan-settings" aria-labelledby="lan-heading">
    <div className="lan-header">
      <div>
        <h3 id="lan-heading">{t('application_settings.phone_lan_access')}</h3>
        {status && <p className="small muted" role="status">{availability()}</p>}
      </div>
      {canManage && !enabled && <div className="lan-intro">
        <p>{t('lan_settings.use_ore_on_a_phone_connected_to')}</p>
        {!status.passwordSet && <p>{t('errors.create_the_owner_account_locally_before_enabling_lan')}</p>}
        {!status.hasCertificate && <p>{t(required ? 'lan_settings.create_first' : 'lan_settings.enable_help')}</p>}
      </div>}
      {canManage && (required && !enabled ? createButton : <button className={enabled ? 'secondary' : undefined} disabled={disabled || saving || (!enabled && !status.passwordSet)} onClick={() => {
        setSetupOpen(!enabled);
        autosave.update({ enabled: !enabled });
      }}>{t(enabled ? 'lan_settings.turn_off' : 'lan_settings.enable_https')}</button>)}
    </div>
    {!status && !error && <p role="status">{t('lan_settings.loading_lan_settings')}</p>}
    {'enabled' in lastEdit && feedback}
    {!pending && !serverUnavailable && error != null && <ReadFailure message={errorText(error)} retry={autosave.retry} />}
    {runtime?.state === 'unavailable' && <InlineNotice message={runtime.localized ?? runtime.message}>
      {canManage && draft && <button className="secondary" disabled={disabled || saving} onClick={() => autosave.update(draft, true)}>{t('settings.retry')}</button>}
    </InlineNotice>}
    {certificateError != null && <p role="alert">{formatMessage(errorText(certificateError))}</p>}
    {status && !desktop && <p>{t('lan_settings.change_lan_settings_from_ore_s_local')}</p>}
    {canManage && !status.hasCertificate && !required && <details>
      <DisclosureSummary>{t('lan_settings.prepare_offline')}</DisclosureSummary>
      <div className="lan-detail-body">
        <p>{t('lan_settings.prepare_help')}</p>
        {createButton}
      </div>
    </details>}
    {canManage && status.hasCertificate && <PhoneSetup open={setupOpen} setOpen={setSetupOpen} />}
    {listener && <PhoneAddress listener={listener} desktop={desktop} />}
    {status && <div className="lan-options">
      {canManage && draft && <NetworkSettings lastEdit={'enabled' in lastEdit ? {} : lastEdit} feedback={feedback} draft={draft} interfaces={status.interfaces} disabled={disabled} update={patch => autosave.update(patch)} />}
      {canManage && status.hasCertificate && <details>
        <DisclosureSummary>{t('lan_settings.manage_cert')}</DisclosureSummary>
        <div className="lan-detail-body">
          {status.fingerprint && <p className="lan-fingerprint">{t('lan_settings.fingerprint')} <code>{status.fingerprint}</code></p>}
          <div className="actions">
            <button className="secondary" disabled={disabled || pending} onClick={() => manage('replace')}>{t('lan_settings.replace_cert')}</button>
            <button className="danger" disabled={disabled || pending} onClick={() => manage('delete')}>{t('lan_settings.delete_cert')}</button>
          </div>
        </div>
      </details>}
      {(listener || (canManage && status.settings.enabled)) && <ConnectionHelp desktop={desktop} listener={listener} firewallHelp={status.firewallHelp} />}
    </div>}
  </section>;
}
