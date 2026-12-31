# ORE — Product contract

<!-- ore:fact overview.purpose -->

ORE (Open Roleplay Engine) is a personal LLM frontend focused on story writing. Each local installation serves a single owner and can be accessed by multiple browsers. The owner controls the text sent to the model, the history retained for a story, and the summaries used to fit it into context. The GitHub repository is `olegpro171/Open-Roleplay-Engine`.

<!-- ore:end -->

Use this contract for accepted product decisions. For implementation ownership and the working agreement, see the [module map](IMPLEMENTATION.md#module-map) and [agent instructions](AGENTS.md).

## Product vocabulary

<!-- ore:fact overview.vocabulary -->

| Concept | Owns |
| --- | --- |
| Connection | Endpoint/protocol, credentials, model, physical limits, built-in and custom request parameters |
| Prompt preset | Ordered enabled text blocks and source markers, their roles and configuration |
| Memory preset | Reusable memory settings and extraction, compression and repair prompts; optional summarization Connection |
| Chat | Shared title, Connection, Character/Persona, prompt and memory preset selections, lorebook selection, memory mode and working input target |
| Branch | Transcript, response variants, turn pins, Author’s note, memory and cutoff, lore activation, requests and operation state |
| Character / Persona | Separate reusable records for the model's identity / user's identity |
| Generation | Server-owned request assembly, transport, streaming and response persistence |

<!-- ore:end -->

**Product agent** — A possible future auxiliary task with instructions, a Connection, conversation access, triggers and marker output; not a coding subagent.

## Turns and responses

<!-- ore:fact turns.structure -->

A turn has a stable identity, a player part and an assistant part. Completion is independent of text length. Either part of a completed turn can be deliberately empty. Preserve its membership and coverage even when assembly omits a blank part. Delete whole turns only. Trim boundary blank lines on new submissions, greetings, successful responses and edits. Preserve imported history and internal formatting.

<!-- ore:end -->

<!-- ore:fact generation.send -->

- **Send** permits one pending turn at the end of a branch. A failed, cancelled or interrupted first reply leaves that input pending for explicit retry. Partial output can be inspected. Completing a turn requires a usable response.

<!-- ore:end -->

<!-- ore:fact settings.keyboard -->

- ORE disables Tab and Shift+Tab focus navigation, including on sign-in, in Story and in dialogs. The custom request JSON editor can still use Tab for indentation. Browser focus, local drafts, popup state and visual layout are outside the saved-state operator's scope.
- When modified Enter is selected in Chat behavior, Cmd/Ctrl+Enter sends the draft or selected Impersonate suggestion from Story without composer focus. Plain Enter follows the focused control. The keyboard shortcuts for Continue and Save edit apply in the composer.

<!-- ore:end -->

<!-- ore:fact generation.responses -->

- **Opening** copies the Character’s nonblank greetings into variants of one completed assistant-only turn in card order, including duplicates. A chat with no greetings starts empty. Generating an opening is an explicit action. Retrying or regenerating that sole opening uses the opening instruction.
- **Regenerate** applies to the latest turn. The old selected reply stays committed until a new variant succeeds. Quick regeneration ignores both previous swipes and saved guidance. Only the options dialog can include them in the request. In that dialog, the configured Send shortcut starts regeneration with the visible options and leaves the composer draft untouched. Plain Enter still activates a focused button. Browsing an existing variant on any turn changes future model input and preserves subsequent transcript text.
- **Continue** extends the latest completed turn’s selected reply. Success creates a new selectable variant and preserves the previous one. Cancellation discards the unfinished addition and its reasoning while retaining the attempt’s request.

<!-- ore:end -->

<!-- ore:fact turns.manual -->

- **Manual writing** can add a completed turn with an optional player part or finish the branch’s pending input. A writer can also add a response variant to any completed turn, including a greeting. Existing responses and the composer draft remain intact. The new variant is selected by default. The writer can keep the current selection instead. A subtle **MANUAL** label appears beside the turn number while a handwritten response is selected. The same rules for selection, memory freshness and including previous swipes apply to these responses. Saving manual writing makes no provider calls, including guidance and automatic preparation.

<!-- ore:end -->

<!-- ore:fact generation.impersonate -->

- **Impersonate** generates suggestions for the player using the draft as optional guidance. A suggestion becomes transcript content only when sent. After server confirmation, Edit replaces the shared draft as one undoable change in the composer. Undo restores the previous draft and leaves the suggestion panel closed. With a suggestion open, both Send controls submit the selected saved suggestion. Prompt peek and the Inspector preview that same input. Versions remain usable after the story changes. A new attempt uses current context. Dismissal is shared across devices for that branch.
- Suggested turn actions show icons alone when their translated labels do not fit beside the version selector. The browser measures the available space locally, so MCP has no label visibility setting or state to inspect.

<!-- ore:end -->

<!-- ore:fact generation.recovery -->

Generation belongs to the server. Closing a browser leaves accepted work running. Reconnect reconciles the saved outcome. Restart preserves completed steps and requires explicit retry for interrupted work. An uncertain acknowledgement must be recoverable without paying for the same command twice.

<!-- ore:end -->

[Pictures on saved messages](docs/COMPATIBILITY.md#saved-message-pictures) belong to player input or a specific response variant. They are for the reader and are excluded from model input.

## Prompt authority

<!-- ore:fact prompts.sources -->

The selected preset decides which base sources reach the model, in what order and under which roles. Disabled or missing markers contribute nothing. An incomplete preset can be saved with advisory warnings. An empty assembled request fails before dispatch. Supported card instructions and the selected lorebook can contribute only through their authorized placements.

Character groups its enabled fields under **Character profile** and splits the profile where admitted lore falls between fields. Individual markers retain their own placement. Persona uses **Player persona**, including for a name-only persona. Model-facing labels and saved user content are independent of interface language. Resolve supported name macros once in authored prompt content and insert substituted names literally. Keep stored conversation text literal.

<!-- ore:end -->

<!-- ore:fact prompts.impersonate -->

Impersonate has its own block selection. Included blocks keep their roles. When Messages is included, it carries the original transcript roles and the Author’s note at its configured role and depth. Character depth notes apply to story replies. If the enabled Impersonate instruction would otherwise have no user-role message, insert a single period in a synthetic user message. It belongs only to the assembled request and its budget. Suggestion generation can use lore matched by the draft and leaves the branch’s match counts intact.

<!-- ore:end -->

The compatibility contract owns import mappings, activation and placement rules. [Card instructions](docs/COMPATIBILITY.md#card-instructions), [Lorebooks](docs/COMPATIBILITY.md#lorebooks)

For the shipped instructions and version identities, consult the [standard preset catalog](src/shared/standard-presets.ts).

### Pinned turns

<!-- ore:fact pins.selection -->

A pin belongs to a completed turn in one branch and follows the selected response. The Pinned messages marker includes those turns in branch order, including archived originals. A pinned turn also present in Messages counts twice. Pinning leaves summary coverage and lore matching intact.

<!-- ore:end -->

[Pinned messages](docs/COMPATIBILITY.md#pinned-messages)

## Memory and budgets

### Managed and recent-history modes

<!-- ore:fact memory.modes -->

With Summary enabled, Summary and Messages use the same committed coverage. Without Summary, Messages selects the newest contiguous suffix of whole original turns that fits the request, including archived originals. Fixed input and pending input must fit. This mode preserves saved memory for later use.

**Prepare** can issue memory requests without generating a story reply. **Fit input target** stops once the request fits under the applicable rules. **Maximum compression** continues through all eligible replacements. **Cache-first** weighs the expected cost of keeping a cached prompt against preparing summaries now or later. It also prepares when needed to fit the input limit. The mode is shared across the chat’s branches. Opening a chat, choosing a saved variant or typing a draft makes no memory calls.

Original turns survive compaction. Saved summaries, the currently selected coverage, and the freshness of each summary are separate concerns. An edit invalidates every actual consumer, including summaries that used the source as earlier context. Repair follows dependencies through active and inactive summaries, retains approved work on interruption, and preserves the owner’s control over corrections. Before changing a memory layout or deleting a turn, review the saved memory and corrections that would be removed. Clear memory preserves the transcript, selected memory preset and story request history.

<!-- ore:end -->

The detailed rules belong in the [memory contract](docs/CONTEXT.md).

## Libraries and imports

<!-- ore:fact library.sharing -->

Reusable records have stable identities. Editing a shared record affects future requests and preserves copied greetings and historical requests. Review all affected chats and branches before deleting a referenced item. Referenced prompt and memory presets require a replacement. Changes that would prune memory go through layout review. Deleting a Character keeps its default Lorebook unless the owner explicitly includes it and no other Character or chat uses it.

Standard presets support explicit updates and restoration. Replacing locally modified content requires confirmation. Intentional deletion survives upgrades. Installing a bundled version preserves chat selections, saved requests, summaries and corrections. Duplicating a preset or importing its JSON creates an independent identity.

<!-- ore:end -->

Import creates editable Characters and Lorebooks. JSON exports use their current fields and the Character’s current book link. The source archive supports comparison and recovery. Keep the original file for exact interchange metadata and an ORE backup for the full saved library. See [interchange](docs/COMPATIBILITY.md#cards-personas-and-transcript-interchange) and [lorebook compatibility](docs/COMPATIBILITY.md#lorebooks).

### New-chat defaults

<!-- ore:fact chats.creation -->

A fresh installation starts without chats. Interactive creation requires a Connection, Character and prompt preset. Persona is optional. The previous chat and draft stay available until creation succeeds. New-chat choices apply to that chat alone.

<!-- ore:end -->

<!-- ore:fact settings.bookmarks -->

The first local session on a new installation selects **Maximum compression** for new chats. Existing installations retain their saved policy or the original **Fit input target** default if they never saved one.

Before an explicit bookmark, standalone creation and transcript import select standard prompt and memory presets by the creating browser’s language (RU for Russian, EN otherwise). A bookmark pins the identity across languages. Clearing the prompt bookmark restores the language-based choice. Clearing the memory bookmark selects no memory preset. A deleted language-matched prompt requires a selection or bookmark. A missing memory preset leaves memory unselected. A missing Connection bookmark falls back to the first Connection or None. Changes to owner defaults apply to future standalone chats.

<!-- ore:end -->

<!-- ore:fact transcripts.participants -->

Transcript import can create a standalone chat with optional participants or a branch using its parent’s settings. Both use the imported turns and skip greetings. JSONL export includes archived originals and selected replies. Unsupported metadata stays inert. Local tags, comments, speech colors and pictures do not become model instructions.

<!-- ore:end -->

[Interchange and presentation contracts](docs/COMPATIBILITY.md)

## Chat branches

<!-- ore:fact branches.ownership -->

Every chat has at least one branch. Shared settings apply across its branches. Each branch owns its transcript, variants, pins, memory, lore activation and running work. Each browser restores its selected branch when it still exists. With no saved selection, or when that branch has been deleted, Story opens the New chat page with no chat selected. Closing a chat clears the current browser’s selection while preserving drafts and active server work.

**Delete chat** reviews every branch. **Delete branch** reviews only the branch being removed and identifies a survivor. Both browser confirmations warn when saved drafts will be deleted. Saving, editing or clearing a composer or regeneration draft on an affected branch after review blocks deletion. Review again to proceed. An older tab without a draft review must reload if either draft revision has advanced. These checks cover work that has reached the server.

Duplicate copies committed story state, including memory, requests, pins, lore activation and the saved Author’s note. An earlier fork copies turns through the chosen completed turn and only memory versions whose full dependency chain survives. It starts fresh lore activation and reselects compatible memory under the chat’s mode. Reusing a higher-level summary must respect the current retention minimum even if the fork would otherwise exceed its input limit. Pins on copied turns become independent. Both operations preserve the source branch and make zero model calls. Branch copies start with empty composer and regeneration drafts.

<!-- ore:end -->

<!-- ore:fact chats.deletion -->

MCP `delete_chat` deletes the entire parent chat, even when `chatId` names a different branch from the original. Read `chat_deletion_impact` with the chosen branch ID and its revision. The review identifies the parent and all branches. Each branch reports both draft revisions and whether each draft contains text. Counts cover turns, variants, pins, generations, guidance versions, retained requests, preparation history and memory versions, including candidates and manual corrections. The review omits draft text, story prose and request bodies.

Supply the returned `token` in the deletion input even for a single branch. For multiple branches also supply `branches` with each reviewed `id` and `revision` exactly once. ORE rechecks the dataset, target, membership, revisions, active work and reviewed effects in the deletion transaction. Saving a composer or regeneration draft on any branch invalidates the review even if the story revision is unchanged. The result names the parent in `deletedChatId` and every removed branch in `deletedBranchIds`.

<!-- ore:end -->

## Interface and recovery behavior

<!-- ore:fact branches.search -->

- **Branch search** searches saved player input, selected replies and the latest approved revision of each summary on the open branch. Users can include earlier approved revisions. Search uses literal text by default. Match case, Match whole word and Use Regular Expression can be combined. Whole-word matching checks both ends for Unicode letters, marks, numbers and connector punctuation such as underscores. Regex accepts JavaScript pattern syntax and returns matches that contain text. Results show turns first, then summaries by ascending level, in source order within each group. The map locates each occurrence by turn or summary coverage. When several turns share a small area, a range expands to individual turn numbers. The operator's full search result includes the map and the first result offset for each matching turn, including consecutive turns with multiple hits. The compact result omits the map. Earlier summary revisions open read-only. Editing a turn or the latest approved version of a summary uses its existing editor.

<!-- ore:end -->

<!-- ore:fact inspection.requests -->

- **Request inspection** exposes the assembled messages and roles, input estimates, endpoint and effective parameters. **Copy request JSON** copies the entire assembled body. The **Response** tab opens by default on a failed or rejected attempt and shows saved model output, available reasoning, usage and completion details. **Copy debug details** copies diagnostics without model output or reasoning. Story, memory and automatic guidance share the same inspection controls. History distinguishes provider completion from the application result, including rejected output, pending review and guide updates. Memory requests show their level and current turn range when both ends can be located. Automatic retries carry an attempt number when recorded. The operator's request history supplies the same optional details. Missing information stays unspecified. Any two saved request bodies on the branch can be compared, including attempts from different systems. Local reuse adds no model request. Reasoning stays separate from story text, lore scans and summary sources.

<!-- ore:end -->

<!-- ore:fact appearance.headings -->

- **Turn usage** is hidden by default. Chat appearance can show it in turn headings and beside Suggested turn across all chats. The counts follow the selected response or Impersonate suggestion and include provider-reported cache reads, including a reported zero.
- **Speaker names** are shown above messages by default. Chat appearance can hide both character and persona names in the transcript across all chats.

<!-- ore:end -->

<!-- ore:fact connections.keys -->

- **Connections** bind each saved API key to the API base URL where it was entered. Changing the scheme, host, port or base path requires entering a key for that URL or explicitly removing the saved key for a keyless provider. Trailing slashes can be added or removed. Connections keep owner-selected limits distinct from a provider’s reported context window. Reports belong to a specific endpoint and model. The user can override a reported limit. Unset request parameters use provider defaults.

<!-- ore:end -->

[Generation and transport](IMPLEMENTATION.md#generation-and-transport)

<!-- ore:fact connections.plan -->

- **ChatGPT Connection** uses an eligible ChatGPT plan or credits through [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source). ORE shows the usage notice once during initial authorization. Each Connection selects an account and model. ORE sends its own assembled context for each request, independent of the desktop operator and conversations in ChatGPT. Story, memory, Impersonate and guidance follow the same selection rules as other Connections. The operator’s API permission covers plan requests. A plan limit stops work for explicit retry and never triggers a switch to API billing.

<!-- ore:end -->

[Account storage and recovery](docs/DATA.md#chatgpt-authorization)

<!-- ore:fact turns.editing -->

- **Drafts and edits** survive recoverable failures. Each branch shares its composer draft across devices and retains a browser copy for recovery. A delayed pre-Send save must never resurrect submitted text or clear newer typing. The composer can edit a saved turn while preserving its next-turn draft. Esc unfocuses the composer in either mode and keeps the text. Control+Esc on Mac and Alt+Esc on Windows and Linux cancel the turn edit. A concurrent change or variant switch blocks the stale edit. Saving unchanged text preserves imported formatting, message and branch revisions, memory freshness and lore match history. A submitted edit that matches the saved text after trimming boundary blank lines also counts as unchanged. Neither case starts a guidance request. If the message disappears, the unsaved text stays available to copy.
- **Regeneration guidance** is a single shared draft per branch for the latest completed turn. Closing the dialog, editing the story, switching variants, continuing or regenerating keeps the text available across devices, including after failure or cancellation. Clear empties the field without changing the swipe preference. Accepting a new player turn or deleting the latest turn clears the draft permanently, even if a previous turn becomes latest again. Past requests keep their original instructions.
- **Text Undo and Redo** operate on edits in the current field. Rapid adjacent typing or deletion can form one step, including the repeated deletions from holding Backspace or Delete. Pausing or moving the caret starts a new step. Loading another document in the composer starts a fresh history. The composer scrolls just enough to show the restored caret or selection. If a selection is taller than the field, the active end stays visible.

<!-- ore:end -->

<!-- ore:fact guidance.learning -->

- **Automatic guidance** is opt-in per branch. Saving a changed message can ask the chat’s Connection to infer reusable writing preferences from the before/after text and current guide. The guidance request excludes the handwritten Author’s note. In story prompts the handwritten note takes precedence over learned preferences. Utility failure preserves the story edit and previous guide. Pausing guidance preserves its history and excludes it from prompts. Restoration adds a version. Branch copies inherit independent histories.

<!-- ore:end -->

- **Recovery and navigation** preserve unsaved editor work on failure. Confirm before discarding it. A dismissed warning with an unresolved command must leave its recovery action available. Reconnection reconciles reads and keeps unresolved edits available for explicit retry. New story output follows the bottom while the reader is there and preserves their reading position when they scroll back.

<!-- ore:fact appearance.preferences -->

- **Presentation** can change without rewriting saved content. The installed icon follows the theme by default and can be pinned independently. Language, theme, speech highlighting and reasoning preview are presentation preferences.

<!-- ore:end -->

[Localization](docs/LOCALIZATION.md), [Palette](docs/PALETTE.md)

## Data, access and delivery

One local owner controls the installation. Credentials stay on the server except in documented protected exports. Content import and wipe preserve the local owner account and machine preferences. Phone access over the local network is optional. The owner enables it on the desktop and trusts the installation’s certificate on each phone. The phone loads ORE and signs in over HTTPS. Windows x64 is the supported public download. Startup and recovery must preserve established data identity, including when a selected build or database is missing. [Data contract](docs/DATA.md), [LAN admission](IMPLEMENTATION.md#lan-admission), [Release and recovery guide](docs/RELEASES.md)

<!-- ore:fact data.sessions -->

The primary listener grants owner access without a password at a loopback address, including on first launch and with manually configured HTTPS. Remote sign-in and enabling phone access require a password. The desktop owner can replace a forgotten password locally. This signs out remote devices immediately and preserves local sessions.

A browser session expires after 30 days without an authenticated application request. Activity renews the browser cookie and the saved session, including the session check when reopening ORE and the connection to live updates. Live updates and heartbeats sent over an already open stream do not count as activity. After expiry the loopback browser opens a new session automatically. Remote devices must sign in again.

<!-- ore:end -->

[Data wipe](docs/DATA.md#wipe-scope)

### ChatGPT as a local operator

<!-- ore:fact operator.permissions -->

The desktop owner can enable a [local MCP connector](docs/RELEASES.md#chatgpt-desktop-setup) for ChatGPT. It starts off. Enabling it grants read access to all saved content, including provider requests and reasoning. The setup notice explains that ChatGPT sends retrieved content to OpenAI for processing. ORE can run without an open browser. The agent works on saved state and cannot navigate a browser tab or change its own permissions.

Standard access allows creation and editing. Deletion, provider calls, Connection management, application preferences, phone access and data wipe have separate controls. Full access enables every connector permission. ORE applies the choices without a per-command prompt. The API permission allows unlimited calls, including automatic memory work, retries and guidance. With that permission off, turn edits use the existing option to skip guidance. Normal revisions, memory impact checks and command recovery still apply.

`ore_help` separates required permissions from conditions that depend on input or saved state. With an action and its proposed arguments in `check`, it validates the argument shape and reports the grants needed without executing, logging or reserving the command. Execution checks permissions again. A successful permission check gives no guarantee that the target or revision is still valid.

Confirming a summary import or deleting a refusal suffix requires Delete as well as Edit. Closing a repair needs Edit alone. Approving or regenerating requires API access because the next repair can start immediately. When replacing a bookmarked prompt or memory preset, `library_deletion` reports the bookmark move and `delete_record` requires both Settings and Delete. The replacement and the move commit together. A missing Connection bookmark keeps its usual fallback behavior.

<!-- ore:end -->

<!-- ore:fact operator.reads -->

`ore_help` reports current permissions and inputs. The local knowledge base provides English topics and facts for the running version of ORE. Search covers technical content, automatically indexed localized feature names and approved English phrases. Search matches identify material to read. They carry no authority to choose a feature or change saved data.

Before advising on feature choice, setup or troubleshooting, the agent searches the knowledge base in English, whatever language the user speaks. It describes the goal, problem or observed behavior without assuming a solution. If needed, it tries other English wording or relevant feature names. It reads the relevant topics before making recommendations and explains the results in the user's language. Searches of messages, lorebooks and other user data use the original language of the content.

Technical facts remain available independently of guide articles, operator instructions and search phrases. Looking up a topic lists related instructions without loading their contents. Factory definitions describe the shipped version. Saved settings remain authoritative for the current story.

Story and memory reads default to compact pages with selectable fields and turn ranges. Memory starts with selected summaries. Inactive summaries, historical versions, sources and dependencies are available separately. Reading alternative responses leaves the selection intact. Full snapshots remain available on request.

Each action has a structured input schema. ORE rejects identifiers outside the advertised argument positions, even if they agree with the intended target. A single `library` record uses `input.kind` and `input.id`. Large results have separate cursors for recent snapshots on the same connection. Use `ore_read_more` with the returned cursor and next offset. Older cursors expire as the cache fills. A disconnect, import or wipe invalidates them.

<!-- ore:end -->

<!-- ore:fact operator.expected-group -->

In MCP, `chatId` identifies a branch. `list_chats` returns its `id` and the owning chat’s `groupId`. Branch writes and generation commands accept an optional top-level `expectedGroupId` alongside `action`. `ore_help` lists it in `optionalArguments` for supported actions. For commands addressed by generation or memory job ID, ORE checks the branch that owns the saved operation.

ORE checks membership on every guarded call, including retries. A mismatch returns `group_mismatch` before returning a previous result, changing story state or starting provider work. The check does not distinguish branches of the same chat. Omitting the argument preserves the usual command and retry rules.

For `delete_branch`, first read `branch_deletion_impact` with the target branch and revision. It identifies the branch, its latest turn, saved drafts, memory and the surviving branch. Supply its `token` in the deletion input. A different target or changed review, including a new draft on the same story revision, requires another review. The result identifies `deletedBranchId` and `remainingBranchId`. The older `id` and `chatId` result fields still identify the survivor.

<!-- ore:end -->

<!-- ore:fact turns.operator -->

`save_draft` replaces the saved draft at a known `baseRevision` from `draft`. A changed draft blocks replacement. An applied edit returns `applied`, an identical replay of the still-current edit returns `already_saved`, and a superseded editor sequence returns a `superseded` conflict. Each result identifies the saved draft revision. Browser autosave still accepts edits from multiple devices and protects submitted text.

The `edit_turn` receipt includes the accepted revision, whether guidance started and the guidance operation ID when present. A retry of the same edit recovers that decision even after API permission changes. An explicit `skipGuidance` remains part of the command. A new edit uses the current grant and branch settings.

<!-- ore:end -->

<!-- ore:fact library.operator -->

Targeted library edits preserve unrelated fields. Changing a lorebook entry checks that entry’s revision, so work on a different entry can proceed independently. Removing entries, prompt blocks or alternative greetings requires deletion permission even through whole-record replacement.

`patch_record` preserves omitted regeneration instructions and omitted top-level Connection parameters. Each supplied parameter replaces its entire value, including a nested object or array. List parameter names to remove in `input.removeCustomParameters` and omit them from `input.changes.customParameters`. Setting and removing the same name is invalid. `update_record` remains a complete replacement. Alternate greeting search hits include a one-based `position` for editing alongside the zero-based field path.

<!-- ore:end -->

<!-- ore:fact inspection.preview -->

Prompt and lore inspection can preview a draft without changing the branch or contacting a model. Memory measures the saved history. When a budget warning opens Memory, the browser can also show the difference for the pending request while the branch and its input remain unchanged. The operator can preview explicitly supplied text. Unsaved browser input and the local comparison are private to that browser. Historical comparisons use the evidence saved with each attempt, including any limits on retained response text. Only live previews can identify the precise keyword source. Comparisons include reasoning only on request.

<!-- ore:end -->

<!-- ore:fact operator.revocation -->

Revocation blocks new commands immediately. An accepted operation retains its normal lifecycle, including any remaining provider calls. A wait can return for review, completion or timeout. Ending a wait or disconnecting the client leaves the work running. Signing out of the browser does not disable the connector.

`wait_for_operation` distinguishes a finished reply from automatic memory work after that reply. A successful generation can have a separate `followUp` with a job ID and status. Wait on the job ID for its own outcome. A timeout can show `checking` while ORE decides whether to start the job. If an operation ID has several matches, supply its kind and branch ID in the wait input.

<!-- ore:end -->

[Data boundaries](docs/DATA.md#local-operator-access)

## Open decisions and scope

These remain open/future decisions, not tasks or permanent prohibitions: earlier-turn regeneration, product agents/triggers, retrieval and scene detection, character-specific memory permissions, broad provider adaptation, model-facing multimedia, multiplayer, plugins, additional formats/bounded CHARX extraction, persona portraits/current-artwork PNG export, semantic authority for conflicting manual additions, handwritten memory with new coverage, accepting partial/empty generated responses, automatic restoration, future summary schemas/strategies, pruning/backup schedules, HTTPS provisioning, stronger local credential protection, signing/platform qualification, and optional startup at login.

Do not infer acceptance from an old proposal or implement an unresolved policy merely because related code exists. Ask only when the missing decision materially affects behavior, compatibility, preservation or scope. For platform evidence, see [release qualification limits](docs/RELEASES.md#qualification-limits). Synthetic fixtures cannot establish real-model quality or actual phone behavior.
