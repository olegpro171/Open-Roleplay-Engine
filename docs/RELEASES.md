# ORE — Startup, packaging and recovery

This guide also ships as the README in portable installations. Use it to start or recover an installation, qualify a Windows release, or build an archive from an exact released commit.

## Normal Windows package startup

`ORE-launcher.bat` is the single-file Windows x64 installer/updater. Download it from the latest completed Release, put it in any chosen writable directory, including a nonempty Desktop folder, then run it or double-click in Explorer. Managed files stay under constant adjacent `ORE-internal/`. It embeds first-install code and the shared EN/RU catalog; no adjacent helper, Git, global Node/npm, PowerShell 7, WSL or compiler toolkit is required. It uses Windows-supplied 64-bit PowerShell 5.1/.NET and process-scoped RemoteSigned without changing global policy, unblocking files or elevating automatically. Windows UI language selects Russian variants or English fallback. Keep the foreground console open; Ctrl+C stops ORE.

On first install in Latest release mode, choose **Start ORE**. The launcher resolves the latest Windows release, downloads and verifies the package, then starts ORE. On repeat launches it starts the installed build or activates a completed update from the previous session before starting. After readiness it checks the latest release. Only a different release needs a descriptor request.

When the launcher starts preparing a compatible update, a notice appears in the running app. You can dismiss it and keep writing. Once preparation succeeds, a restart notice appears even if you dismissed the first notice. When you're ready, stop ORE and run `ORE-launcher.bat` again to apply the update. The console also announces the prepared update during the session and on normal shutdown. If you're up to date or have paused updates, the app stays quiet. Closing the console can interrupt preparation, and the next launch retries the check after readiness.

Each download is pinned to one published release. Descriptor format 2 binds the full commit, archive byte count and SHA-256, Windows x64, package protocol 2, and the minimum batch launcher version. The ZIP contains the compiled application, production dependencies and private official Node runtime. Windows release dependencies omit TypeScript declarations. Runtime modules, source maps and notices are retained. User machines do not download source, install npm dependencies or compile ORE. The ZIP checksum establishes transport integrity against the published metadata, not an independent publisher signature.

Validate every ZIP entry before extraction, rejecting Windows devices, alternate streams, reparse entries, short-name aliases, case/normalization collisions and conflicting file/directory paths. Owned-folder recognition precedes private ACL changes. The parent folder’s permissions are untouched. Stage the package separately before selection. Installation preserves `.env`, saved data and sidecars, database identity, pictures, language packs and retained versions. If preparation fails, the current session stays usable. If activation fails before changing `current`, the launcher can start the verified installed version and reports the failure. Cancellation and contention stop the launch. Once saved-data startup begins, failures require explicit recovery before selecting older code. The installer never inspects or restores SQLite data.

An exclusive OS file lease covers update and foreground server lifetime. Named kill-on-close Job Objects attach controllers before creating descendants and terminate only owned workers after owner loss. Ownership metadata records the job identity; a new owner waits for that job to become quiescent before changing installation state, including when a prior process has released its lease but its workers are still stopping. Package updates do not create persistent directory locks. The next launch can retry interrupted package work. Old source-based installations may contain directory locks with insufficient ownership information; the installer retires those only when a prior system boot proves their workers cannot survive. If that proof is unavailable, stop old launchers/builds and restart Windows before running the new installer again. Never remove active ownership or kill unrelated processes to make installation proceed.

The interactive launcher offers **Start ORE**, **Manage versions** and **Launcher settings**. ORE starts after three idle seconds on the initial screen. Any keypress cancels the countdown and takes its usual action. After version management or a startup failure, the launcher waits for your choice. In Latest release mode, startup and background updates follow the sequence above. Redirected launches keep the unattended startup path. Manage versions lists retained builds and loads a page of published releases in the background. Names come from the GitHub release title. Opening Manage versions refreshes installed titles, including older releases, and saves them for offline use. Until a title has been fetched, the launcher shows the short commit. The catalogue reads each Windows descriptor to check the launcher's minimum version. A manual pin can move backwards after the database and temporary startup checks succeed. It persists through the existing selection and update-pause marker. Switching to Latest release resumes normal update checks and prepared activation, subject to the installation's update settings.

After a failed interactive start, a box above the menu shows the reason and the diagnostic log path when available. If another launcher holds the installation, close it and retry the selected action. Other startup failures focus Manage versions for build or database recovery. Selecting an existing database explicitly updates its location for the next start. An explicit environment override still takes precedence. The home summary shows when `ORE_SKIP_UPDATE=1` pauses updates in Latest release mode. The running session keeps the address visible while its update status changes below it.

### One-time launcher replacement

The package that introduces database recognition and same-release repair requires launcher 9. Stop ORE and replace the external batch beside the existing `ORE-internal/`. The installed helper checks the selected build’s minimum on every live start, including pinned and offline starts.

The first versioned batch is version 1. Releases in descriptor format 2 require a versioned batch. Stop ORE, download `ORE-launcher.bat` from the latest release, replace it beside the existing `ORE-internal/` folder, and double-click it. Keep the existing folder and use the replacement for routine updates. An unversioned updater can report a generic update failure and start the installed version. Versioned launchers show replacement instructions when the release minimum increases. [Latest GitHub Release](https://github.com/olegpro171/Open-Roleplay-Engine/releases/latest)

For a selected protocol-2 installation whose helper predates launcher versioning, the replacement batch checks for updates in its bootstrap worker under the installation lease. It respects paused updates, verifies the installed version, and applies the usual forward-ancestry and package checks. The ancestry request uses page two so GitHub omits the changed-file list while returning the comparison status and base identities. When the release requires a newer batch or an update fails before selection changes, the installed helper starts the existing version. Cancellation, ownership errors and unexpected selection changes stop startup.

The historical Windows protocol-1 launcher from `v0.9.0-beta` built from source. Its separate one-time replacement moves that adjacent home to package delivery. First package activation requires an online compatible release and updates enabled. The bridge checks the recognized Windows source-built selection and forward release identity under the package lease. It does not run the old source updater. If earlier work was interrupted, reboot first as described above. Use the retained offline startup and recovery instructions below if the bridge cannot proceed.

### External Windows launcher contract

- **Home and ownership.** The batch resolves its own absolute path and uses only adjacent `ORE-internal/`. It checks the `ORE-installation:1` marker, bounded selection pointers, managed path types and reparse ancestry before helper invocation. Its ACL check uses the current Windows user's protected full-control rule with child inheritance. It repairs mismatched permissions and skips ACL writes when permissions already match.
- **Discovery and invocation.** Package protocol 2 checks `app/<id>/scripts/release/` from `current` and `recovery/<id>/` from `recovery/current`. Launcher 9 prefers a complete helper with database recognition. Pinning an older release keeps that recovery toolkit and the installed root commands available for subsequent starts. Both pointers contain an app ID and runtime ID on two lines, with a 512-byte bound. The directories retain `windows-package-protocol` with value `2`, a readable, parseable `windows-package-launcher.ps1` up to 1 MiB, and the startup, verification, database, selection and message files named by `Get-OrePackageHelper`. The startup worker invokes the helper in its PowerShell process with `-Installed -Installation <absolute-home> -Invoking <original-working-directory> -Language <en|ru>` and returns its exit status. It also passes `-LauncherVersion <version>` to version-aware helpers. The helper takes the package lease and attaches the worker job before running app or update workers.
- **First activation and recovery.** A fresh or unfinished install without a selection, or the recognized Windows protocol-1 bridge, can use the bounded package installer embedded in the batch. An owned worker takes the same lease, verifies the package and activates code before exiting. The batch rechecks discovery before invoking the helper. A missing or damaged selected helper can use a complete retained toolkit. Unsafe paths, unknown protocols and selected installs with neither a compatible helper nor a recognized bridge fail explicitly. Use `ORE-internal/recover-app.bat` to inspect or select retained code.
- **Published bytes.** Descriptor format 2 adds `minimumLauncherVersion` and retains package protocol 2 and the existing asset names. The versioned batch can still read format 1 to install an existing public release. Format-1 updaters reject format 2. The replacement recognizes the version-aware helper by its capability header. An older installed helper can still start the existing build while the bootstrap handles update compatibility. Managed entries without an external batch report version 0. The external batch never replaces itself.

### Windows launcher version management

Use [`scripts/release/windows-launcher-version.mjs`](../scripts/release/windows-launcher-version.mjs) as the source of both values. The application release keeps its own identity based on the full Git commit.

- `launcherVersion` identifies the distributed `ORE-launcher.bat`. Increment it when shipping a changed external batch. Routine application updates and compatible changes confined to the installed PowerShell helper keep the external batch and its version stable.
- `minimumLauncherVersion` declares the oldest external batch that can safely install, update and start the candidate. Start with the minimum from the last published Windows release descriptor. Check compatibility across fresh installation, helper discovery and handoff, and updates from installations that may have skipped releases. For example, a required change to the external bootstrap or helper invocation can raise the minimum. A compatible external batch improvement can ship with the existing minimum. When replacement is required, set the minimum to the first launcher version that provides the required behavior. The bundled batch must be at least that version.
- Make version decisions before staging qualification. After editing generator inputs, run `node scripts/release/generate-windows-launcher.mjs` from the repository root, review the generated batch and installed helper, and run `node scripts/release/generate-windows-launcher.mjs --check`. Packaging writes the minimum into `ORE-windows-x64.json`, and publication uses it in the release notes with instructions to replace the batch beside the existing `ORE-internal/` folder.
- Use the Windows package acceptance harness below for compatibility changes. Check the decision against the actual previously shipped batch versions affected by the change. For a higher minimum, verify that a version-aware batch below the new minimum keeps the installed build and skips the archive download, that a blocked prepared update remains available, and that a compatible batch can activate it in place and install from scratch. Record the reason for the bump and the verification in the release handoff.

### Automated Windows releases

Work on `develop` and run local checks appropriate to the change. Cut the release candidate on `staging` with a `--no-ff` merge of the intended `develop` commit. Use a short update title as the merge commit subject. That subject becomes the latest commit shown on `main` after promotion and supplies the title of both push-triggered Actions runs. [GitHub Actions run names](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#run-name)

For example, from a clean checkout with no unpublished commits on `staging`, use the following commands when the tip of `origin/develop` is the intended candidate. Replace the example title with the name of the update and record the full merge SHA for promotion.

```sh
git fetch origin
git switch staging
git merge --ff-only origin/staging
git merge --no-ff -m "Release: Default presets and Windows launcher polish" origin/develop
git rev-parse HEAD
git push origin staging
```

`windows-qualify.yml` runs on staging pushes or explicit dispatch on staging. Four Windows jobs check the exact triggering SHA in parallel. One checks the generated launcher, builds and runs Vitest. The other three each build and run a separate Playwright shard with one worker and its own test server. A failed shard retains its browser diagnostics and the other shards finish independently.

After all four jobs pass, a fresh Windows runner builds the same commit with `scripts/release/build-portable.ps1 -Mode Release -ReleaseBranch staging -Commit FULL_COMMIT -Destination DIRECTORY`. The explicit staging mode requires the clean exact checkout to belong to fetched `origin/staging`; the default builder mode retains its main ancestry guard. Candidate metadata uses the real staging SHA, without synthetic commits or rewritten main references.

Qualification invokes `ci-package-windows.mjs`, verifies the extracted inventory, native dependencies and temporary-database startup/UI probes, then exercises the actual server and SQLite through package-installer acceptance. The acceptance harness exercises shipped batches against a populated synthetic installation, in-place replacement, a later helper update and clean bootstrap with controlled transport. It checks the minimum batch on already-selected builds, competing launches, interruption, offline and corrupt fallback, pause, recovery and retained data. Packaging excludes saved data, credentials, user configuration and local language packs. Only after all checks pass are the four release files retained as an immutable `windows-x64-FULL_COMMIT` workflow artifact for 30 days. Staging never publishes a public release.

After qualification succeeds for the recorded merge SHA, fast-forward `main` to that exact commit. Use the full SHA as `FULL_QUALIFIED_STAGING_COMMIT` in the example below.

```sh
git fetch origin
git switch main
git merge --ff-only origin/main
git merge --ff-only FULL_QUALIFIED_STAGING_COMMIT
git push origin main
```

`windows-release.yml` then publishes without rebuilding, installing npm dependencies or rerunning the suites. It requires a successful staging workflow run for that exact SHA in the same repository; the newest run for that SHA must be successful. It selects the unexpired artifact by immutable ID/run ID, fails on download digest mismatch, rechecks qualification before publication, validates archive identity/checksums and requires the launcher bytes to match main's source. Fast-forward ancestry is verified for push events. A different squash/merge SHA, failed/pending qualification, missing/deleted/expired artifact or digest mismatch stops publication; it never silently builds or publishes unqualified files. Requalify an expired candidate by rerunning its staging workflow run, or explicitly dispatching qualification when that commit is still the staging tip. Requalification replaces only the temporary workflow artifact with a new immutable artifact ID, never published release assets. Manual dispatch on main retries publication only and enforces the same qualification requirements.

The publisher uses the workflow's scoped `GITHUB_TOKEN` with `contents: write`; qualification has read-only permissions. It creates a draft tagged `build-FULL_COMMIT`, attaches exactly `ORE-launcher.bat`, `ORE-windows-x64.zip`, `ORE-windows-x64.zip.sha256` and `ORE-windows-x64.json`, then publishes the complete release as Latest. Release notes contain installation instructions, full commit identity, the Windows x64 scope and a free source archive for that exact commit. Previously published tags/assets stay unchanged; retries verify and reuse an existing published release. Publication is serialized and ancestry-ordered so an older run cannot demote Latest. Failed qualification/publication leaves the existing release available. Users need no GitHub account or token to download public release assets.

The CI/developer builder still supports clean Git Release and explicit Development modes. It installs locked dependencies once, collects notices before removing development packages, then prunes offline with lifecycle scripts and metadata writes disabled. Production, shared and optional dependencies remain; source manifests/lockfiles stay unchanged. Only disposable work inside the installation cache may move its dependency tree into staging. Native/startup checks and atomic activation still apply. Full typechecking and automated suites run before distribution; the internal Windows emitter can use TypeScript `--noCheck` without weakening that release checkpoint.

The shared temporary-database startup probe allows 60 seconds for cold startup and requires owned readiness IPC plus successful session/interface responses. Reports record elapsed database-resolution, server-loading, service-initialization and listener-binding milestones; failures include the last milestone and HTTP probe result. Cleanup disconnects the owned controller before forced termination. These checks never open the installation’s saved database. Application startup retains SQLite identity, ownership, schema, snapshot and migration decisions.

The pinned [Node 24 platform contract](https://github.com/nodejs/node/blob/v24.19.0/BUILDING.md#platform-list) lists Windows x64 starting at Windows 10/Server 2016, subject to vendor support. [sharp’s prebuilt platform requirements](https://sharp.pixelplumbing.com/install/#prebuilt-binaries) include Windows x64. These upstream limits do not qualify every Windows version for ORE. CI verifies the packaged application on its selected Windows runner; pristine accounts, actual Explorer download/trust or organization-policy prompts, older Windows versions and ARM64/emulation need separate observation. A Windows run does not qualify macOS/Linux support.

## ChatGPT desktop setup

1. Open ORE at its local address on the same computer as ChatGPT Desktop. Open **Settings → Access → ChatGPT**.
2. Read the sharing notice, review **Agent permissions** and enable **Enable ChatGPT access**. The [local operator contract](../CONCEPTS.md#chatgpt-as-a-local-operator) covers provider charges and what happens when you disable access.
3. Choose **Connect to ChatGPT** and install **ORE** in the desktop app. Start a new local conversation and ask `@ORE list my chats`. Keep the ORE server running. You can close the browser.

<!-- ore:fact operator.reconnect -->

If ORE restarts while the conversation stays open, the next request reconnects once ORE is running with access enabled. Requests made while offline are never queued for later execution. If a call lost its reply, check the saved branch or operation before retrying. A generation may already have started. If the desktop client has already lost its stdio transport (`Transport closed`), it must launch the updated bridge once. Restarting ORE alone cannot revive a terminated bridge.

After a negotiated reconnect, the updated bridge signals `notifications/tools/list_changed` when both servers advertise tool updates. A client can refresh its action list and argument schemas with `tools/list`. If the client still displays an older list than `ore_help`, relaunch the bridge and refresh discovery. An already running copy of an older bridge keeps its original behavior.

<!-- ore:end -->

The link uses the desktop app’s [local plugin link format](https://learn.chatgpt.com/docs/app/commands). If the link does not open the plugin, expand **Manual setup**. In a desktop client with [local MCP support](https://learn.chatgpt.com/docs/extend/mcp?surface=app), add a STDIO server named `ore`, copy the command and argument into their separate fields, save and restart the client. Repeat setup if moving the installation changes those paths. Client policies and confirmation prompts still apply. No public URL or tunnel is needed.

## Phone access over HTTPS

<!-- ore:fact phone.access -->

Open ORE on the server computer at its loopback address (normally `http://127.0.0.1:3000`). Anyone who can use that address has full owner access, including the ability to replace the password. Keep the computer and local account private. Setting a password does not lock the desktop.

1. In **Settings → Access → Owner password**, choose **Set password** if needed. Enter the new password twice and save. To replace a forgotten password, choose **Change password** there. ORE cannot display the saved password. Replacing it signs out all remote devices immediately and keeps local sessions open.
2. Under **Phone access**, select **Turn on phone access**. To prepare the phone before enabling access, open **Prepare a phone while access is off** and choose **Create certificate**.
3. Under **Set up a new phone**, download the ORE root certificate and transfer it directly to the phone, for example over USB. On iPhone, install the certificate profile and enable full trust for the ORE root under **Settings → General → About → Certificate Trust Settings**. On Android, search Settings for **Install a certificate**, choose the **CA certificate** option and select the file. [Apple certificate trust instructions](https://support.apple.com/en-us/102390)
4. With both devices on the same LAN, scan the QR in desktop Settings and sign in. Bookmark the HTTPS hostname. It follows the laptop’s address on networks that support local multicast DNS. If discovery is blocked, use the current HTTPS IPv4 address. It appears in place of the bookmark address when publication is unavailable, or under **Can’t connect?** when the hostname is available. A certificate warning means the phone could not verify the installation. Check the address and trusted root before entering the owner password.

The desktop generates a dedicated CA for each installation. Ordinary server certificate renewals and IP changes use that same root. Upgrading from a plaintext-LAN release requires signing in again on the phone. Replace any old HTTP bookmark with the HTTPS address.

The network permission lets an MCP client check `passwordSet` through `phone_access`. Enabling access through `set_phone_access` has the same password prerequisite. Owner passwords are private desktop credentials. MCP cannot read, create or replace them.

<!-- ore:end -->

The directory `<database>.lan.json.tls` contains the private issuing identity. When moving a stopped installation, keep it with the LAN settings, the bookmark file and any `<database>.lan.json.rotation` recovery file, under the owner's filesystem permissions.

<!-- ore:fact phone.certificate -->

Portable content backups omit the private issuing identity. Only the downloaded public `.crt` belongs on a phone. Use **Certificate details** on the desktop to replace the authority. Remove the old root from each paired phone and install the replacement. Deleting the authority also turns off LAN access across restarts. Create a new certificate before enabling it again. The desktop loopback listener remains available for recovery.

<!-- ore:end -->

On Windows, **Can’t connect? → Windows firewall troubleshooting** shows the current address and TCP port to check in the inbound rule for ORE’s runtime. Scope the rule to the phone’s Wi-Fi address on the trusted Private network. [Windows network profiles](https://support.microsoft.com/en-gb/windows/experience/connectivity-networking/essential-network-settings-and-tasks-in-windows), [Windows Firewall rules](https://learn.microsoft.com/en-us/windows/security/operating-system-security/network-security/windows-firewall/configure)

On Linux, if the current IPv4 URL is unreachable, check the desktop’s LAN status, the phone’s Wi-Fi address and client isolation first. **Can’t connect? → Linux firewall troubleshooting** provides copyable UFW commands to allow the listener’s TCP port from its current subnet on its active interface and to delete that exact rule. Save the undo command before changing networks or ports. The rule survives address changes within the subnet and can also match another network using the same interface and subnet. Review existing rules because an older, broader allow rule still takes effect. Router port forwarding is unnecessary for this workflow.

## Configuration and data identity

The Windows package launcher creates a private empty `ORE-internal/.env` only when absent and read it before update decisions, independently of the terminal directory. It reads only the adjacent installation configuration. Other source/internal entries retain their existing adjacent-file semantics. Files support blank lines, whole-line comments and literal `KEY=value` assignments with optional matching quotes. No execution, expansion, multiline values or inline comments. Explicit environment variables take precedence; Windows source-file values precede installation-file values. Invalid assignments stop with file/line diagnostics. Standalone configuration cannot redefine shell controls or internal `ore_*`, `ORE_HOME`, `ORE_LAUNCH_*` and `ORE_DATABASE_*` coordination settings; such lines fail explicitly. External Node/npm injection and cross-compilation settings are sanitized. Direct npm commands do not read this file.

| Setting | Meaning |
| --- | --- |
| `ORE_SKIP_UPDATE=1` | Run an already-installed build without preparing or activating an update |
| `ORE_OPEN_BROWSER=0` | Show the ready URL and suppress both the default browser and any selected web app shortcut |
| `ROLEPLAY_PORT` | Local port, default 3000, integer 1–65535 |
| `ROLEPLAY_DATABASE` | Explicit database override; use absolute paths for repeatability |
| `ROLEPLAY_HOST` | Desktop loopback host by default. Enable managed phone access in Settings. |
| `ROLEPLAY_TLS_CERT`, `ROLEPLAY_TLS_KEY` | Certificate and private key for the legacy startup listener. Loopback access remains passwordless. Remote clients must sign in with an existing password. If the selected address excludes loopback, start locally to set or replace it. Managed phone access provisions its own certificates. |
| `ORE_NO_PAUSE=1` | Suppress Windows pause-on-failure for automation |

Launcher settings saves the browser preference in `ORE-internal/launcher-settings.json` under the installation lease. The external batch opens the selected local `.lnk` through Windows Explorer after its own session signals readiness. The shortcut supplies its web app address and browser profile. Updates and version switches preserve this preference.

An empty explicit database path fails. Other empty Windows environment values follow .NET unset behavior. To skip Windows package updates for one run, set `$env:ORE_SKIP_UPDATE='1'` before running `./ORE-launcher.bat` from PowerShell. Put it in installation `.env` to persist it. Working-tree and separate portable builds start from local code.

Standalone installations default to `ORE-internal/data/roleplay.sqlite`. Source/development entries retain `<repository>/data/roleplay.sqlite`; separate portable installations default to their own data directory. Private `database-location.json` tracks relative default and established external identities. Explicit overrides win and relative overrides resolve against the invoking directory. Moving a whole source folder preserves its relative data identity. Once a database location is established, a missing file fails at metadata and SQLite-open boundaries; it must never become an empty replacement. A genuinely new identity may create a database. Nonwritable installations fail without an alternate path.

Ambiguous legacy `database-path.txt` does not guess moved versus external data. Stop ORE, then select an existing file explicitly using the installed recovery command:

```sh
./recover.command --database repository
./recover.command --database external "/absolute/path/existing.sqlite"
```

Run these from the installation directory. On Windows use `recover-app.bat` with the same arguments. Selection changes location metadata, never creates/restores/overwrites the database. Moving only a database does not move its machine-preference sidecars. When an older copied checkout already records an external path to the original, use `--database repository` to choose the copy explicitly. Earlier direct installed starts could put a relative override inside `ore-development/app/<build>/`. If a chat appears to be missing, stop ORE and check that build directory. Preserve the database and its WAL companions together, make a consistent copy outside the app directory, and select the copy using `--database external`. POSIX cleanup keeps old application directories containing files outside their build manifest.

Selection verifies the existing file’s ORE schema read-only before saving the location. Choosing the installation’s default database in the Windows picker keeps that location relative. On macOS and Linux, selecting the checkout’s own database through a directory alias also preserves its repository-relative identity. Windows matches established paths across case changes and across default and external selections. New database-owner records on all three platforms identify the process by its start time as well as its PID. Older records and inaccessible process details retain the conservative live-PID check. On macOS and Linux a short kernel lock protects database-location metadata during selection and startup.

The current server binds its configured local port before creating or migrating a database. When an older pinned macOS or Linux server needs to migrate existing data, the current startup tools first test whether its port is available. The historical server must bind the port itself, so another process can still take it in the interval between that check and the old server starting.

## Installation layout

| Location | Content |
| --- | --- |
| `.ore-installation`, `.env` | Standalone ownership protocol and persistent literal configuration |
| `current`, `working`, `previous` | Selected, actually-ready and retained prior app/runtime pairs |
| `app/<build-id>/` | Versioned dist, migrations, production packages, license/notices, instructions and manifest |
| `runtime/<runtime-id>/` | Private official Node/npm and upstream LICENSE |
| `recovery/<build-id>/`, `recovery/current` | Independently retained recovery toolkit |
| `data/` | Default saved SQLite data/credentials/pictures |
| `languages/` | Preserved runtime JSON language packs |
| `cache/`, `logs/` | Managed updater/build work and private logs |
| `updates-paused` | Explicit recovery pauses automatic main updates |

On Windows, `cache/prepared-update/` holds the original and candidate app/runtime pairs, the minimum launcher version and verified root launch tools. A launch activates the candidate only if updates are enabled, the receipt matches the selected installation and the invoking batch meets the saved minimum. An older batch retains the prepared update for a compatible batch. Receipts made before launcher versioning are discarded and can be downloaded again after startup.

The launcher publishes a new installation directory together with its ownership marker. Under the installation lease it reclaims interrupted download stages bearing its own receipt. Older unmarked directories remain available for inspection. Archive transfers show progress and time out after two minutes without incoming data. A retry downloads the archive from the beginning and verifies its size and checksum.

For damaged program files, open **Manage versions → Browse releases**, choose the exact installed release and select **Repair installed files**. The launcher verifies the downloaded package and restores damaged or missing application, recovery and runtime files. If the selected release owns the active recovery toolkit, repair also restores its Windows commands, including `recover-app.bat`. Each replacement is atomic. Retry the same action if a file was in use or the repair was interrupted.

After the selected Windows package reports readiness, the installed helper removes obsolete app versions, recovery toolkits and unreferenced runtimes under the installation lease. It keeps the selected build, the previous working build, the recovery selection and any prepared update needed on a later launch. Cleanup runs before preparing a new update, including when updates are paused, and can retry on the next successful start. The lease also protects interrupted package work. Development builds use the retention rules below. For other portable installs, stop ORE and builds before removing old versions or caches. Preserve backups before deleting an installation. For legacy directory locks, verify no owner process remains before removing a stale lock directory.

The Bash builder makes a bounded retry of temporary-file cleanup and reports removal errors without blocking a successfully activated app. It releases its build lock independently of temporary-file cleanup. Failure to release the lock still stops startup; a genuine build failure retains its original exit status.

## Working-tree development

Use `ORE-source-launcher.command` on macOS or `./ORE-source-launcher.sh` on macOS/glibc Linux inside a Git clone. Both launch the same private-runtime snapshot in `ore-development/`. Existing checkout database-location records, language packs and configuration stay in that home. Source launchers load repository `.env` followed by `ore-development/.env`; explicit process settings take precedence. The default database is the repository's `data/roleplay.sqlite`.

The interactive source launcher uses the Windows-style startup menu and three-second countdown. **Manage versions** lists retained source snapshots and sends explicit selection, update resumption and database relocation through the installed recovery toolkit. Snapshot labels show the base commit and build identifier so two builds of local edits can be distinguished. **Launcher settings** stores the browser choice in `ore-development/source-browser`. A web app shortcut is an existing macOS `.app` opened by Launch Services or a Linux `.desktop` entry opened by `gio launch`. Enter its absolute path. The shortcut opens after readiness and supplies its own address or browser profile. `ORE_OPEN_BROWSER=0` takes precedence. Redirected launches skip the menu, as does explicit `--installed`.

To change channels, choose **Stable (main)** or **Early access (develop)** in **Manage versions**. The launcher fetches the chosen branch from the current branch’s official remote. It creates a tracking branch on first use or fast-forwards the existing target branch. Both channels must contain the current source launcher entry points for a round trip. Local edits, an in-progress Git operation, a target branch with independent commits or a different upstream, and `ORE_SKIP_UPDATE=1` prevent switching. Selecting the channel already checked out can release a recovery pin offline, including with local edits. The launcher returns to the home menu after selection unless its scripts changed. **Start ORE** performs the usual build and database compatibility checks.

For automatic updates the source launcher fetches only a clean `main` or `develop` tracking its matching official branch over HTTPS or SSH. The remote may be renamed or use a different push URL. Updates fast-forward before compilation. Forks, other branches, detached HEAD, local commits and divergent history run locally. A network failure permits local startup. Local edits (including staged and non-ignored untracked files) pause updates and rebuild each time. Reusing a clean build verifies the committed source identity, application assets, launcher helpers and installed runtime dependencies against the manifest. A damaged clean build is rebuilt from source. Build failure preserves the installed selection. A source installation keeps the two most recent builds that reached live readiness, their runtimes and recovery tools. A candidate can temporarily occupy a third slot. A healthy launch removes superseded builds, including accumulated builds from earlier versions, even when reusing the selected build. Cleanup recognizes Finder metadata. An unexpected file preserves its build directory, and the macOS/Linux Manage versions list identifies the file. If live startup fails, use Manage versions or `ore-development/recover.command --previous` to select a compatible working build explicitly. Use `./ORE-source-launcher.sh --installed` or `ORE_SKIP_UPDATE=1 ./ORE-source-launcher.sh` to start it explicitly with the normal configuration and database checks. A recovery pin also starts the selected build until updates resume.

After an automatic update or channel switch, changes to a source launcher entry point, its environment reader, or its source launcher helpers require a fresh invocation. The launcher releases its locks before displaying the restart notice. Interactive launches wait for Enter so the notice stays visible. Redirected launches print the notice and exit with status 75 so the caller can retry. Updates confined to the app or builder proceed in the same run. A checkout update checks the required launcher files and public executable modes before moving the branch.

For development use `start-dev.bat` or `./start-dev.sh` with system npm and Node 22.14+ within major 22 or Node 24. These entries install locked dependencies when the package files or runtime change and build into the checkout's `dist/` every time. They prefer cached packages and install replacements separately. If a required download fails, the existing `node_modules` stays intact and startup stops. Retry when connected or return to the matching package files and runtime to use the previous install offline.

Development and source startup share the established database settings and language packs. Stop the ORE server before rebuilding. ChatGPT Desktop can stay open. Its [connector processes](#chatgpt-desktop-setup) can reconnect after a source rebuild. Watch mode is described in the development guide.

The POSIX launcher and installed start/recovery entries require system Perl 5 and its core modules for process and lock ownership. The Bash launcher targets x64 and arm64 on macOS 13.5 or newer and on Linux with glibc 2.28 or newer and kernel 4.18 or newer. The builder uses Bash, Git, curl, tar, awk, sed, ps and a SHA-256 utility (`shasum` or `sha256sum`). It also uses `getconf` to identify glibc on Linux. On a headless machine, run `ORE_OPEN_BROWSER=0 ./ORE-source-launcher.sh` and use the printed address.

Windows source builds use an exclusive `cache/source-build.lease` file handle under their package lease. Closing the console releases the handle and the next source build waits for the recorded Windows job to stop before rebuilding. The lease file itself may remain. On macOS and Linux a supervisor holds kernel file locks in `cache` and stops its worker processes on terminal or caller loss. The checkout lock covers update checks through shutdown. Building, installed development startup and recovery coordinate on the build lock. The `.lease` files can remain after a clean stop. A new launcher recognizes its own abandoned `.lock` markers. An older installation can have an unmarked lock directory. Verify the owner and all workers have stopped before removing a legacy lock directory. When a build is interrupted, its supervisor cleans the temporary build directory it created before releasing the lock. Older staging directories can remain in the cache.

Windows startup verifies the installation directory's protected owner-only ACL and child inheritance policy. Already matching permissions are preserved; differing permissions are repaired. This avoids recursively reapplying the same ACL to every retained build and dependency on each launch.

The explicit Windows portable builder supports `-ReuseDevelopmentDependencies`, a local-only build path that retains locked dependencies under `cache/development-dependencies/`. Its key includes both package files, the private runtime identity/checksum and the cache policy. The build and installed snapshot share read-only dependencies through directory junctions. New package/runtime inputs require a fresh locked install, published to the cache only after native verification. Vite loads its config through the private Node runtime and every build checks the staged dependency files against the cache inventory before activation. Failed native/integrity verification preserves the current snapshot and retires the cache index so the next build installs a fresh dependency generation. After a successful replacement, cleanup removes unused dependency generations once the old snapshots have been removed.

These local development snapshots retain build tools and cannot be packaged for distribution. Default `build-portable.ps1 -Mode Development` and Release builds retain fresh locked installs, production pruning and the normal portable layout. To make a distributable development build, omit `-ReuseDevelopmentDependencies`. Rebuild after moving a development installation so its junctions reference the new location.

## Exact release and archive procedure

1. Start from the commit already promoted to `main` through the [Windows qualification and promotion procedure](#automated-windows-releases). For a separate local release build, check out that exact commit in a clean tree free of untracked source inputs. Use a separate checkout if needed to preserve local work.
2. Obtain `git rev-parse HEAD`, then build an explicit installation:

   ```sh
   ./scripts/release/build-portable.sh --release FULL_40_CHARACTER_COMMIT "/absolute/path/ORE-release"
   ```

   Windows:

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\release\build-portable.ps1 -Mode Release -Commit FULL_40_CHARACTER_COMMIT -Destination C:\ORE-release
   ```

   Explicit developer snapshots use `--development DIRECTORY` or `-Mode Development -Destination DIRECTORY`. Their commit identifies the base checkout and does not claim clean sources. Git-less direct source runs report unavailable identity.
3. Check About, actual native startup and the affected workflow/recovery checks on the advertised target. The builder's temporary-database probe does not qualify a clean tester machine or downloaded trust prompts.
4. Run the selected application's packager using the private runtime. Read app/runtime IDs from the two lines of `current`:

   ```sh
   /absolute/path/ORE-release/runtime/RUNTIME_ID/bin/node \
     /absolute/path/ORE-release/app/APP_ID/scripts/release/package-portable.mjs \
     /absolute/path/ORE-release /absolute/path/artifacts
   ```

   Windows runtime executable is `runtime/RUNTIME_ID/node.exe`.
5. Independently inspect/extract the `.tar.gz` or Windows `.zip`. Verify the adjacent `.sha256`, internal `checksums.json`, manifest, startup/recovery instructions, project LICENSE, third-party notices and empty mutable directories. Test the extracted payload with synthetic data. Never distribute an installation directory wholesale.

Builds export allowlisted Git source inputs in release mode. Packaging verifies the installed manifest and exports only selected app/runtime, active recovery toolkit, launchers/instructions/license and empty data/cache/log/languages. It excludes databases, credentials, `.env`, remembered database/repository paths and user packs. Archive identity uses the first 12 commit characters plus kind/platform/CPU; full hashes remain in metadata. Checksums identify output bytes, not a signature or byte-identical-build guarantee. No signing/notarization is performed.

Original ORE code is licensed under AGPL-3.0-only. See the project `LICENSE` for the full terms. Copyright © 2026 Oleg (olegpro171) and ORE contributors. For separately distributed binaries, offer the exact corresponding source, including the build and installation scripts, at no charge alongside the download. For a clean published commit, use its GitHub source archive. For a development build with local edits, supply the actual source used to build it. Preserve third-party notices, native source URLs and build recipes, and the adapted MPL icon source.

## Database upgrades and explicit recovery

Before an existing older schema upgrade, Store owns the database and creates a private consistent `VACUUM INTO` snapshot beside it named `DATABASE.pre-schema-N-TIME-ID.sqlite`. Remove only transient process authority from that copy; rename only completed snapshots. Snapshot failure aborts before migration. Each migration is transactional, but earlier successful migrations can remain after a later failure. A retry reuses the original snapshot when ORE can verify continuity with the failed upgrade. An intervening database change requires a fresh snapshot. Healthy startup keeps the two most recent completed pre-upgrade snapshots for this database, including those created by older ORE versions. To keep another recovery point indefinitely, archive it under a separate name or directory. Snapshots contain credentials: keep them private. Do not copy only a running WAL main file.

Future schemas fail before ownership/WAL mutation. Never downgrade schema pragmas or delete tables. Actual startup failure after activation never automatically launches old code against potentially upgraded data.

Stop ORE. Run the installed `recover-app.bat --list` or `recover-app.bat --previous` on Windows, or `./recover.command --list` or `./recover.command --previous` from a Bash installation. Restart a Windows package installation with the external `ORE-launcher.bat`. For a separate Windows build, run `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\start-windows.ps1` from its installation directory. For a Bash build, run `./start.command`. `--select APP_ID` chooses an explicitly listed retained app. Recovery checks live-owner/schema compatibility read-only, startup-probes the target on a temporary database, and preserves current launcher/database guards when selecting older payloads. It changes selection only after success and pauses updates. Resume explicitly with `--resume-updates`.

Before switching to an older build that requires local sign-in, set an owner password in the current build. If you already switched without a password, reopen the current build to set one.

If an older app cannot read the saved schema, preserve the upgraded database and its WAL/SHM companions together while stopped. Copy a consistent compatible snapshot to a **new filename** with no stale WAL companions, select that existing external copy via recovery, then select older code. Keep any `ROLEPLAY_DATABASE` override consistent across recovery/start, or unset it. Recovery never restores/overwrites data itself. Verify login, expected chats/memory/pictures/requests; changes after the snapshot are absent. Content-backup import and pre-upgrade snapshot restore are distinct operations.

## Legacy installations

Keep the original installation, its `.env`, database-location files, data, language packs and retained application/runtime/recovery folders together. Deleting a source wrapper does not migrate its installation. Stop any old launcher before recovery. Use a content backup or a consistent SQLite backup before relocating data. For offline recovery retain the database and any WAL/SHM companions together while stopped.

- **Published Mac standalone from `v0.9.0-beta`.** Its source-update path is retired. From the folder containing the historical file, run `ORE_SKIP_UPDATE=1 /bin/bash ./ORE-launcher.command` against its existing `ORE-internal/`. Use that home's `recover.command` for retained versions and explicit database selection. The historical Release remains available. [Historical Mac launcher](https://github.com/olegpro171/Open-Roleplay-Engine/releases/tag/v0.9.0-beta)
- **Checkout Git updater.** Keep the existing `ore-portable/` under its original repository. Use its retained `recover.command` and `ORE_SKIP_UPDATE=1 ./start.command` on Bash, or its `recover-app.bat` and `start-app.bat` on Windows with `$env:ORE_SKIP_UPDATE='1'`. Run from inside the retained installation. Carry over the original repository configuration settings explicitly, especially any `ROLEPLAY_DATABASE` override. If the home predates recorded identity, explicitly select the existing database or use the original repository default with `ORE_DATABASE_DEFAULT=repository` in the process environment. A very old home may need its original version's recovery tools. Use the corresponding historical source with the original home and settings.
- **Earlier portable macOS archive.** Use the archive's retained internal start and recovery commands. Those archived tools and files remain available. [Historical portable prerelease](https://github.com/olegpro171/Open-Roleplay-Engine/releases/tag/v0.1.0-test.1)
- **Historical Windows source-built standalone.** For offline recovery use the original external batch with `$env:ORE_SKIP_UPDATE='1'` and its adjacent retained recovery tools. To move that home to package delivery, follow the separate protocol-1 replacement procedure above.

## Qualification limits

The Windows staging gate uses native Windows PowerShell 5.1 and the official private runtime. `tests/support/windows-package-acceptance.ts` exercises Windows package delivery using controlled transport and copies of the generated application/runtime. The old external batch is a byte-for-byte copy of the shipped asset. The harness instruments installed helpers and the fresh bootstrap's transport to offer simulated later releases. This does not qualify Explorer trust prompts, clean accounts or older Windows versions. The source launcher has been exercised on macOS arm64 and on headless Debian 12 arm64. Linux desktop integration, other POSIX targets and Windows ARM64 require separate qualification.

Before advertising a platform, download the distributed asset through its public Release URL and repeat extraction/startup and populated update checks against that final download. Also check clean-account installation, paths with spaces/Unicode, real native picture/regex/tokenizer work, mock generation/preparation/reviewed repair, saved request/credential exclusion, populated upgrade and restore, backup/import/restart, duplicate-owner/port rejection, cancellation/controller loss, failed update/checksum/build, offline repeat launch and nonwritable paths. Use temporary synthetic data and the existing packaged acceptance harness (`tests/support/portable-acceptance.ts`) where applicable. Cross-platform backup round trips and actual phone behavior need separate observation. Record results in the task/release handoff, not an accumulating repository test diary. No mock test establishes real-model memory quality.
