# Data persistence and portable-file contract

Agent reference for content backup/import/wipe, schema compatibility, credential boundaries and protected downloads. Read before changing persistence/data APIs. Current constants and validators live in shared contracts and `backup-validation.ts`; tests use temporary real SQLite and synthetic keys.

<!-- ore:fact data.scope -->

Settings → Data → Data backup exports a consistent portable SQLite snapshot, inspects uploads and imports their entire content after review. Import is append-by-identity with explicitly confirmed overlap replacement, not a file-level database overwrite. Application settings, languages, owner authentication and runtime authority remain separate. Local Connection keys and pre-upgrade snapshots are not application-encrypted; portable wrappers do not change that.

In the browser, full backup creation and download, Connection exports that include a saved API key, and application data wipes require an authenticated session at the local address on the server computer. A LAN session can edit and chat using saved Connections, export profiles without keys, and import backups.

<!-- ore:end -->

## ChatGPT authorization

The desktop owner links ChatGPT accounts in Libraries → Connections using [browser authorization](../src/server/chatgpt-auth.ts) with a temporary loopback callback. The account registry and rotating credentials live in `<database>.chatgpt/credentials.json`, bound to the ORE owner. Keep this directory private to the operating system account. The file is outside SQLite and is not application-encrypted. Sign out in Connections to revoke the renewable session and clear local tokens for that account across Connections. Deleting a Connection or wiping story data preserves the installation’s account registrations and sign-ins.

<!-- ore:fact connections.accounts -->

Connection profiles and backups contain an opaque local account reference only. After moving to another installation, edit the Connection and select or sign in to an account there. Never substitute another active account automatically. The operator and phone can use configured Connections under the usual permissions but cannot start account authorization or retrieve credentials.

<!-- ore:end -->

## Local operator access

Only an authenticated desktop owner can enable the [operator](../CONCEPTS.md#chatgpt-as-a-local-operator), adjust its permissions or clear its activity history. The private `<database>.operator/` directory holds local settings, recent activity, the desktop plugin and the renewable endpoint credential. Keep it private to the operating system account running ORE. Local programs running as that account can use the same grant. The connector gives each client the same access. It works independently of browser sessions and cannot renew them.

<!-- ore:fact operator.data -->

Activity records contain a time, command name and outcome. Accepted means that ORE took responsibility for the work. Inspect the branch or job for its final result. Connector settings and activity stay outside portable backups and survive a content import or wipe. An operator wipe requires both deletion and wipe permissions, and revokes all browser sessions because the operator has no browser session to retain.

Clients can supply supported import content directly. The connector does not open paths supplied by clients, transfer full database backups or include saved keys in Connection exports.

<!-- ore:end -->

<!-- ore:fact operator.recovery -->

MCP requires a client UUID in `input.requestId` for `create_chat` and for `diagnose` with action `test`. A chat and its receipt commit together. An identical retry returns the original identity and creation revision, even if the chat was later edited or deleted. ORE reserves a paid test before dispatch. Repeating the identical command can recover its saved result or failure. A running or interrupted test cannot be dispatched again with the same ID. An interruption may have incurred a charge. Model discovery and diagnostic `check` contact the provider on every call.

After a lost reply, `ore_read` action `request_status` looks up the original request ID without starting work. It reports matching receipts and operation IDs across command families. Supply `input.jobId` as well to check a repair action on that job. A lookup omits command bodies, story text, provider replies and keys. An empty result cannot establish that a request never ran. Deleting the underlying operation may also delete its receipt. Check the action's retry rules in `ore_help`. Never use a new ID to resolve an uncertain paid request.

Chat creation and diagnostic receipts are local to the dataset. A successful test retains its credential-free request, reply and available usage for exact replay. A failure retains the public diagnostic. These receipts stay out of portable backups and are removed by a wipe.

<!-- ore:end -->

## Content backups

### Save and inspect

<!-- ore:fact data.exclusions -->

Use **Settings → Data → Data backup** to save a consistent SQLite snapshot, including committed WAL pages, pictures and saved model keys. ORE encrypts the whole portable snapshot. Keep a nonempty password separately. A blank password deters generic key scanners and allows anyone with the file to open it. The browser reports download completion. [Protected portable files](#protected-portable-files)

The artifact excludes owner password hashes, login sessions, process ownership, library command receipts, branch and transcript import receipts, local [operator receipts](#local-operator-access) and data-management command receipts. Removed data is securely deleted from the private snapshot and its pages are rebuilt before download. Runtime state is never removed from the live database by exporting.

<!-- ore:end -->

<!-- ore:fact cache.reset -->

Schema 26 adds local Cache-first observations. Schema 27 remembers the last reset for each Connection so older requests cannot repopulate cleared statistics after a restart. Resetting clears observations across all chats using that Connection and leaves pricing, saved requests, their original forecasts and provider usage intact. Changing the model, API base URL or key clears observations for that Connection. Removing a Connection or branch removes its associated observations.

Observations and reset records persist across restarts and stay out of portable content, comparison tokens and branch copies. A committed import or wipe clears both in the same transaction as the dataset change.

<!-- ore:end -->

New-chat default bookmarks are application preferences stored beside the database, like Chat appearance settings. SQLite backups do not include them; import/wipe leaves the local preferences file intact. The [new-chat defaults](../CONCEPTS.md#new-chat-defaults) govern selection when a bookmarked record is absent.

Schema 23 content backups include the installed versions and fingerprints of standard presets and remember intentional deletions. Importing a deleted standard preset over a live entry requires overlap confirmation. A surviving chat reference or explicit local default blocks that removal. Restoring a saved live entry brings back its content and installed version. Older backups carry the RU records they contain and contribute no deletion records for absent presets. JSON preset imports and manual duplicates receive independent identities.

Choose the file and enter its password under **Import backup**, then choose **Review backup**. A legacy plaintext SQLite backup can be reviewed with a blank password. Inspection and confirmed import are separate actions. Failed inspection preserves the file selection for explicit retry. Passwords are transient. Staging is private to the uploading session and expires even while a review is open. Cancel, completion, shutdown and restart clean up staging. After a lost acknowledgement, **Retry data command** resolves the original command using its receipt. A committed result remains recoverable after staging is gone.

Invalid SQLite content shows “This file is not a valid ORE backup.” with a collapsed **Details** control. Expand it for the failed validation phase and a specific structural reason, including schema-object differences, record fields, constraint codes or coverage/dependency failures. Wrapper/password failures instead ask the user to check the password and retry in the dialog; they do not reveal whether authentication failed because of the password or damaged ciphertext. Diagnostics omit uploaded values, API keys, arbitrary schema names and raw SQLite/Zod messages. Failed inspection leaves the source file and current saved data unchanged; cancel the dialog and select another file to retry.

**Import review** shows the file name and size, addition and overwrite counts, affected retained chats and blockers. Expand **Changes by record** to see identities and replacement details, or **Browse backup contents** to inspect the saved data. Branches load only when expanded. Shared chat settings and branch records are inspectable separately. Expand a branch to inspect its turns, variants, requests, memory, preparation and lore records. Global categories expose libraries, Connections, pictures and tag relations. Records are paged in groups of 40; branches fetch labels without loading text or image BLOBs. Leaf text fields are selected individually and fetched in 8,192-character pieces. API key nodes reveal only presence. Images come from authenticated local PNG resources. Text is displayed literally; remote URLs, HTML and instructions in a backup are never executed.

### Import and collisions

<!-- ore:fact data.collisions -->

Review lists additions and overlapping identities, current dependent-record counts for replaced chats, blockers, and retained chats using incoming shared records. Review pages show at most 40 units/effects at once. Names are labels, not identity. Equal names with different IDs remain independent. Built-in IDs can overlap.

An overlapping chat is replaced as a whole, including its shared settings and every branch's transcript, variants, generations and historical requests, memory versions and corrections, saved selection/cutoff, preparation history, and lore state/provenance. Current-only children are removed. An incoming library record replaces its text, links, local tag/picture associations and saved key presence/absence. An absent incoming key or picture clears the overlapping value.

Import requires explicit confirmation, naming the number of overwrites. Cancel changes no application content. Import retains unrelated records. Shared settings affect retained chats' future requests and advance their chat revisions, while preserving original turns, saved requests and narrative memory. Book overwrites retain only semantically unchanged entry matches (cosmetic labels/comments preserve them); character/persona name changes reset affected retained chats' lore epochs. Imported chats retain their own saved lore state.

Different tag IDs with the same normalized name block import. Rename the source or destination tag and create/review a new backup; identities are not silently merged or renamed. Cross-kind identities, cross-chat child ownership, broken selections/dependencies and incompatible unique constraints also block import. Storage-level picture collisions map incoming immutable assets to a separate internal identity, preserving bytes used by retained characters and messages. Turn picture keys remain scoped to the same player message or response variant. Only unreferenced assets are cleaned up.

<!-- ore:end -->

Save a backup before overwriting. Existing library copy/edit actions can preserve some records, but a duplicated character can share its lorebook. This feature imports the entire backup; selective import and a separate Replace mode are outside its scope.

### Atomicity and recovery

Import/wipe require globally idle response/preparation work and exclusive mutation coordination. The server also blocks them while another command or asynchronous library/image/lore request is in flight. Cancellation must settle before these actions proceed. The browser's disabled controls are not the integrity guard.

Upload validation, trusted reconstruction and merged-state preflight run before the final transaction. Opening a preview uses the online backup API to capture the destination. A worker hashes and trial-merges that same private snapshot while live edits can continue. Changes by record pages through this captured comparison. **Refresh review** checks the current destination and rebuilds the comparison if it changed. A full destination-state SHA-256 token covers all portable tables and the dataset epoch, including child records and picture/tag state. Commit rechecks it inside the transaction. Any saved content change requires refreshed review. Coupled import/wipe changes, the new dataset epoch and the durable command receipt commit together. Constraint/write failure rolls back to the previous state and permits explicit retry. A synthetic child-process kill immediately before the command receipt write verifies recovery of the previous committed story.

Commands retain UUID identity and exact payload digests. Retrying an acknowledged or ambiguous successful command returns its original outcome without executing again, including after restart. Different data with the same command ID conflicts. A deliberate second import uses a new review/command. The browser stores only this command identity/digests for uncertain acknowledgement recovery, never backup bytes or API keys. Do not clear browser storage during uncertain recovery.

Library deletion receipts record the exact confirmed target, dataset-bound review token and action by command digest. A confirmed rollback keeps the previous saved state and the dialog’s choices. A stale review requires another confirmation. For an unconfirmed acknowledgement, the tab keeps the target, dataset epoch and command for explicit retry, including after reload. A matching receipt returns the original success after restart or after the item is gone. Library receipts are excluded from exported content and removed on wipe. The dataset epoch prevents retries from an earlier dataset.

Migration 13 adds a durable dataset epoch and data-management receipts without changing source revisions. Every ordinary mutating API request carries the browser's captured epoch (`X-ORE-Epoch`). Before the first import/wipe, an omitted header means the legacy `initial` epoch; after it changes, omitted/stale headers fail. The request gate covers commands without numeric revisions too. Existing async mutations prevent import/wipe until they settle; server-owned response/preparation tasks are also checked. Restoring an old numeric revision therefore cannot validate an old client command.

Other tabs display a dataset-change notice and cannot save old edits. Copy unsaved turn editor text before reloading. A Library draft recovered in the same tab from a different dataset is available to copy. Impersonate attempts retain the submitted guidance, assembled request and generated output in branch request history. Full branch duplicates and content backups preserve those records. The live suggestion panel starts closed on a copied or imported branch. Automatic guidance versions and utility requests belong to the branch. Content backups preserve the guide history and saved credential-free request bodies, estimates and usage. Export closes unfinished guidance operations as interrupted in the portable copy and retires command identities and manual editing sessions. Databases from before schema 22 start with an empty guide.

Composer drafts and regeneration guidance drafts belong to live branches and are omitted from portable backups. Upgrading to schema 28 starts regeneration drafts empty and preserves the guidance in past requests. Replacing a chat through import or deleting it through wipe removes its server drafts. Drafts on retained branches survive import. Browser copies carry their captured epoch. After reload, **Use recovered draft** in the composer discards an old staged Send identity and makes the recovered text eligible for syncing and explicit Send.

Running generation and preparation become interrupted in the portable artifact. Preserve the committed memory selection, completed summary results and saved partial reply or reasoning. A provisional replay remains in historical step frames and never becomes the selection on import or restart. Incomplete output does not become a response variant or complete a pending turn. Unapproved repair candidates are omitted; their steps become discarded, and awaiting review becomes interrupted. Historical model bodies, budgets, usage and approved summary versions stay unchanged. Finished preparation retains its historical generation ID if whole-turn deletion removed the owning generation. Active preparation requires that generation when linked, and a link to another chat is invalid. Internal generation/job request IDs are replaced and repair-command receipts are removed so historical retries do not become local execution authority. Import/restart never automatically calls a provider.

<!-- ore:fact guidance.restoration -->

Content backups preserve the branch’s Automatic guidance setting and the dismissal of saved update notices. A missing setting starts off. Importing or restoring saved guidance retains its text and history and does not start a learning request.

<!-- ore:end -->

On opening a local database, the schema 30 upgrade returns uncovered archived turns to verbatim history when the selected summaries and the archive both cover exact prefixes of the surviving transcript and the archive extends farther. It preserves revisions, summary versions and historical requests. A gap, overlap or missing selected version prevents automatic correction. Backup uploads still require valid coverage.

Loading or upgrading saved stories preserves their memory, including legacy inactive summaries and preparation history. Explicit batch or promotion size changes can prune superseded summaries after review. Latest-turn deletion removes summaries that depend on the deleted turn after review. Retained history marks removed summary results and preserves the original request records under the existing whole-turn deletion rules. See [layout changes](CONTEXT.md#layout-changes) and [deletion rules](CONTEXT.md#deletion-and-verification-boundaries).

### Wipe scope

<!-- ore:fact data.wipe -->

Wipe deletes all chats and their children, user libraries, Connections and API keys, pictures, tags, and content command receipts. It recreates all four RU and EN factory presets at the versions bundled with this build, including previously deleted presets. It retains the local owner account and data-management retry receipts. Both import and wipe assign a fresh dataset epoch. A browser wipe retains only the requesting session. An operator wipe revokes all browser sessions. Wipe empties tables transactionally without deleting the open database file, and does not recreate a starter chat. Libraries and Settings remain usable for import or creating new content. This is not account reset, password reset or uninstall.

<!-- ore:end -->

### Format and bounds

- New downloads use a version-1 encrypted `.orebackup` wrapper around a single SQLite file, portable format `ore-sqlite`, format version 1, the database schema version and the creating build’s full commit hash (or `unrecorded-development` when unavailable). Earlier backups with package-version build labels remain readable and retain those historical labels. [Build identity](../src/shared/build-info.ts)
- Supported older input includes exact shipped ORE schemas 12 through 30. Schema 31 adds [saved message pictures](COMPATIBILITY.md#saved-message-pictures). Older databases start with no local message attachments. Schema 25 adds separate reasoning storage for Memory and Automatic guidance. Older rows start with empty reasoning. A private trusted copy rebuilds them into the current schema, creating a Main branch for chats from schemas before 16 and leaving unavailable timestamps and generation translation metadata NULL. Backups from before schema 17 start with no pins. Current backups preserve branch-local pins, continuation provenance and exact saved requests. JSONL remains transcript interchange and carries the selected reply text. Exact full databases in the supported schemas are also accepted without portable metadata. Import copies portable content only. Other schemas, future versions and arbitrary SQLite files are rejected. Installation language packs and browser language preferences are outside the content backup.
- Upload and decryption stream through private files. Reconstruct one record at a time with separate per-field, total-row and nesting limits. The destination must support the full size of a valid imported character and its original PNG. [Backup limits](../src/shared/backups.ts), [Character picture contract](COMPATIBILITY.md#character-pictures)
- Bound simultaneous uploads and inspections. Check disk headroom during upload and again for the trial merge. Interrupted uploads, authentication failures and I/O errors clean up private staging. A failed commit preserves the last saved state.
- Schema tables, columns, constraints, triggers and indexes must match shipped definitions after normalizing CRLF line endings to LF. This permits backups created with Windows or macOS/Linux migration-file line endings; all other SQL text remains significant. Unknown triggers, views, virtual tables and other executable schema additions are rejected. Uploaded schema SQL never runs against the destination. Only rows are reconstructed into a freshly created trusted schema, checked for types, references, constraints, selected variants, coverage and dependency cycles. Stored transcript and other content line endings are preserved.
- Export preparation and initial inspection run heavy SQLite work in a child process with private file copies. The server retains only session-scoped phase and progress counters for the active request. Explicit review refresh and confirmed import still perform synchronous checks on the server. Restart discards incomplete file work. Password derivation runs asynchronously with at most two concurrent protection/opening operations; export encryption streams from the private snapshot. Upload, encryption and decryption use bounded streams.

## Protected portable files

<!-- ore:fact data.protection -->

ORE protects downloaded backups with standard password-derived encryption. The optional password may be empty. A nonempty password must be supplied exactly on import; it is neither embedded in the file nor recoverable by ORE. Password strength still matters against offline guessing. An empty password only deters scanners that look for directly readable API keys. An ORE-aware tool can open empty-password files automatically; targeted extraction need not remain manual.

Protection applies to the entire portable snapshot, including credentials, story text and metadata, and to exported Connection profiles. It does not change the live database, local schema-upgrade recovery snapshots, or ordinary character/persona/preset exports. Connection keys are excluded from profiles unless explicitly included; the wrapper authenticates the content kind separately from backups.

<!-- ore:end -->

### Workflow and transport

The [save and inspection procedure](#save-and-inspect) uses transient password fields. Cancelling discards them. Keep passwords out of URLs, browser storage, command receipts and request history.

Authenticated, same-origin POST `/api/data/backup` accepts `{ "password": "…" }`. With `Accept: application/json`, it returns a prepared download link and filename; the browser follows that normal HTTP link instead of creating a Blob URL. The subsequent authenticated GET `/api/downloads/:token` sends the completed encrypted file with an explicit content length and attachment filename. This avoids Blob URL lifetime dependence. Native macOS Safari has separately reproduced delayed finalization even for standalone plain-text HTTP downloads; HTTP completion and Playwright download completion do not establish native disk finalization. Do not weaken security or change encryption on an unconfirmed OS/network hypothesis. Direct POST callers without that Accept header still receive the binary file. Passwords never enter URLs. Binary POST `/api/data/stages` carries an optional `X-ORE-File-Password` header containing canonical base64 of the exact UTF-8 password. An absent/empty header means an empty password. Base64 only transports the header; it provides no additional secrecy. Existing application authentication, origin checks and transport policy still apply. Application request logging remains disabled.

Passwords are limited to 256 UTF-16 code units, matching the input and shared validator. There is no trimming, normalization or minimum length. The receiving installation does not need the sender's owner password or other local settings. After successful opening, the existing shipped-schema/content validation, paginated inspection, explicit import confirmation and transactional recovery apply. Existing plaintext SQLite backups remain accepted. Older ORE builds cannot read the new wrapper.

### Version 1 wire format

All lengths are bytes. No JSON, compression or executable metadata is outside the ciphertext.

| Offset | Length | Value |
| --- | --- | --- |
| 0 | 8 | ASCII `OREENC\r\n` |
| 8 | 1 | Wrapper version: 1 |
| 9 | 1 | Content kind: 1 for a backup, 2 for a Connection profile |
| 10 | 16 | Cryptographically random scrypt salt |
| 26 | 12 | Cryptographically random AES-GCM nonce |
| 38 | Payload length | AES-256-GCM ciphertext |
| End − 16 | 16 | GCM authentication tag |

Derive a 32-byte key using Node's scrypt implementation with the exact UTF-8 password, the stored salt, `N = 32768`, `r = 8`, `p = 1` and a 64 MiB working-memory ceiling. These are fixed version-1 parameters; uploaded files cannot request different work factors. Use AES-256-GCM with the 38-byte header as additional authenticated data and an explicit 16-byte tag. Each export generates fresh salt and nonce, even with a blank or repeated password. Future incompatible parameters require a new wrapper version; preserve version-1 reading.

The wrapper adds exactly 54 bytes. Version 1 uses a single AES-GCM message, which sets the protected payload ceiling described above. The wrapper version is independent of the inner portable format and SQLite schema version. Unsupported versions/kinds, malformed structure and oversized payloads fail before key derivation; incorrect passwords and failed authentication fail before any bytes reach SQLite. The authentication tag detects damage but does not establish a file's publisher. Imported content remains untrusted and must pass the ordinary validation.

### Connection profiles

<!-- ore:fact connections.profiles -->

Libraries → Connections offers **Export...** on each saved profile and **Import Connection...** in the toolbar. Export asks for an optional password. API-key Connections also offer an unchecked **Include API key** option that shows the credential-sharing warning when checked. Save downloads `<name>.oreconnection`. Selecting an import file opens a password dialog; incorrect passwords preserve the selected file and fields for explicit retry. Cancel discards transient values. Pending submission prevents duplicate requests and dismissal. Imported profiles receive new identities and local dates without changing existing Connections, defaults or chat selections.

<!-- ore:end -->

The inner UTF-8 JSON is `{ "format": "ore-connection", "version": 1, "connection": { … }, "apiKey": "…" }`, with `apiKey` omitted unless explicitly included. Settings and keys pass existing Connection validation; extra fields, including uploaded identities/revisions, are rejected. Plain JSON profiles are unsupported. Inner plaintext is bounded to 128 KiB, with a 54-byte wrapper allowance. Export and import share the backup encryption parameters, exact password behavior and two-operation derivation limit. Small profiles use buffers instead of temporary plaintext files; plaintext buffers are cleared after use.

<!-- ore:fact connections.import -->

Connection files carry the chosen context window and any applicable output reservation. Full backups also retain any saved provider-window report. Open the model picker to refresh that report for an imported Connection profile.

<!-- ore:end -->

Authenticated same-origin POST `/api/library/connections/:id/export` accepts `{ "password": "…", "includeApiKey": false }`, with both fields optional. Like backup export, `Accept: application/json` prepares a normal HTTP download; other callers receive the encrypted bytes directly. POST `/api/library/connections/import` accepts `{ "revision": 0, "password": "…", "base64": "…" }`; bounded canonical base64 transports the encrypted bytes in JSON. Passwords never enter URLs or persisted commands. Successful import creates the profile/key in the existing short library transaction after decryption and validation, rechecking the captured revision and idle state. Failed writes roll back the whole profile. Retrying a successful command with its old revision fails without creating a duplicate. An uncertain acknowledgement requires inspecting Connections before starting another import. Connection and backup kinds cannot be opened interchangeably. No schema migration is needed.

### Ownership and recovery

`src/shared/protected-files.ts` defines browser-safe bounds and format constants. `src/server/protected-files.ts` owns password transport validation, asynchronous scrypt, encryption/decryption and a process-wide bound of two simultaneous operations. Derived key buffers are cleared on every exit. No new dependency is required. Busy operations return an actionable error and require explicit retry.

Backup export sanitizes and validates a private consistent snapshot, then uses `VACUUM INTO` to copy its live pages into a compact private file for streaming encryption. Downloads receive only completed ciphertext. Successful encryption removes the temporary plaintext snapshot; direct download close or failure cleans its download directory. Encryption failures remove partial output and never fall back to a plaintext download. These are private temporary files, not a claim of physical secure erasure.

`src/server/downloads.ts` owns at most four pending prepared downloads. It retains completed attachments, including encrypted Connection profiles and backups and private plain JSONL transcript files, plus filename, length, expiry and a hash identifying the requesting session. A random 256-bit URL token also requires that same authenticated session; another session cannot use it. Prepared downloads expire after five minutes, with cleanup every 30 seconds and on access/shutdown. A completed GET consumes the link and releases its data; HEAD does not consume it. An interrupted transfer remains retryable within its expiry. Existing readers may finish before expired files are removed. No password, API key plaintext or persistent ticket record is retained. A server restart invalidates links; export again. `src/web/platform/downloads.ts` validates the local download URL and filename and starts a normal HTTP attachment download without a Blob URL or revocation timer. The interface reports that the browser handles completion, rather than claiming the file has reached disk.

Authenticate and decrypt the uploaded backup before trusted SQLite reconstruction. Wrong passwords, invalid authentication and shutdown produce no new stage or saved changes.

Bind the command receipt to the request identity, original upload digest, review token and overwrite choice. Replaying a committed import requires no stored password. The existing staged plaintext database is private, session-bound and removed on cancellation, completion, expiry or shutdown.
