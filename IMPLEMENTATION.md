# ORE — Development and architecture

Use the [product contract](CONCEPTS.md) for intent and the [working agreement](AGENTS.md) for changes and verification.

## Development commands

The [contributor README](README.md#develop-locally) covers setup, watch mode and the development launchers. The [package manifest](package.json) defines the supported Node versions and npm scripts. Install locked dependencies with the supported runtime. Reinstall native dependencies when changing Node majors. For installed builds and private runtimes see the [release guide](docs/RELEASES.md#working-tree-development).

For a focused check, pass the test file to Vitest or Playwright. Build before browser checks. Tests require temporary-file access and local loopback. Development startup and watch mode use repository data by default. Set `ROLEPLAY_DATABASE` to an isolated path for work that could affect saved data.

```sh
npm test -- tests/context-core.test.ts
npm run test:e2e -- tests/browser/chat.spec.ts
```

The browser app fixture copies the built client into its temporary directory at startup. The running fixture serves that copy so later builds can replace `dist/client` without removing the assets referenced by its HTML.
Playwright clears its output directory at startup. Use `--output <directory>` for focused runs when retaining artifacts from an earlier run. Keep the source checkout stable until a browser run ends so its workers load matching test and server modules.

For frontend performance work, build each revision and run the [browser benchmark](tests/measure-frontend.ts) on the same machine. It uses a temporary database, synthetic stories, a large Library and the mock provider. Compare repeated medians for elapsed time, script execution, style recalculation and layout. These measurements have no pass threshold.

```sh
npm run build
node --import tsx tests/measure-frontend.ts
```

### Requested background full check

From the checkout to test, with supported Node, installed dependencies and the current Codex chat's UUID, start one run:

```sh
node scripts/check-in-background.mjs --user-requested <current-Codex-session-UUID>
```

Use the current session ID, such as `CODEX_THREAD_ID` when provided. The script starts a separate process and prints the future `summary.json` path and the log path. End the turn after launch. On Windows, the runner uses the Desktop CLI from `CODEX_APP_RUNTIME_CLI_PATH` or `codex.exe` on `PATH`. Use a supported Node installation with npm. On macOS, the runner detects the CLI bundled with ChatGPT Desktop. `CODEX_BIN` overrides the executable on either platform, and `CODEX_REMOTE` selects a known app-server endpoint for the current chat.

Approve access to local Codex state and test loopback if prompted. Keep Desktop open for local delivery or use a configured app server. On Windows, Desktop can consume a queued callback even if the CLI reports a `--resume` warning. Verify delivery by the message arriving in the chat. If delivery fails, the user can give the agent the printed summary path. Leave the runner to finish without polling.

The runner records HEAD and fingerprints the actual working tree, including uncommitted changes. Keep the checkout stable until completion so the result applies to that state. It runs build, Vitest, then Playwright, stopping at the first failure. Full runs using the same temporary directory share a lock. Keep port 4173 free of concurrent browser tests. The worker saves the summary before it queues the callback, which carries stage statuses and local artifact paths. Investigate failures with focused tests first, then start the next full run if the original user request calls for getting the suite green.

To verify callback delivery without building or running tests, use the smoke mode with the current chat's UUID. In Windows PowerShell, with `CODEX_THREAD_ID` set:

```powershell
node scripts/check-in-background.mjs --smoke-callback $env:CODEX_THREAD_ID
```

End the turn after launch. The worker waits 30 seconds, runs `npm --version` and a synthetic command that exits `7`, saves their exit codes, and sends a callback through the same delivery path. Verify that the callback starts a new turn in the same chat and that the summary records exit codes `0` and `7`.

## Module map

| Location | Owns | Preserve |
| --- | --- | --- |
| `src/core/` | Turns, prompt resolution, model-text filtering, budgets, context/coverage/repair policy | Explicit inputs/outputs, no UI/server/database/provider I/O |
| `src/shared/` | Browser-safe contracts, Zod schemas, localization descriptors | No secrets or server-only imports |
| `src/persistence/`, `migrations/` | Durable records, revisions, migrations, transactional commands | Commit-time invariants and exact-command recovery |
| `src/server/` | Auth, HTTP/SSE, generation/preparation coordination, files/settings/LAN | Handlers validate/delegate; coordinators own lifecycles |
| `src/provider/` | Request encoding, stream decoding, transport/cancellation | No history selection, cutoff or coverage policy |
| [`src/web/`](#browser-architecture) | Editors, inspection, progress, recovery, browser drafts | Authoritative server state separate from unsaved drafts |
| `tests/` | Core, SQLite, API, crash and browser verification | Isolated deterministic fixtures, meaningful state assertions |
| `experiments/compaction/` | Synthetic Python reference and Tkinter visualizer | Forward-state parity without importing simulation assumptions |

Focused contracts: [memory/counting/repair](docs/CONTEXT.md), [data/portable files](docs/DATA.md), [cards/lore/prompt compatibility](docs/COMPATIBILITY.md), [localization](docs/LOCALIZATION.md), [palette](docs/PALETTE.md), [delivery/recovery](docs/RELEASES.md). Numeric bounds and wire constants are owned by the corresponding shared schemas; update producers, validators, readers and tests together when explicitly changing a contract.

The [card reader](src/server/card-import.ts) selects file metadata. Browser uploads and [MCP character transfers](src/server/operator-cards.ts) share the binary handler. The [character](src/core/cards.ts) and [lorebook](src/core/lorebook-formats.ts) adapters produce working records for the Store. [Lore controls](src/core/lorebook-controls.ts) reconcile explicit edits with imported directives. [Lorebook export](src/core/lorebook-exchange.ts) maps working fields to SillyTavern. [Export review](src/server/library-export.ts) captures the download and notices from one library snapshot.

### Browser architecture

[`main.tsx`](src/web/main.tsx) installs browser-wide input handling and mounts React. [`app/`](src/web/app/App.tsx) connects the shell, navigation, Story and the other screens. Compose interactions between features here. For example, [Story locations](src/web/app/useStoryLocations.ts) connects search results to a transcript page, an editor or a Memory record.

| Under `src/web/` | Responsibility |
| --- | --- |
| `features/` | Workflows owned by Story, chat setup, Library, search, Memory, Inspector or Settings. Keep each feature independent of its siblings. |
| `workspace/` | Shared application workflows, including branch selection, read coordination, request previews and Library navigation contracts. |
| `ui/` | Reusable controls, text rendering, dialogs, field editors and file inputs. |
| `localization/`, `styles/`, `platform/` | Language selection and formatting, themes and style rules, browser input, HTTP, events and downloads. |

Dependencies run down the table. The [architecture checks](tests/web-architecture.test.ts) cover import direction, feature isolation and cycles between eagerly loaded modules. Browser code can reuse shared contracts and browser-safe core policy. [`style.css`](src/web/style.css) orders the shared cascade. [`index.html`](index.html) loads the [palette](docs/PALETTE.md) first so the startup shell and mounted app use the same roles.

Choose the lifetime of state by what must survive navigation. [Workspace synchronization](src/web/app/useWorkspaceSync.ts) and [composer commands](src/web/app/useStoryComposer.ts) stay mounted while tools replace Story. The branch owns its [retained reads](src/web/workspace/sync/retained-reads.ts). An editor owns its transient inputs, while the [draft session](src/web/features/library/LibraryDraft.tsx) manages recovery across visits. Keep keystrokes and changing input estimates outside the [saved transcript](src/web/features/story/transcript/TranscriptTurns.tsx) so editing a draft does not rerender every loaded turn.

## Persistence and migration boundaries

SQLite and its WAL live on the server’s local disk. One process owns the database. Reject future schemas before mutating ownership or journal state. Before upgrading an older database, acquire ownership and take a consistent private snapshot. Each migration commits atomically. Preserve record identities, corrections, revisions and retained provider requests across upgrades. SQL migrations and registered data upgrades together define schema history. [Schema registration](src/persistence/schema.ts), [Data contract](docs/DATA.md)

Generation and preparation reserve branches. A shared setting or Library change can affect several branches, so its commit checks every affected owner and revision. Capture revisions before asynchronous work and recheck them inside the short transaction that saves the coupled results. Provider and image work happen outside SQLite transactions. Exact-command receipts distinguish retries after lost acknowledgements from changed commands. Dataset epochs keep pre-import or pre-wipe commands from becoming valid again when revisions coincide.

[Saved message uploads](src/server/turn-pictures.ts) use the same isolated image processor as Character pictures. [Turn picture ownership](src/persistence/turn-picture-store.ts) follows saved Markdown and reply variants. Both kinds of picture use the same [asset storage and cleanup](src/persistence/picture-store.ts), including during backup merge. [Picture contract](docs/COMPATIBILITY.md#saved-message-pictures)

The [chat and branch dialogs](src/web/workspace/useChatDeletion.ts) capture the deletion review before opening. The server returns only the token and whether saved drafts exist. MCP reads expose the underlying effects. Both paths recheck the same [review](src/persistence/deletion-review.ts) in the deletion transaction because draft autosaves advance independently of story revisions.

Library deletion spans SQL references and local default bookmarks. Bind the review to the affected records, revisions and replacement choice. Stage the bookmark update before the database commit and use its durable receipt to finish installation after a crash. A rolled-back deletion must preserve the previous bookmark. For a memory layout change, recheck the complete dependency cascade at commit, including inactive versions. [Library dependencies](src/persistence/library-dependencies.ts), [New-chat defaults](src/server/chat-defaults.ts), [Layout changes](docs/CONTEXT.md#layout-changes)

The bundled preset catalog and installed records have separate lifetimes. Increment the catalog entry version when changing its payload. The installed digest distinguishes an owner’s edit from a factory copy, and a deletion record preserves intentional removal. Use only known fingerprints to recognize older shipped content. A client with a cached Library revision must still discover catalog updates after an application upgrade. [Catalog](src/shared/standard-presets.ts), [Installation and updates](src/persistence/builtin-presets.ts)

Branch copies remap local identities and dependencies while preserving retained request bodies, measurements and repair baselines. Transcript import commits destination, turns, selected variants and its replay receipt together. A retried import cannot recreate a deleted destination. [Branch copies](src/persistence/branch-copy.ts), [Transcript interchange](docs/COMPATIBILITY.md#cards-personas-and-transcript-interchange)

## Generation and transport

1. The server reserves the branch and captures its pending input, selected sources, settings and revisions. Opening, regeneration, continuation and Impersonate have different sources. Preflight, preview, preparation and final assembly must agree about the request being measured. [Generation coordinator](src/server/coordinator.ts), [Prompt assembly](src/core/prompt.ts)
2. Preparation replays eligible saved summaries before dispatching paid work. For Cache-first, the [forecast](src/core/cache-plan.ts) passes disposable replay estimates and [branch history](src/persistence/cache-evidence.ts) to the [cost planner](src/core/cache-cost.ts). Only the coordinator can start real work. Persist each result together with its valid selection and cutoff under the captured revisions. A later failure keeps earlier committed steps. A post-reply job cannot undo the reply or start after its preflight has been superseded. [Replay planner](src/core/context-replay.ts), [Context coordinator](src/server/context-coordinator.ts), [Memory contract](docs/CONTEXT.md)
3. The common request builder serves chat, diagnostics and memory. Validate optional Connection parameters before encoding. Reserve control over messages, model, streaming, output limits and credentials. Bind a saved key to its endpoint, refuse redirects, and keep credentials out of inspectable bodies, errors and logs. A reported context window is attributed to its endpoint and model. The saved user choice controls budgeting. [Parameters](src/shared/connection-parameters.ts), [Request builder](src/core/chat-completion.ts)
4. Retain the credential-free request before dispatch. The [stream reader](src/provider/stream.ts) handles bounded SSE frames and deadlines. Each protocol validates its own terminal outcome. A supported length stop can end a story reply. Summaries require a normal stop. Save endpoint usage when supplied. Story, memory and automatic guidance use a shared stream recorder. Its [attempt recorder](src/persistence/request-history.ts) registers one local [cache event](src/persistence/cache-events.ts) per dispatch, including retries. The [cache model](src/core/cache-learning.ts) learns from completed reports. The memory transaction accepts summary measurements only with the approved result. It checkpoints partial output and provider-supplied reasoning and saves completion details before each workflow validates or applies the result. The inspector reads bounded output excerpts and fetches reasoning separately for the selected attempt. The transport recognizes only a fixed set of provider error codes. Raw error bodies, headers and exceptions are excluded. Checkpoint reasoning separately from the reply and keep it out of narrative input. [Chat Completions](src/provider/openai.ts), [Stream recorder](src/server/response-inspection.ts)
5. The committing transaction rechecks ownership, captured revisions and selected variant. Save the response, variant selection and lore changes together. Impersonate saves a suggestion separately from the transcript. Applying it checks the draft revision, and sending it uses the usual staged Send command. Cancellation rejects late results. Observer disconnect leaves work running. Restart exposes interrupted work for explicit retry.

[ChatGPT](src/provider/chatgpt.ts) uses the [plan inference contract](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). The presence of a local account ID selects the protocol. Keep messages in ORE roles for assembly, memory repair and cache matching. The [wire mapping](src/shared/chatgpt.ts) is part of the retained format and must stay lossless across upgrades. Transport, preview, copy and comparison use the same mapping, including system to developer in place. Only the server resolves the account at dispatch. Send its access token only to fixed OpenAI model and Responses endpoints. A response completes only when the terminal event agrees with the streamed final answer.

Classify [plan errors](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery) consistently across HTTP, JSON and streamed failures. Memory can retry temporary service failures within the configured allowance. A permission denial, usage limit or rejected input stops the attempt. A rejected access token triggers renewal on the next request. Preserve the renewable session until sign-out, loss of the required grant or terminal refresh rejection. Never replay an inference request as part of renewal.

Story and memory report live reasoning only when the provider signals it. An open stream alone indicates processing. A reasoning item can change the status without providing readable text. Keep that activity transient and exclude encrypted content from previews and saved reasoning.

Keep reported reasoning levels scoped to the selected ChatGPT account and model. Apply [documented model constraints](https://developers.openai.com/api/docs/guides/deployment-checklist) even when the catalog omits its levels. Preserve an incompatible saved choice for correction and keep historical request bodies unchanged.

## Reads, notifications and bounded work

Story uses indexed, revision-checked windows of whole turns. Generation, memory and full-input estimates need the branch’s actual sources, including relevant archived ones. Never use the rendered transcript as a substitute for engine history. Read request descriptors separately from bodies and load full reasoning, memory provenance and saved requests on demand. A retained request’s outcome and whether its result was applied are independent. [Story reader](src/persistence/story-reader.ts), [Request history](src/persistence/request-history.ts)

Branch search counts matches and reads the requested page in one SQLite snapshot. Regex scans run in a time-limited child process with a read-only connection. Disconnect stops the scan, and the server rechecks the branch revision before returning results. [Search reader](src/persistence/branch-search.ts), [Regex search worker](src/server/branch-search-work.ts)

Story and the chat list share a compact [Library directory](src/persistence/library-reads.ts). Chat settings, selected New chat previews and open participant pickers request descriptions. Each Library category loads its own complete records for search, editing and duplication. A [workspace refresh](src/web/workspace/sync/workspace-load.ts) may reuse an unchanged revision only if its cache already covers the requested view. Changing views cancels obsolete transfers and requeues interrupted refresh scopes. Transcript reads get a fresh deadline after metadata loads. Browser transfer choices do not change the local operator’s scoped reads.

Notifications invalidate specific scopes. The browser coalesces reads, preserves scroll anchors and guards pending responses by branch, session and dataset. Reconcile on reconnect or resume. An acknowledgement can reuse an in-flight read only if it observes the committed revision. Superseded reads cannot replace newer edits or the currently selected chat. [Refresh queue](src/web/workspace/sync/refresh-queue.ts), [Retained reads](src/web/workspace/sync/retained-reads.ts)

The [Story read coordinator](src/web/workspace/sync/story-read-coordinator.ts) defers refreshes while a transcript page is in flight. A superseded page cannot release its successor’s pending changes. Switching branches or applying a confirmed command can retire the active page and resume the deferred reads. A revision conflict requires a fresh Story and Library even when the only pending notification concerns an unrelated setting.

## Settings, editing and browser state

Private revisioned files beside the database hold installation preferences. Apply validated changes by atomic replacement. Preserve malformed files for recovery. Browser autosave queues survive navigation, rebase only the submitted fields and reconcile uncertain writes before retry. Installation language packs have their own location independent of a database override. [Settings autosave](src/web/workspace/sync/useSettingsAutosave.tsx), [Data boundaries](docs/DATA.md)

Composer drafts have independent branch revisions. A Send acknowledges the submitted draft revision in the same transaction that accepts the turn. Delayed autosaves cannot resurrect sent text. Browser recovery retains the staged command for explicit replay after an uncertain acknowledgement. Library editor recovery is per tab, bound to the starting dataset and Library revision. A stale draft stays copyable, and recovering it never automatically submits a write. [Composer persistence](src/persistence/composer-drafts.ts), [Staged commands](src/web/workspace/sync/staged-command.ts), [Library drafts](src/web/features/library/LibraryDraft.tsx)

Regeneration guidance has an independent draft revision per branch and loads on demand. Accepting Send or deleting the latest turn resets the draft in the same transaction. The server rejects writes for a different turn or from before that reset. Checking the turn ID alone would allow a delayed save to restore old text after a newer turn was deleted. The dialog resolves concurrent edits before submitting the visible guidance. [Draft persistence](src/persistence/regeneration-drafts.ts), [Browser recovery](src/web/features/story/generation/useRegenerationDraft.ts)

Story turn edits check the target message revision (older callers use the branch revision) and reserve any enabled automatic guidance work in the edit transaction. Dispatch after commit. Applying the utility result requires the captured branch revision and guide version. A failed utility operation preserves the saved edit. Guidance history, dismissals and manual editing sessions must reconcile across clients. [Guidance coordinator](src/server/guidance.ts), [Author’s note placement and recovery](docs/COMPATIBILITY.md#chat-authors-notes)

## Local MCP connector

[Operator](src/server/operator.ts) owns the optional loopback listener, live permissions and bounded activity history. [Desktop setup](src/server/operator-desktop.ts) publishes the plugin and a standalone [stdio bridge](src/server/operator-bridge.ts) beside the database. Neither the HTTP application nor the phone listener serves MCP.

The desktop client owns the bridge lifetime through stdin. After a TCP disconnect the next request reads the current endpoint, authenticates and restores any negotiated MCP initialization before sending the request. Only initialization can be replayed. A lost reply can mean that ORE already committed an edit or accepted paid work. Report the uncertain outcome for each unanswered request and leave reconciliation to the client. [Desktop recovery](docs/RELEASES.md#chatgpt-desktop-setup)

Expose named commands in the [action catalog](src/server/operator-actions.ts). [Tool dispatch](src/server/operator-tools.ts) validates the identifiers and the same input schema that help publishes, even where an HTTP handler also accepts browser-only fields. The [permission rules](src/server/operator-policy.ts) serve both the side-effect-free check and execution. Pass the accepted grant through Fastify's in-process request prototype, separately from client commands and fingerprints. Recheck indirect changes such as bookmark transfers at commit.

The [local dispatcher](src/server/operator-local.ts) handles connector-specific reads and targeted edits. Its catalog paths are internal and must stay off both HTTP listeners. [Library projections](src/persistence/library-reads.ts) restrict records by kind and identity before loading their data. [Paged results](src/server/operator-pages.ts) keep a bounded set of snapshots per connection and dataset. [Deletion reviews](src/persistence/deletion-review.ts) bind the target to the dataset and the result of the same planner used at commit. Whole-chat and single-branch reviews share the draft and history checks. Whole-chat deletion checks every sibling and summarizes memory per branch to bound the response.

[Operator request recovery](src/persistence/operator-requests.ts) uses namespaced command digests and the existing local receipt table. Resolve creation defaults only on first acceptance. Reserve a diagnostic before calling a provider outside SQLite. A reservation with no active worker means the outcome is uncertain, including after a failed receipt update. Never dispatch that ID again. [Recovery contract](docs/DATA.md#local-operator-access)

[Library commands](src/server/operator-library.ts) apply a change to the current record and validate the resulting whole record through the ordinary save path in one SQLite transaction. An entry’s opaque revision covers editorial fields as well as its activation revision. Activation alone cannot detect all concurrent edits. Live inspection shares the [Story preview](src/server/story-preview.ts) assembly path. Keyword traces belong to that preview only. Compare saved requests directly without reconstructing them from current settings.

The browser and connector submit the same [manual writing commands](src/shared/manual-turns.ts). The [store](src/persistence/store.ts) saves the response and its exact retry receipt in `branch_commands` atomically. Preserve the `manual-` variant ID prefix when remapping branch identities. An unselected response can reserve a source revision ahead of the active turn’s revision. Allocate new response sources above both values to keep different prose distinct during memory reuse.

### Knowledge for the local operator

The [knowledge compiler](src/server/knowledge/compiler.ts) takes marked passages from an explicit set of product contracts and optional [guide materials](docs/guide/AUTHORING.md). Each audience has a single English document per topic. The [technical catalog](src/server/knowledge/catalog.ts) maps the first segment of each fact ID to an English title, built-in interface keys and action names. The compiler resolves the keys against both bundled interface catalogs for search. [Factory definitions](src/server/knowledge/definitions.ts) project selected values from application modules. Action parameters and permission checks stay in the live operator.

The [editorial catalog](src/server/knowledge/editorial.ts) accepts English phrase groups and English relevance queries. It validates audiences and targets independently of article metadata. Only `approved.json` contributes phrases to normal builds and source runtime. The CLI can add `review.json` in memory for explicit previews. Structural validation checks the shape and references of editorial expectations. Only `knowledge:relevance` evaluates them against the [ranking algorithm](src/server/knowledge/search.ts). Technical facts and names remain searchable with no editorial inputs.

Both build paths run [the same compiler](src/server/knowledge/cli.ts) after emitting the server. Keep the contract and guide inputs in both portable source lists. The public data in `dist/guide/index.json` excludes operator supplements, operator-only phrases and action bindings before indexing. The MCP index lives under `dist/server/knowledge/`, outside the web root. Neither index includes editorial checks. The [reader](src/server/knowledge/runtime.ts) uses the selected installation's artifact, including on rollback. Source development compiles the working tree once at first use. Restart after editing Markdown or search data.

`ore_help` exposes topic and fact lists, ranked search and lookup by ID. The [MCP instructions and tool description](src/server/operator-tools.ts) direct the agent to formulate knowledge queries in English. The search engine retains its multilingual matching for built-in feature labels. Searches through `ore_read` use the original language of the saved content. Keep saved story or provider data and custom language packs out of the knowledge sources.

Topic lookup returns direct links to other materials. Links may form cycles. Never expand linked instructions recursively.

## LAN admission

Keep local loopback available separately from the optional listener. An origin-checked JSON POST to `/api/session` opens a local session only when the socket peer and requested host are loopback on the primary listener. This applies to HTTP and manually configured HTTPS. The GET probe only checks an existing session. A local cookie cannot authenticate on other addresses or on the managed listener. Never expose loopback through a proxy that presents remote traffic as local.

The first local session initializes chat defaults before creating the owner. The existing owner salt also identifies linked ChatGPT accounts and must survive password changes. An empty verifier means no remote sign-in. Recheck the password revision after asynchronous derivation, revoke password sessions atomically with replacement and signal open event streams. Preserve local sessions. The managed listener requires a password on enable and on startup, including when old network settings are found beside a fresh database. [Owner access](docs/RELEASES.md#phone-access-over-https)

`lan-policy.ts` admits eligible private RFC1918 IPv4 interfaces with contiguous /8–/30 masks, excludes tunnel/virtual adapters, and validates the actual socket address, exact hostname/IP+port and current-subnet peer. Forwarded headers never confer trust. The LAN listener cannot create the owner or change LAN settings, including from the server computer. The managed listener accepts HTTPS only. Cookie issuance, renewal, sign-out and command origin checks follow the listener that admitted the request. Upgrading from plaintext LAN invalidates earlier bearer sessions because their records did not distinguish tokens sent over plaintext LAN. The owner account and saved content are preserved.

Automatic mode persists enabled intent and recovers offline/busy port 3000 without browser interaction, preferring the existing adapter then stable interface order. Manual mode prepares a replacement listener before the atomic settings commit and preserves the old binding on failure. A serialized queue owns save/recovery/shutdown; recheck interface identity/address/netmask per request and on a three-second monitor. Disable revokes authority and closes LAN sockets before acknowledgement but does not cancel accepted work. Shutdown rejects late bind results and releases timers/sockets.

ORE publishes an installation-specific `.local` hostname through multicast DNS on the committed listener’s interface. The private `<database>.lan.json.bookmark` file retains its random identifier across address changes and computer renames. Keep this file with the LAN settings to preserve the bookmark when moving an installation. Earlier builds can still read the LAN settings. Publication probes for conflicts and verifies that the name answers with the bound IPv4 address before Settings offers it. It follows the listener across IPv4 changes and stops when the listener is retired. The previous exact computer-name hostname remains admitted for existing bookmarks when the network resolves it. The listener serves its IPv4 address during publication and after publication failure. Settings carries a localized status while ORE retries.

The mDNS responder tracks one IPv4 address per adapter. If the listener uses a secondary address on that same adapter and the responder cannot publish it, Settings offers the selected IPv4 URL. The HTTPS certificate covers the selected IP and the hostnames ORE offers. A new binding or hostname gets a matching certificate signed by the same installation authority. The desktop-only certificate download contains the public root. The QR contains the current HTTPS URL. [Phone setup and certificate recovery](docs/RELEASES.md#phone-access-over-https) The compatibility `runtime.url` prefers the available hostname and otherwise uses the committed listener’s IPv4 address and port. Physical phone resolution, Wi-Fi multicast and wake recovery require platform qualification.

## Documentation maintenance

Use the [documentation rule in the working agreement](AGENTS.md#what-belongs-in-documentation) when deciding whether a change needs a written contract.

## Contained delivery boundaries

The external Windows launcher and the installed helper have separate lifetimes. Routine updates replace the application under an installation lease. Activation verifies the candidate before switching the selected build. The source launcher and installed recovery toolkit must still enforce database identity and compatibility when an owner selects older code. [External launcher contract](docs/RELEASES.md#external-windows-launcher-contract), [Recovery procedures](docs/RELEASES.md#database-upgrades-and-explicit-recovery)

The launcher owns the foreground process. The application resolves its established database, checks compatibility and reports readiness through structured IPC after the listener, Store and services are ready. Temporary startup probes use isolated data. Once live database startup begins, failure must never trigger automatic fallback to older code. [Launcher](scripts/release/portable-launch.mjs), [Application startup](scripts/release/application-start.mjs)

## Third-party assets

Selected Yandex UI Icons paths in `src/web/ui/Icon.tsx` are adapted under MPL-2.0 and additionally distributed under AGPL-3.0-only when combined with ORE, as permitted by MPL-2.0 §3.3. Preserve the attribution and license under `public/third-party/yandex-ui-icons/`. Vite emits the exact adapted component source beside those notices in every client build. `PersonaIcon.tsx` uses separate user-supplied mask artwork. The branch icon uses the Boxicons Git branch artwork under MIT. Preserve the bundled license in `public/third-party/boxicons/`. Imported/user images and application mark generation remain separate from the icon collection. Native package notices, full GPL/LGPL texts, exact source/patch URLs and the reference libvips build recipe in `scripts/release/third-party/` remain required distribution material.
