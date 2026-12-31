import { message, type LocalizedMessage } from '../shared/localization.js';
import type { IncomingMessage } from 'node:http';
import { existsSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { certificateCommandSchema, lanCommandSchema, lanInterfaceSchema, lanSettingsSchema, type LanInterface, type LanSettings, type LanStatus } from '../shared/lan.js';
import { allowedLanHost, allowedLanPeer, lanInterfaces, lanSubnet, sameInterface } from './lan-policy.js';
import { localLanHostname, normalizeLocalHostname } from './lan-hostname.js';
import { createLanCertificates } from './lan-certificates.js';
import { lanBookmarkLabel } from './lan-bookmark.js';
import { listenLan, type LanRoute, type LanTransport, type ListenLan } from './lan-listener.js';
import { publishLanHostname, type PublishLanHostname } from './lan-publication.js';

const savedSchema = z.object({
  certificateRequired: z.literal(true).optional(), version: z.literal(2), revision: z.number().int().nonnegative(), settings: lanSettingsSchema, binding: lanInterfaceSchema.nullable(),
}).strict();
const legacySchema = savedSchema.extend({ version: z.literal(1), settings: lanSettingsSchema.omit({ automatic: true }) });
const rotationSchema = z.object({
  revision: z.number().int().positive(), fingerprint: z.string().regex(/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/),
}).strict();
type Saved = z.infer<typeof savedSchema>;
type Hostname = { state: 'available'; name: string } | { state: 'unavailable'; localized: LocalizedMessage };
type Publication = { close: () => Promise<void>; retryAt: number };
type Listener = {
  transport: LanTransport; authority: symbol; binding: LanInterface; port: number;
  hostname: Hostname; computerName: string | null; publication: Publication | null;
  discoveryDue: number; lastMonitor: number; renewalCheckDue: number; bookmark: string | null;
};
type Options = {
  passwordStatus: () => Pick<LanStatus, 'passwordSet' | 'passwordRevision'>;
  interfaces?: () => LanInterface[];
  hostname?: () => Promise<string>;
  publishHostname?: PublishLanHostname | null;
  listen?: ListenLan;
  unavailable?: LocalizedMessage;
};
const monitorInterval = 3000;
const renewalCheckInterval = 24 * 60 * 60 * 1000;
const discoveryInterval = 30_000;
const publicationRetryInterval = 30_000;
const resumeGap = 15_000;

function writeLanFile(file: string, value: Saved | z.infer<typeof rotationSchema>) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temporary, file);
  } catch (error) {
    if (existsSync(temporary)) unlinkSync(temporary);
    throw error;
  }
}

// Keep raw key/parser/filesystem errors out of HTTP responses and diagnostics.
async function certificateOperation<T>(operation: () => Promise<T> | T): Promise<T> {
  try { return await operation(); }
  catch { throw new AppError(503, 'lan_certificate_failed', message('lan_settings.certificate_failed')); }
}

async function withdraw(handle: ReturnType<PublishLanHostname>) {
  // A disconnected interface can prevent goodbye delivery. Request authority has already been revoked.
  try { await handle.close(); } catch { /* Publication never owns the IPv4 listener. */ }
}

// Machine-local intent stays outside portable chat backups. Automatic recovery
// changes live bindings, never saved revisions or in-progress editing drafts.
export class LanAccess {
  private saved: Saved = { version: 2, revision: 0, settings: { enabled: false, automatic: true, interfaceId: null, port: 3000 }, binding: null };
  private upgradePending = false;
  private listener: Listener | null = null;
  private message: string | LocalizedMessage | null = null;
  private invalidFile = false;
  private closed = false;
  private started = false;
  private monitor: ReturnType<typeof setInterval> | undefined;
  private accepted = new WeakSet<IncomingMessage>();
  private closing = new Set<Promise<void>>();
  private work: Promise<void> = Promise.resolve();
  private refreshing: Promise<void> | null = null;
  private preferredInterface: string | null = null;
  private interfaces: () => LanInterface[];
  private hostname: () => Promise<string>;
  private publishHostname: PublishLanHostname | null;
  private listen: ListenLan;

  private certificates: ReturnType<typeof createLanCertificates>;

  constructor(private file: string, private route: LanRoute, private options: Options) {
    this.certificates = createLanCertificates(`${file}.tls`);
    this.interfaces = options.interfaces ?? lanInterfaces;
    this.hostname = options.hostname ?? localLanHostname;
    const { publishHostname = publishLanHostname } = options;
    this.publishHostname = publishHostname;
    this.listen = options.listen ?? listenLan;
    try {
      if (existsSync(file)) {
        const saved = z.union([savedSchema, legacySchema]).parse(JSON.parse(readFileSync(file, 'utf8')));
        if (saved.version === 1) {
          this.saved = { ...saved, version: 2, settings: { enabled: saved.settings.enabled, automatic: true, interfaceId: null, port: 3000 } };
          this.upgradePending = true;
        } else this.saved = saved;
        if (!this.saved.certificateRequired && existsSync(this.rotationFile)) {
          const rotation = rotationSchema.parse(JSON.parse(readFileSync(this.rotationFile, 'utf8')));
          if (rotation.revision === this.saved.revision + 1 && rotation.fingerprint === this.certificates.fingerprint()) {
            this.saved.revision = rotation.revision;
          }
        }
        this.preferredInterface = this.saved.binding?.name ?? null;
      }
    } catch {
      this.invalidFile = true;
      this.message = message('lan_settings.saved_settings_unreadable');
    }
  }

  // Failed work rejects its caller while releasing the queue for recovery/Stop.
  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    const operation = this.work.then(action);
    this.work = operation.then(() => {}, () => {});
    return operation;
  }

  start(): Promise<void> {
    return this.exclusive(async () => {
      if (this.started || this.closed) return;
      this.started = true;
      // A fresh database can be beside a previous installation's LAN file.
      // Setting a password later must never silently open a listener.
      if (this.saved.settings.enabled && !this.options.passwordStatus().passwordSet) {
        this.saved.settings.enabled = false;
        this.saved.revision++;
        this.upgradePending = true;
      }
      if (this.upgradePending) {
        try { this.write(this.saved); this.upgradePending = false; }
        catch (error) { this.invalidFile = true; this.message = this.failure(error); }
      }
      if (this.saved.certificateRequired) {
        try { this.certificates.remove(); }
        catch { this.message = message('lan_settings.certificate_failed'); }
      }
      await this.reconcile();
      this.watch();
    });
  }

  publicRoot() {
    return this.exclusive(() => certificateOperation(async () => {
      if (this.saved.certificateRequired || !this.certificates.fingerprint()) throw new Error();
      return this.certificates.publicRoot();
    }));
  }

  private get rotationFile() { return this.file + '.rotation'; }

  private async replaceCertificate(next: Saved) {
    // Publishing the authority is the commit point. Its public fingerprint
    // ties the prepared revision to that exact record across a stop or file lock.
    let prepared = false;
    try {
      await this.certificates.replace(fingerprint => {
        // Checkpoint any earlier rotation before reusing its recovery file.
        if (existsSync(this.rotationFile)) this.write(this.saved);
        writeLanFile(this.rotationFile, { revision: next.revision, fingerprint });
        prepared = true;
      });
      this.saved = next;
    } finally {
      if (prepared) {
        try { this.write(this.saved); }
        catch { /* Startup resolves the prepared revision against the installed root. */ }
      }
    }
  }

  manageCertificate(value: unknown) {
    const { action, revision } = certificateCommandSchema.parse(value);
    return this.exclusive(async () => {
      if (!this.started || this.closed || this.options.unavailable || this.invalidFile || revision !== this.saved.revision)
        throw new AppError(409, 'lan_conflict', message('errors.lan_settings_changed_reload_lan_settings_before_saving'));
      const exists = !this.saved.certificateRequired && this.certificates.exists();
      if (action === 'create' ? exists : !exists) throw new AppError(409, 'lan_conflict', message('errors.lan_settings_changed_reload_lan_settings_before_saving'));
      const next: Saved = { ...this.saved, certificateRequired: action === 'delete' ? true : undefined,
        revision: revision + 1, settings: { ...this.saved.settings, enabled: action === 'replace' && this.saved.settings.enabled } };
      const commit = () => { this.write(next); this.saved = next; };
      await certificateOperation(async () => {
        if (action === 'replace') {
          await this.replaceCertificate(next);
        } else if (action === 'create') {
          // A crash after disabling LAN can leave the retired key on disk.
          if (this.saved.certificateRequired) this.certificates.remove();
          await this.certificates.publicRoot();
          try { commit(); }
          catch (error) { this.certificates.remove(); throw error; }
        } else {
          commit();
        }
        const listener = this.listener;
        this.listener = null;
        this.message = null;
        if (listener) await this.retire(listener);
        if (action === 'delete') this.certificates.remove();
      });
      await this.reconcile();
      this.watch();
      return this.status(true);
    });
  }

  isLanRequest(request: IncomingMessage) { return this.accepted.has(request); }

  status(canConfigure: boolean): LanStatus {
    this.checkNetwork();
    let runtime: LanStatus['runtime'];
    if (this.options.unavailable) {
      runtime = { state: 'unavailable', message: this.options.unavailable.fallback, localized: this.options.unavailable };
    } else if (this.message) {
      runtime = typeof this.message === 'string'
        ? { state: 'unavailable', message: this.message }
        : { state: 'unavailable', message: this.message.fallback, localized: this.message };
    } else if (this.listener) {
      const { binding, port, hostname } = this.listener;
      const ipv4Url = `https://${binding.address}:${port}`;
      const address = hostname.state === 'available'
        ? { state: 'available' as const, url: `https://${hostname.name}:${port}` }
        : hostname;
      runtime = { state: 'listening', interfaceName: binding.name, ipv4Url, subnet: lanSubnet(binding), hostname: address, url: address.state === 'available' ? address.url : ipv4Url };
    } else {
      runtime = { state: 'off' };
    }
    let fingerprint = null;
    if (canConfigure && !this.saved.certificateRequired) {
      try { fingerprint = this.certificates.fingerprint(); } catch { /* The owner can delete a damaged authority. */ }
    }
    const firewallHelp = canConfigure && (process.platform === 'win32' || process.platform === 'linux') ? process.platform : null;
    return { ...this.options.passwordStatus(), firewallHelp, hasCertificate: !this.saved.certificateRequired && this.certificates.exists(), fingerprint, certificateRequired: !!this.saved.certificateRequired, revision: this.saved.revision, settings: { ...this.saved.settings }, interfaces: this.interfaces(), runtime, canConfigure: canConfigure && !this.options.unavailable };
  }

  save(value: unknown): Promise<LanStatus> {
    const { revision, ...input } = lanCommandSchema.parse(value);
    const settings: LanSettings = input.automatic ? { ...input, interfaceId: null, port: 3000 } : input;
    return this.exclusive(async () => {
      if (this.closed || !this.started || this.options.unavailable) throw new AppError(409, 'lan_unavailable', this.options.unavailable ?? 'LAN settings are unavailable while ORE is starting or stopping.');
      if (revision !== this.saved.revision) throw new AppError(409, 'lan_conflict', message("errors.lan_settings_changed_reload_lan_settings_before_saving"));
      if (settings.enabled && !this.options.passwordStatus().passwordSet) throw new AppError(409, 'password_required', message('errors.create_the_owner_account_locally_before_enabling_lan'));
      if (settings.enabled && this.saved.certificateRequired) throw new AppError(409, 'lan_certificate_required', message('lan_settings.create_first'));
      this.checkNetwork();
      let prepared: Listener | null = null;
      try {
        const binding = settings.interfaceId ? this.interfaces().find(item => item.id === settings.interfaceId) ?? null : null;
        if (settings.enabled && settings.automatic && !this.certificates.exists()) await certificateOperation(() => this.certificates.publicRoot());
        if (settings.enabled && !settings.automatic) {
          if (!binding) throw new AppError(409, 'lan_network_missing', message("errors.select_an_available_local_network_before_enabling_lan"));
          const active = this.listener;
          if (!active || !sameInterface(binding, active.binding) || active.port !== settings.port) prepared = await this.open(binding, settings.port);
          if (!this.current(binding)) throw new AppError(409, 'lan_network_changed', message("errors.the_local_network_changed_while_saving_reload_lan"));
        }
        if (this.closed) throw new AppError(409, 'lan_stopping', message("errors.ore_is_stopping_lan_settings_were_not_saved"));
        const next: Saved = { ...this.saved, revision: revision + 1, settings, binding };
        this.write(next);
        const previous = this.listener;
        this.saved = next;
        this.invalidFile = false;
        this.upgradePending = false;
        this.message = null;
        if (!settings.enabled) this.listener = null;
        else if (settings.automatic) this.listener = previous?.port === 3000 && this.current(previous.binding) ? previous : null;
        else this.listener = prepared ?? previous;
        prepared = null;
        if (previous && previous !== this.listener) await this.retire(previous);
        if (this.listener && this.listener !== previous) {
          if (this.closing.size) await Promise.all(this.closing);
          this.checkNetwork();
          if (this.listener) await this.beginPublication(this.listener);
        }
        // Automatic intent commits even while offline/busy, so recovery needs no
        // later browser action. Manual saves retain prepare-before-commit safety.
        if (settings.enabled && settings.automatic) await this.reconcile();
        this.watch();
        return this.status(true);
      } catch (error) {
        if (prepared) await this.retire(prepared);
        if (error instanceof AppError) throw error;
        throw new AppError(503, 'lan_save_failed', this.failure(error));
      }
    });
  }

  /** The monitor and explicit refresh use the same serialized recovery path. */
  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    const operation = this.exclusive(async () => { await this.reconcile(); this.watch(); });
    this.refreshing = operation;
    void operation.then(() => { this.refreshing = null; }, () => { this.refreshing = null; });
    return operation;
  }

  private async reconcile() {
    if (this.closed || !this.started || this.invalidFile || this.options.unavailable || this.saved.certificateRequired || !this.saved.settings.enabled) return;
    const settings = this.saved.settings;
    try {
      this.checkNetwork();
      if (this.listener) {
        await this.refreshHostname(this.listener);
        return;
      }
      // Withdraw a retired binding before advertising its replacement.
      if (this.closing.size) await Promise.all(this.closing);
      if (this.closed) return;
      const interfaces = [...this.interfaces()].sort((left, right) => left.id.localeCompare(right.id));
      const binding = settings.automatic
        ? interfaces.find(item => item.name === this.preferredInterface) ?? interfaces[0]
        : this.saved.binding;
      if (!binding || (!settings.automatic && binding.id !== settings.interfaceId) || !this.current(binding)) {
        throw new AppError(409, 'lan_network_unavailable', settings.automatic ? message("errors.no_local_network_is_available") : message("errors.the_saved_lan_address_or_subnet_is_unavailable"));
      }
      const prepared = await this.open(binding, settings.automatic ? 3000 : settings.port);
      if (this.closed || !this.current(binding)) {
        await this.retire(prepared);
        if (!this.closed) throw new AppError(409, 'lan_network_changed', message("errors.the_local_network_changed"));
        return;
      }
      this.listener = prepared;
      this.preferredInterface = binding.name;
      this.message = null;
      await this.beginPublication(prepared);
    } catch (error) {
      if (error instanceof AppError && error.code === 'lan_certificate_failed' && error.localized) {
        this.message = error.localized;
        return;
      }
      this.message = this.failure(error) + (settings.automatic ? ' ORE will retry automatically.' : '');
    }
  }

  private current(binding: LanInterface) { return this.interfaces().some(item => sameInterface(item, binding)); }
  private checkNetwork() {
    if (this.listener && !this.current(this.listener.binding)) {
      const previous = this.listener;
      this.preferredInterface = previous.binding.name;
      this.listener = null;
      this.message = this.saved.settings.automatic ? 'The local network changed. ORE will reconnect automatically.'
        : message('lan_settings.manual_network_changed');
      void this.retire(previous);
    }
  }
  private watch() {
    if (this.monitor) clearInterval(this.monitor);
    this.monitor = undefined;
    if (!this.closed && !this.invalidFile && !this.options.unavailable && this.saved.settings.enabled && (this.saved.settings.automatic || this.listener)) {
      this.monitor = setInterval(() => { void this.refresh(); }, monitorInterval);
      this.monitor.unref();
    }
  }
  private async discoverHostname(): Promise<Hostname> {
    try {
      const name = normalizeLocalHostname(await this.hostname());
      if (!name) throw new AppError(503, 'lan_hostname_invalid', message('errors.the_computer_needs_a_valid_local_hostname_before'));
      return { state: 'available', name };
    } catch (error) {
      // Only discovery/validation failures are metadata failures. Programming
      // errors must still fail the operation instead of claiming successful LAN.
      if (!(error instanceof AppError) || !error.localized
        || (error.code !== 'lan_hostname_unavailable' && error.code !== 'lan_hostname_invalid')) throw error;
      return { state: 'unavailable', localized: error.localized };
    }
  }
  private async beginPublication(listener: Listener) {
    if (!this.publishHostname || this.closed || this.listener !== listener) return;
    let handle: ReturnType<PublishLanHostname> | undefined;
    let closing = Promise.resolve();
    let acceptsUpdates = true;
    let expectedName: string | undefined;
    const attempt: Publication = {
      retryAt: Date.now() + publicationRetryInterval,
      close() {
        acceptsUpdates = false;
        if (handle) {
          const previous = handle;
          handle = undefined;
          closing = withdraw(previous);
        }
        return closing;
      },
    };
    listener.publication = attempt;
    listener.hostname = { state: 'unavailable', localized: message('lan_settings.hostname_publishing') };
    const update = (value: string | null) => {
      if (!acceptsUpdates || this.closed || this.listener !== listener || listener.publication !== attempt) return;
      if (expectedName && value?.toLowerCase().replace(/\.$/, '') === expectedName) {
        listener.hostname = { state: 'available', name: expectedName };
        attempt.retryAt = Infinity;
      } else {
        listener.hostname = { state: 'unavailable', localized: message('lan_settings.hostname_publish_failed') };
        attempt.retryAt = Date.now() + publicationRetryInterval;
        void attempt.close();
      }
    };
    try {
      const label = lanBookmarkLabel(`${this.file}.bookmark`);
      expectedName = `${label}.local`;
      await this.updateIdentity(listener, expectedName, listener.computerName);
      if (!acceptsUpdates || this.listener !== listener || this.closed) return;
      handle = this.publishHostname(listener.binding, listener.port, label, update);
      if (!acceptsUpdates) void attempt.close(); // A publisher may report failure before returning its handle.
    } catch (error) {
      if (error instanceof AppError && error.code === 'lan_certificate_failed' && this.listener === listener) {
        this.listener = null;
        this.message = error.localized ?? error.message;
        await this.retire(listener);
        return;
      }
      update(null);
    }
  }
  private stopPublication(listener: Listener) {
    const previous = listener.publication;
    listener.publication = null;
    return previous?.close() ?? Promise.resolve();
  }
  private async updateIdentity(listener: Listener, bookmark: string | null, computerName: string | null) {
    const identity = await certificateOperation(() => this.certificates.forHostname(bookmark, listener.binding.address, computerName));
    this.checkNetwork();
    if (this.listener !== listener || this.closed) return;
    await certificateOperation(() => listener.transport.setIdentity(identity));
    listener.bookmark = bookmark;
    listener.computerName = computerName;
    listener.renewalCheckDue = Date.now() + renewalCheckInterval;
  }
  private async refreshHostname(listener: Listener) {
    const now = Date.now();
    const clockRewound = now < listener.lastMonitor;
    const resumed = now - listener.lastMonitor > resumeGap || clockRewound;
    listener.lastMonitor = now;
    if (resumed || now >= listener.discoveryDue) {
      listener.discoveryDue = now + discoveryInterval;
      try {
        const discovered = await this.discoverHostname();
        this.checkNetwork();
        if (this.closed || this.listener !== listener) return;
        const name = discovered.state === 'available' ? discovered.name : null;
        if (name !== listener.computerName || now >= listener.renewalCheckDue || clockRewound) {
          await this.updateIdentity(listener, listener.bookmark, name);
        }
        if (!this.publishHostname) listener.hostname = discovered;
      } catch (error) {
        if (this.closed || this.listener !== listener) return;
        this.listener = null;
        await this.retire(listener);
        throw error;
      }
    }
    const publication = listener.publication;
    if (publication && (resumed || now >= publication.retryAt)) {
      listener.hostname = { state: 'unavailable', localized: message('lan_settings.hostname_publishing') };
      await this.stopPublication(listener);
      this.checkNetwork();
      await this.beginPublication(listener);
    }
  }
  private async open(binding: LanInterface, port: number): Promise<Listener> {
    const hostname = await this.discoverHostname();
    const computerName = hostname.state === 'available' ? hostname.name : null;
    const identity = await certificateOperation(() => this.certificates.forHostname(null, binding.address, computerName));
    if (this.closed) throw new AppError(409, 'lan_stopping', message("errors.ore_is_stopping"));
    if (!this.current(binding)) throw new AppError(409, 'lan_network_changed', message('errors.the_local_network_changed'));
    const authority = Symbol('LAN listener');
    const transport = await this.listen(binding, port, (request, response) => {
      this.checkNetwork();
      const active = this.listener;
      if (this.closed || active?.authority !== authority || !allowedLanPeer(request.socket.remoteAddress, binding)
        || request.socket.localAddress !== binding.address || !allowedLanHost(request.headers.host, binding, port,
          active.computerName, active.hostname.state === 'available' ? active.hostname.name : null)) {
        response.writeHead(403, { 'Content-Type': 'application/json', Connection: 'close' });
        response.end(JSON.stringify({ code: 'lan_access_denied', message: 'LAN access is unavailable for this address or network. Open ORE locally on the server computer.' }));
        return;
      }
      this.accepted.add(request);
      this.route(request, response);
    }, () => {
      if (this.listener?.authority !== authority) return;
      const previous = this.listener;
      this.listener = null;
      this.message = this.saved.settings.automatic ? 'The LAN listener failed. ORE will retry automatically.' : message('lan_settings.manual_listener_failed');
      void this.retire(previous);
    }, identity);
    const now = Date.now();
    const preferred: Hostname = this.publishHostname ? { state: 'unavailable', localized: message('lan_settings.hostname_publishing') } : hostname;
    return { transport, authority, binding, port, hostname: preferred, computerName, bookmark: null, renewalCheckDue: now + renewalCheckInterval,
      publication: null, discoveryDue: now + discoveryInterval, lastMonitor: now };
  }
  private write(saved: Saved) {
    writeLanFile(this.file, saved);
    try { rmSync(this.rotationFile, { force: true }); }
    catch { /* A checkpointed revision takes precedence over an older rotation file. */ }
  }
  private failure(error: unknown) {
    if (error instanceof AppError) return error.message;
    if (error instanceof Error && 'code' in error) {
      if (error.code === 'EADDRINUSE') return 'The LAN port is occupied.';
      if (error.code === 'EADDRNOTAVAIL') return 'The selected LAN address is unavailable.';
      if (error.code === 'EACCES' || error.code === 'EPERM') return 'Permission was denied while opening the LAN listener or saving settings.';
    }
    return 'LAN settings could not be applied. Check network availability, file permissions and free disk space.';
  }
  private retire(listener: Listener) {
    const closing = Promise.all([listener.transport.close(), this.stopPublication(listener)]).then(() => {});
    this.closing.add(closing);
    void closing.then(() => this.closing.delete(closing));
    return closing;
  }
  async close() {
    this.closed = true;
    if (this.monitor) clearInterval(this.monitor);
    const previous = this.listener;
    this.listener = null;
    if (previous) await this.retire(previous);
    await this.work;
    await Promise.all(this.closing);
  }
}
