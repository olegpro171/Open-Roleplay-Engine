# Imports, prompt content and presentation contracts

ORE uses a working character and lorebook model for editing, prompt assembly and interchange. A separate archive retains the selected parsed source for comparison, explicit extraction and recovery. Ordinary exports contain current supported data. The [data contract](DATA.md) covers backups and [the memory contract](CONTEXT.md) covers context selection. The same boundary parsers apply in every interface language.

## Cards, personas and transcript interchange

<!-- ore:fact characters.fields -->

ORE accepts basic V1, V2 and V3 character JSON and PNG files. It selects the first `ccv3` record if present, otherwise the first `chara`, matching keywords case-insensitively in tEXt, zTXt and iTXt. Only the selected record is decoded. A malformed selected record fails without switching versions or merging fields. Different chunk types or encoded payloads under the same keyword produce one warning. A single record of each kind is normal.

V2/V3 use nested `data`. When compatibility copies differ, review lists the conflicting root fields without merging them. A root `character_book` is a reported fallback only when the nested field is absent. Explicit nested null suppresses it. The browser reports an ignored root book only in Compatibility notices. MCP `preview_card` includes the same notice in `diagnostics`. A reference to an external world requires separate import and linking.

Legacy V1 uses root fields. New V1 imports translate case-insensitive `<BOT>` and `<USER>` to `{{char}}` and `{{user}}` in description, personality, scenario, greeting and example dialogue. The angle-bracket aliases stay literal in existing saves and V2/V3 text. ORE never executes arbitrary macros, assets, scripts or remote includes.

Character export writes Character Card V2 JSON with current profile, greetings, examples, instructions, author metadata and any currently linked book. The export retains valid embedded tag strings, attribution, author notes, version and supported descriptive V3 metadata. Nickname, localized creator notes and group-only greetings are inert. Foreign options, local settings, archive data and portraits are excluded. Keep the original file for exact recovery. ORE does not export PNG cards or CHARX packages.

MCP `preview_card` and character `import_card` accept base64 and use the same binary pipeline. Pass the preview digest to reject a changed file. Earlier callers omitting the digest bind it to the submitted bytes. The MCP message bound limits each character PNG or JSON file to 20 MB. The browser accepts up to 100 MB for PNG and 20 MB for JSON. PNG metadata and standalone lorebooks have separate limits of 2 MB and 5 MB. Large MCP responses require `ore_read_more`. For ordinary JSON downloads, see [export review](#bounds-inspection-and-verification).

<!-- ore:end -->

See the [V1 field definitions](https://github.com/malfoyslastname/character-card-spec-v2/blob/main/spec_v1.md#fields), [V2 specification](https://github.com/malfoyslastname/character-card-spec-v2/blob/main/spec_v2.md), [V3 specification](https://github.com/kwaroran/character-card-spec-v3/blob/main/SPEC_V3.md) and [SillyTavern PNG reader](https://github.com/SillyTavern/SillyTavern/blob/591f1ebe607ef8939317be695b4c6235b98ae4fc/src/character-card-parser.js#L50-L74). Any future CHARX import needs separately authorized, bounded extraction of supported fields with an import report.

<!-- ore:fact characters.greetings -->

Primary and alternate greetings resolve names once at chat creation. ORE skips blanks and keeps duplicates in order as variants of one completed opening turn. Missing or null `alternate_greetings` means no alternatives. New imports convert a single string to one alternative with a notice. Mixed arrays and other types fail. The bounds are 1,000 strings of 100,000 characters each. Explicit empty arrays clear the field. Older clients omitting it preserve current edits. Invalid legacy alternatives require correction or clearing before opening a new chat or exporting. Unchanged legacy values exposed in the editor leave prompt revisions intact.

<!-- ore:end -->

Creation/variants commit together; allocate distinct provenance for distinct saved text.

<!-- ore:fact personas.identity -->

Persona imports read SillyTavern backup JSON and basic name/description JSON. An omitted `persona_descriptions` map or a missing description yields empty text. Invalid records reject the batch. Compatible export contains only names and descriptions. Local Title / comment and speech colors never enter compatible exports or prompt text. Title / comment trims, is single-line, at most 200 characters, and empty clears it. Speech colors are opaque six-digit hex normalized to lowercase; null clears and omitted old-client fields preserve. Metadata-only saves do not advance prompt-source revisions or reset lore. Character/Persona names, not display comments, resolve macros and label transcript speakers.

<!-- ore:end -->

<!-- ore:fact transcripts.jsonl -->

JSONL import reads active `mes` and `is_user` in order. System messages and recognized group chat records are rejected. Foreign memories, alternate swipes and compaction flags stay inactive. Pair ordinary exchanges and preserve consecutive same-speaker entries in separate turns with empty opposite parts. Assistant openings and historical user-only turns are complete. A final unmatched user entry is pending and can use the normal retry workflow. The source file stays read-only and stored prose stays literal.

For new-chat preview, match the header’s `character_name` and `user_name` and the active messages’ `name` values (by `is_user`) against saved Character and Persona names. Ignore absent, non-text and blank names and the literal `unused` placeholder in header fields. Compare whole names after trimming, NFC normalization and locale-independent lowercasing. Each role needs one consistent name and exactly one matching library record. Conflicts, duplicate matches and missing matches leave that field empty.

The same preview and limits apply to standalone and branch imports. The browser streams UTF-8 files up to 128,000,000 bytes and bounds lines at 8,000,000 UTF-16 units. The profile allows up to 50,000 active entries, 100,000 UTF-16 units per part and 20,000,000 UTF-16 units of active text. The normalized turn array may take up to 24,998,000 UTF-8 bytes after JSON encoding, leaving room for the destination fields and command ID within the 25,000,000-byte API request limit. Escapes and multibyte characters count toward this separate limit. The server validates normalized whole turns and commits the new destination atomically.

JSONL export uses a SillyTavern solo chat header and UTF-8 message records for the selected branch. It reads the full saved transcript, including archived originals, and emits the selected reply per completed turn, a final saved pending input, and literal stored prose. Blank opposite parts of single-speaker turns are omitted. The resulting message sequence can lose original turn boundaries or completion. For example, a completed user-only turn at the very end imports as pending, and a user-only turn followed by an assistant-only turn can import as a pair. JSONL preserves local picture markers without their files. An imported marker cannot retrieve a picture from another chat or message. Use a full ORE backup for exact turn state, pictures, variants, memory, requests, reasoning and settings. Exports use authenticated, session-bound attachment downloads prepared from one branch revision.

<!-- ore:end -->

The suggested filename uses the branch name with a `.jsonl` extension, retaining Unicode and spaces. The default Main branch exports as `Main.jsonl`. Names are adjusted for portability when they contain unsafe characters, use a Windows device name or exceed 255 UTF-8 bytes with the extension. The download sends an ASCII fallback and a UTF-8 attachment name when extended encoding is needed. [HTTP attachment filename specification](https://www.rfc-editor.org/rfc/rfc6266.html#section-4.3)


## Card instructions

### System and post-history markers

<!-- ore:fact prompts.card-markers -->

**Card system prompt** reads `system_prompt`. **Card post-history instructions** reads `post_history_instructions`. Each marker has its own role, position, enabled state and optional fallback text. At most one enabled marker of each type is supported. The post-history name describes its normal position; the preset can deliberately place it elsewhere.

A nonblank card field replaces that marker's fallback. An absent/blank field, including a missing character, uses its fallback. Empty resolved content contributes no message. Other enabled preset blocks always remain included.

Case-insensitive `{{original}}` in either card field inserts that marker's fallback. `{{user}}` and `{{char}}` resolve once in both sources. The substitution is nonrecursive: fallback text and inserted names cannot execute additional macros; `{{original}}` elsewhere remains literal. Other macros remain literal. No general template engine is enabled.

Factory presets keep their own text blocks active when a card supplies a system prompt. Importing preset JSON creates a new Library identity. Older imports preserve their block order and permissions, including depth injection being off when unspecified. Legacy chats keep inline instructions when editing unrelated settings or deleting a standard preset. Selecting a library prompt explicitly switches the chat to it.

<!-- ore:end -->

[Shipped preset catalog](../src/shared/standard-presets.ts)

### Character depth note

<!-- ore:fact characters.depth -->

Messages exposes **Allow character depth prompt injection**. Injection requires an enabled Messages marker with this option checked. The selected card supplies note text, depth and role from SillyTavern's `extensions.depth_prompt` object. V2/V3 read `data.extensions` and legacy cards use root `extensions`. Missing `prompt` means an empty note, missing depth defaults to 2 and missing role defaults to system. Supported roles are system, user and assistant. Depth is an integer from 0 through 1,000. The note and each instruction field have a 100,000-character limit.

Depth counts outgoing nonblank original history messages, including a pending user message or unsent preview input. Summaries, lore entries and the note itself do not count. Depth 0 follows the newest eligible message; depth 1 precedes it; excessive depth clamps before the oldest included eligible message. An enabled but empty Messages expansion still provides an insertion point. Missing/disabled Messages provides none.

History lore and character notes use the same insertion helper. At a shared insertion point, regular history lore precedes the character note. See [lore placement](#activation-and-placement) for Author’s note anchors. Count all injection framing and content before selecting a recent whole-turn suffix with Summary disabled. Managed mode uses the committed verbatim tail. The assembled input must fit the applicable target and physical limits. ORE never drops a note to make it fit.

Injection creates no stored turn, changes no coverage/cutoff, and never becomes a summary source. Extraction, promotion and repair continue to use their separate prompts. Editing card instructions changes future story input without making existing narrative memories stale. Existing generation/preparation ownership and shared-library revision guards apply.

<!-- ore:end -->

### Editing and preservation

Character editor's **Card instructions** disclosure exposes both instruction fields plus note text/depth/role. Shared contracts keep edited fields optional. Readers use explicit normalized values first, falling back to preserved import metadata for older cards; explicit empty values clear the effective field. No reimport or schema migration is required.

Import materializes working fields separately from the selected source. Export writes the current note to `data.extensions.depth_prompt` and excludes unrelated properties. Omitted older-client writes preserve edited instruction fields. Materializing identical archived values leaves character and chat source revisions intact. Duplication copies instructions through the atomic character command.

<!-- ore:fact characters.malformed -->

On new imports, malformed optional instructions and depth notes produce notices and inactive empty working values. The selected JSON remains available in the archive. Older records with invalid effective fields retain the editor’s explicit repair and clearing actions. A malformed legacy field blocks export and fails before dispatch if an enabled marker consumes it. Disabling its insertion leaves the archived value alone. Failed or uncertain saves retain the draft or frozen command for **Retry same save**. Earlier requests and summaries remain immutable.

<!-- ore:end -->

### Configuration warnings

Use the same field readers and lore destination rules for configuration diagnostics and generation.

<!-- ore:fact prompts.diagnostics -->

A structural check can surface an unavailable marker, a missing injection permission, malformed data or an unusable lore destination without advancing lore state or calling the model. Deliberate omissions remain advisory and saveable. Malformed actively consumed data blocks dispatch. Actual matching and budget exclusions belong to the assembled request.

<!-- ore:end -->

Keep field, fallback and placement attribution available in inspection and outside provider bodies. [Prompt diagnostics](../src/core/prompt-diagnostics.ts)

## Lorebooks

### Records and workflows

<!-- ore:fact lorebooks.selection -->

A book has stable entry IDs. Edits and moves advance its revision. New chats inherit the Character’s default book unless explicitly overridden or set to None. Older chats without a selection use None. Omitting a selection on update or changing Character keeps the current chat selection. Duplicating a Character shares the book. Book copies and imports get fresh IDs regardless of name.

Character import commits the card, book and link together. Missing or null `character_book` skips the book, an empty book is valid and malformed input aborts the import. Foreign embedded books use `<character name>'s lorebook` within 100 characters. The archive keeps the original name. Standalone and ORE books retain their working names. Long titles fit the 100-character limit with a notice.

`preview_lorebook_extraction` reports the saved link or the archived book’s summary, notices and revision. Review notices before `extract_lorebook` creates and links a copy. An existing link is returned unchanged. A library change invalidates the review. Stale writes fail. Retry an uncertain command with its original identity.

Export follows the Character link. None omits the book regardless of chat selection. Unlinking keeps the book. Deletion requires reviewing and clearing or replacing references.

<!-- ore:end -->

<!-- ore:fact lorebooks.interchange -->

Use the same validator for standalone, embedded and extracted books. Accept V2 arrays, V3 `lorebook_v3` envelopes, World Info maps and unambiguous legacy arrays. Reject mixed formats. Entry numbers in notices start at 1 in source order. Missing V3 `extensions` and `use_regex` default to empty objects and literal matching with notices. A wrong type for either field fails validation. Scan limits and token budgets also accept bounded decimal digit strings.

Export current working fields as standalone World Info JSON or an embedded V2 array with numeric SillyTavern extensions. Dense numeric IDs preserve source order and ties. Omit local IDs, revisions, runtime state and archived foreign options. Versioned `extensions.ore` preserves working labels and ORE-only controls. Other applications can ignore or remove them.

In a standard array, non-null `extensions.position` wins. Report conflicts. V2 `after_char` can represent advanced placements, including history. Without the extension, use `before_char` or `after_char`. Missing positions default to after. Bare numeric 0 goes after with a warning, as in SillyTavern. Bare 1 also means after. ORE reads bare numbers 2–4 as World Info positions with a notice and adds the required extension on export. Strings `""`, `"0"` and `"1"` default to after with a separate warning. Numeric 0 in World Info or the extension means before. `in_chat` with extension 4 uses history. An unsupported value such as `"10"` leaves the entry disabled and unplaced, even if a depth is present.

<!-- ore:end -->

The archive preserves the original including omitted fields and external identities. Embedded World Info triggers a conversion notice. Scan and budget digit strings exclude signs, fractions, exponents and whitespace. Imports validate before writing.

Standard books and World Info use different fields for activation and ordering. Reject mixed fields even when the enclosing format is known. For example, treating `enabled: false` as inactive metadata in a World Info map could put disabled lore in a prompt. World Info accepts both regex spellings when they agree.

### Activation and placement

New books use scan depth 4, a 2,048-token cap and recursion off. Absent source settings use those defaults. Export writes the effective settings explicitly.

<!-- ore:fact lorebooks.scan -->

Eligible scan input is original nonblank user/assistant messages in chronological role order, including copied greetings and pending input. Incomplete assistant output, fixed prompts and summaries are excluded. A draft replaces hypothetical input for that preview and is counted once. Archived originals remain eligible. Depth counts messages, not turns; zero scans no originals. Message boundaries are preserved.

Literal keys use NFC normalization and locale-independent Unicode lowercase unless case-sensitive matching is requested. They use substring matching without implicit word boundaries or punctuation-based regex inference. Only the existing one-pass `{{user}}`/`{{char}}` name resolver runs on lore prose and keys. Other macros remain literal with notices. Stored/imported text is not rewritten by activation.

Primary keys use any-match. Selective literal entries require at least one secondary match only when the secondary list is nonempty. Missing or empty lists add no condition. The selective flag is preserved so adding secondary keys later enables the check. Constants bypass keywords, with V3's explicit regex precedence: regex mode ignores constant and standard secondary/exclusion keys. Repeated additional-key directives form separate required groups. Disabled and empty entries never insert. Invalid regex yields a nonmatching entry with a diagnostic; timeout/resource failures fail the attempt before transport.

<!-- ore:end -->

<!-- ore:fact lorebooks.order -->

The Lorebook editor shows the effective insertion order. In Arrange entries, drag within the current page, move one place with the arrows, or enter any final position in the book with Move. Both the arrows and Move can cross page boundaries. Clear search to reorder. A new entry goes last, and a duplicate goes immediately below its source. Save commits these draft changes. Explicit moves update numeric insertion ranks so the order survives export, including World Info maps. Opening the book or saving unrelated fields preserves its existing ranks and tie order.

Admission order is descending priority, constant-first among ties, ascending insertion order, then source order. Final placement order is insertion order then source order. Each admitted entry is a separate message and consumes its fully resolved content, role and framing against the cap. Smaller lower-ranked entries remain eligible after an oversized exclusion. Constants obey the cap. Recursion discovers only from admitted, actually placeable prose; prior admissions remain selected and cycles cannot insert an identity twice. Safety-limit failures are explicit.

<!-- ore:end -->

<!-- ore:fact lorebooks.placement -->

Selecting a book enables eligible insertions without extra lore markers. None disables them. Missing anchors exclude entries before budgeting or recursion, with diagnostics. Explicit decorator fallbacks can choose another enabled anchor.

| Placement | Anchor |
| --- | --- |
| Before/after Character | First/last enabled nonempty character source in preset order |
| Before/after description, after personality/scenario | First included nonblank instance of that field |
| History | Enabled Messages, including empty history |
| Before/after Author’s note | Separate messages in Messages at the note’s depth and role, even without note text |
| Unplaced | Disabled until corrected |

Roles default to system. Entry or decorator roles apply except at Author’s note anchors. At a shared depth, insert history lore, the character depth note, automatic guidance, before-note lore, the handwritten note and after-note lore in that order. Skip absent messages. Preserve order within each group.

Depth counts nonblank outgoing originals. Zero follows the newest, one precedes it and excessive depth clamps before the oldest. Evaluate fields after name substitution and image filtering. Split Character only where lore intervenes, retaining the marker role. Prompt peek shows actual provider order. Chat Settings flags unavailable destinations.

<!-- ore:end -->

Prompt peek uses the Lore color for inserted entries and remembers the disclosure state per browser. Whole stored turns retain their coverage, including whitespace-only parts, which consume no history message or framing. Placement never creates a turn, cuts text, changes the saved cutoff or produces an assistant prefill. Missing Messages never implicitly redirects a depth entry to Character. See [prompt authority](../CONCEPTS.md#prompt-authority) and [card instructions](#card-instructions).

### V3 decorator matrix

<!-- ore:fact lorebooks.decorators -->

Strip directives and adjacent blank lines from prompts. Simple position, depth, role and scan-depth controls become editable fields. Explicit edits replace their chains. Preserve conditional fallbacks. The first valid applicable directive wins except repeated additional-key groups. Export stores remaining control lines in `extensions.ore` outside SillyTavern prose. ORE restores them on import.

Each entry supports up to 256 directive lines. Fix longer legacy entries before export or use. A rejected edit preserves the draft. If recognized ORE controls are damaged on import, review the disabled entry before assigning a placement and enabling it.

| Directive | Behavior |
| --- | --- |
| `activate_only_after`, `activate_only_every` | Count completed original nonblank assistant messages, including a copied greeting. |
| `keep_activate_after_match`, `dont_activate_after_match` | Durable state after two successful prior admissions, following the accepted literal reading of “more than once”. |
| `depth` | Authorized history insertion; negative depths within the numeric safety bound normalize to zero. A valid position takes precedence. |
| `role` | system/user/assistant within an enabled destination. |
| `scan_depth` | Override the book's original-message scan depth. |
| `position` | before_desc/after_desc/personality/scenario at the first eligible active field. Unavailable anchors consider fallback. |
| `ignore_on_max_context` | Bounded preliminary pressure exclusion, then frozen results. |
| `additional_keys` | Repeated required any-match groups; regex follows explicit regex mode. |
| `exclude_keys` | Literal exclusion; ignored in regex mode. |
| `dont_activate`, `activate` | Explicit activation controls. Disabled/empty/destination/cap and reached don't-after-match gates remain binding; activate defeats don't-activate, which otherwise defeats keep. Keep/activate bypass ordinary keyword/count filters. |
| `instruct_depth`, `reverse_depth`, `reverse_instruct_depth`, `instruct_scan_depth` | Inactive in this chat environment; fallbacks remain eligible. |
| `is_greeting`, `is_user_icon`, `disable_ui_prompt` | Inactive: historical greeting indexes, asset selection and card prompt overrides are unavailable. Fallbacks remain eligible. |
| Unknown/invalid directives | Preserve inactive, diagnose, strip from prose and consider fallback. |

<!-- ore:end -->

The upstream prose/type conflict for secondary keys is resolved using its typed array form. Reverse-depth applicability follows the explicit instruction to ignore it in chat. Upstream references to an undefined `after` directive do not add an ORE directive. General V3 macros, nickname behavior and other whole-card features are outside this profile.

### World Info matrix

<!-- ore:fact lorebooks.world-info -->

| Fields | Treatment |
| --- | --- |
| Keys, secondary keys, content, constant, selective, disable, order, priority | Map to working fields. Names and comments stay out of prompts. |
| Numeric positions 0–4 | Before Character, after Character, before Author’s note, after Author’s note, history. Missing position defaults to after Character. |
| History depth and role | Integer 0–1,000, default 4. A null array `extensions.depth` uses 4. A direct World Info `depth: null` is invalid. Roles 0–2 or system, user, assistant. Default system. Ignore history roles elsewhere. |
| Unsupported placement or invalid history control | Warn and disable as `unplaced`. Choose a placement before enabling. SillyTavern gets a disabled after-character placeholder. ORE field anchors also map to after-character. |
| Case and scan | World Info uses `caseSensitive` and `scanDepth`. Arrays use `extensions.scan_depth` and prefer `extensions.case_sensitive` on conflicts. |
| Probability, groups, whole words, timers, vectorization, recursion overrides and other selective logic | Keep the enabled state. Warn when simplified matching can change activation. |
| Unknown data | Archive inactive. Report significant settings. |

SillyTavern recognizes slash-delimited patterns and can write `use_regex: true` even for ordinary keys. In a recognizable World Info conversion, ORE uses literal mode for constants, missing keys or lists containing ordinary keys and reports the decision. A mixed list cannot reproduce per-key regex behavior in one ORE entry. Review secondary conditions, ordering and budgets in the target application. SillyTavern can apply its own global scan, recursion and budget settings.

<!-- ore:end -->

Import notices group changes by field and source position. Recognized neutral controls, inapplicable options and harmless editor bookkeeping may be omitted. Later inspection uses current working settings and never reactivates archived metadata. See [entry classification](../src/core/lorebook-compatibility.ts), [SillyTavern positions](https://github.com/SillyTavern/SillyTavern/blob/591f1ebe607ef8939317be695b4c6235b98ae4fc/public/scripts/world-info.js#L865-L874), [embedded book conversion](https://github.com/SillyTavern/SillyTavern/blob/591f1ebe607ef8939317be695b4c6235b98ae4fc/public/scripts/world-info.js#L5860-L5915) and [World Info conversion](https://github.com/SillyTavern/SillyTavern/blob/591f1ebe607ef8939317be695b4c6235b98ae4fc/src/endpoints/characters.js#L671-L727).

### Budgets and operation state

<!-- ore:fact lorebooks.budget -->

ORE resolves lore from the complete original scan input before context planning. The first tentative request uses the current committed managed representation. Pressure means input above the active input limit, or completed history being excluded to fit in recent-history mode. Maximum compression uses physical input capacity. Cache-first can lower that capacity with its own input limit. Fit input target uses the smaller of the chat target and physical input capacity. Under pressure, `ignore_on_max_context` entries become ineligible and admission/recursion recomputes once from the same original input. Freeze that second result; otherwise freeze the first.

Generation and preparation persist the frozen resolution with their operation. Required-input checks, exact saved reuse and commit-time savings use it explicitly. Reassembly can remeasure placement and framing while keeping lore matched against the original request view. Admitted lore is required input. If a retained field placement can no longer be filled, a fresh preparation or repair resolves the current layout. If lore plus other required input cannot fit, fail and let the user change settings or content. Summary-off budgets lore before selecting a contiguous newest suffix of whole turns.

<!-- ore:end -->

Summary-enabled preparation follows the forward batching and tail rules in the [memory contract](CONTEXT.md).

<!-- ore:fact lorebooks.state -->

Live lore never enters extraction, promotion or repair model requests. Editing it changes future story input/budgets without invalidating summaries or rewriting historical requests.

Only a successful story reply commits admitted-entry match state, atomically with the response. Previews/plans/preparation, failures, cancellation, interruption and duplicate commands cannot advance it. Each branch/book retains independent state across switches. Semantic entry/settings edits advance affected entry activation revisions and clear their state immediately, including when later reverted; renames/human comments preserve it. Original transcript edits/deletion and selected character/persona/name changes reset the chat epoch. Prompt/Connection/target changes, Clear memory and summary edits preserve past-match state. No historical paid requests are replayed to manufacture matches.

<!-- ore:end -->

Async commits recheck operation ownership, book revision/selection and captured epoch/state. Shared edits are blocked during response/preparation work and affected chats advance revisions. Late cancelled/superseded results cannot commit. Explicit repair regeneration captures current lore for the new attempt; approval continuing an untouched repair preserves its existing operation context. Shutdown cancels preflight work before it can create a new job. Restart marks interrupted paid work and never repeats it automatically.

An unfinished operation retaining an old lore-control resolution cannot assemble a new request with it. Regenerate the repair or start preparation again to capture current destinations; approved progress and historical request inspection remain available. No paid work repeats automatically.

### Bounds, inspection and verification

Reject inputs and resolutions that exceed a work bound before dispatch. Preserve source text without silent truncation. Isolate regex execution, bound its queue and terminate workers on timeout or cancellation so later requests can proceed. [Lorebook bounds](../src/shared/lorebook.ts), [Resolution](../src/core/lorebook.ts), [Regex workers](../src/server/lore-regex.ts)

<!-- ore:fact lorebooks.inspection -->

Import groups notices and reports omitted details. The editor and `list_lorebook_entries` show disabled entries and placement. Inspect paged outcomes in Prompt peek. Routine refreshes omit books, state and historical details. Select a request for immutable details. Draft previews guard against stale completion. Keep credentials out of inspection and provenance out of provider messages.

`export_record` returns JSON. With `input: {"review":true}` for a character or book, review omissions, approximations and size warnings in `{format, diagnostics, value}`. Save only `value`. The browser downloads the reviewed snapshot including the then-current linked book. Review distinguishes included embedded tags from local assignments, labels and colors that stay in ORE.

Literal key edits split on commas and newlines, trimming blanks. Regex uses one pattern per line. Existing key boundaries survive until edited.

<!-- ore:end -->

## Pinned messages

<!-- ore:fact pins.placement -->

The Pinned messages marker expands to a single message, with the marker’s configured role (system by default). A fixed English introduction precedes excerpts ordered by the ordinal of the source turn in the branch. Each excerpt has a turn heading and separate User and Assistant labels for nonblank parts. Apply the same display-image filtering as for Messages, preserving the remaining prose literally. Prompt Peek lists the included source turn numbers.

The block is separate from the Messages expansion and does not affect depth offsets. Lore scans the original transcript using its usual depth. The latest regeneration target is pending in the request-local view and cannot contribute its saved reply through a pin. New, factory and restored templates place the marker between Summary and Messages. Saved or imported layouts keep their existing markers and roles.

<!-- ore:end -->

## Chat Author's notes

<!-- ore:fact author-note.settings -->

Each branch owns an independent note, separate from character cards and reusable presets. Open **Guidance** from **Chat details** to edit **Author’s note**, its depth and its message role. New and older chats without a saved note start with empty text, depth 0 and System role. Existing saved depth values are preserved. Text is limited to 100,000 characters; depth is an integer from 0 through 1,000. System, User and Assistant roles are supported. Only valid depths save; leaving an invalid depth field restores its last valid value. The role menu stays inside the modal; Escape closes an open menu before closing the popup.

<!-- ore:end -->

### Placement and input

<!-- ore:fact author-note.marker -->

An enabled Messages marker supplies the insertion boundary even with empty history. Missing or disabled Messages omits the note and produces a warning for unavailable content. Character depth permission does not govern this chat-owned note. Empty or whitespace-only text omits the note itself. Its depth and role still apply to before-note and after-note lore, defaulting to depth 0 and system when no settings exist.

<!-- ore:end -->

<!-- ore:fact guidance.placement -->

Enabled Automatic guidance uses the Author’s note placement and role inside Messages for character replies and Impersonate. It enters as a separate writing-preferences message before any before-note lore and the handwritten note. It tells the model to give handwritten direction precedence. Display-image filtering applies to both. Guidance retains literal wording without expanding name macros. The learning request uses the chat Connection and applies display-image filtering to the before, after and current-guide fields before JSON encoding.

<!-- ore:end -->

<!-- ore:fact author-note.depth -->

For the Author’s note, depth 0 follows the newest eligible outgoing history message, depth 1 precedes it and depth 2 precedes the last two. Count only nonblank original outgoing history messages, including pending user input or unsent preview input. Excessive depth clamps before the oldest eligible included message. At a shared boundary, regular history lore and character notes precede the [Author’s note group](#activation-and-placement). Depth 0 remains inside Messages, before blocks following that marker. No final-prompt placement is implemented.

<!-- ore:end -->

<!-- ore:fact generation.regenerate -->

Regenerate uses the current edited player input in Messages. Earlier responses may predate edits to that input. With **Include previous swipes** enabled in **Regenerate…**, after all history-depth injections, including the Author’s note, it appends one user-role action before the next preset block. This action lists every saved response variant in swipe order, including the selected version and duplicate texts. It uses each variant’s current edited text, filters display images, skips blank results, and numbers the remaining responses from 1. Stored story macros stay literal. Failed partial output and reasoning never enter the list.

The selected prompt preset’s **Regenerate** fields control the text before and after the list and the optional guidance section. With swipe inclusion disabled, both swipe-framing fields and all earlier replies are omitted. Only the guidance section can add an action message. Right-arrow regeneration always omits the action message. With inclusion enabled, if every saved reply filters to blank, the action starts with **After previous responses**. Nonblank player guidance enables **With player guidance**. In that field, `{{guidance}}`, `{{user}}` and `{{char}}` expand in a single case-insensitive pass. The other fields use the usual name macros. Omitted, blank or image-only fields use their built-in defaults. ORE prompt JSON preserves custom fields. Missing or disabled Messages omits the entire action for an ordinary completed turn. The attempt remains inspectable in the retained request. Lore, summaries, pins, JSONL export and later sends continue to use their normal story sources.

<!-- ore:end -->

<!-- ore:fact generation.instructions -->

Continue adds a user-role instruction in the ordinary next-input position inside Messages. Edit **Continuation instruction** in the selected prompt preset. Omitted text, blank text or text that becomes empty after display-image filtering uses the built-in instruction. Custom text uses the usual one-pass name macros and is preserved in ORE prompt JSON. Depth placements treat the instruction as the newest history message and later preset blocks retain their order. Prompt Peek and the saved request show the resolved text. Lore scans, summary sources, pins and JSONL export use the real transcript. Once the addition is saved, those readers see the combined assistant reply.

**Opening scene instruction** uses the same placement, macro handling, filtering and fallback rules. It requires an enabled Messages marker. The instruction appears in Prompt Peek for an empty chat with no draft and in the saved opening request. It is excluded from the transcript, lore scans, summary sources, pins and JSONL exports. During greeting regeneration the opening instruction keeps its normal position, and the regeneration action lists the saved greetings after depth injections when swipe inclusion is enabled. Retrying a pending first response uses the original input or opening instruction alone.

<!-- ore:end -->

<!-- ore:fact author-note.input -->

The existing one-pass `{{user}}` and `{{char}}` replacements apply, with the same fallback names and model-text normalization as other prompt text. `{{original}}` has no special meaning here. Full message framing and note text count in generation, previews and context planning. With Summary disabled, reserve the note before choosing the newest contiguous suffix of whole turns. Never discard it to fit a budget.

The note is prompt content in Prompt peek and retained request inspection. It creates no transcript turn, does not change managed coverage, and is excluded from extraction/promotion/repair inputs. Editing it leaves summaries and old requests intact, and never starts automatic preparation merely because it was edited. Normal Send/post-response preparation rules use the complete resulting input.

<!-- ore:end -->

### Saving and recovery

<!-- ore:fact author-note.saving -->

Valid edits save immediately without a Save button. Closing with ×, Escape or outside the popup retains changes and does not cancel an accepted save. Response and memory work disable editing; the server checks the owning branch’s operation state and revision on write. Work on other branches remains independent.

Rapid edits serialize. Competing writes reconcile only the locally edited fields. A successful save updates only the note and chat revision. Sending, response retry and regeneration wait for unresolved note changes. Ordinary saves show no transient status; after one second a delay notice appears. Requests time out after 15 seconds, release the pending request state, retain the edits and expose Retry. Recovery remains available in Story after closing the popup. Retry reads the server first, so a committed write with a lost acknowledgement can unlock sending without another mutation. A queued revert remains pending after an uncertain write, even when its text equals the older acknowledged value; reconciliation must establish the actual server state first. Memory cancellation remains available while a note needs recovery.

<!-- ore:end -->

Explicit unsaved field changes, including reversions, are stored synchronously in browser storage under separate dataset-epoch/branch keys. Reload restores locally edited fields over current saved state and resumes ordinary autosave when editing is permitted. These recovery copies are browser/device-local and subject to browser storage availability. A storage failure asks the user to keep the page open or copy the note until saving succeeds. Server-confirmed notes are durable and part of ordinary chat backups; older records/settings writes without a note remain compatible without a migration or backfill. Switching chats never applies a delayed response or draft to the newly selected chat. An acknowledged note retires any superseded transcript request together with its loading state, so future refreshes and response completion remain available.

## Local character tags

<!-- ore:fact tags.catalog -->

Tags are an owner-wide catalog independent of embedded card tags. Identity is trimmed NFC plus locale-independent Unicode lowercase; preserve internal spaces, punctuation, accents/width differences. Existing catalog spelling wins on import, otherwise first source spelling wins. Case-only renames are allowed; collisions fail rather than merge. Stable IDs survive rename; deleting a tag removes assignments after usage confirmation, not characters. Character deletion retains unused catalog entries.

Embedded analysis uses authoritative nested V2/V3 data, otherwise legacy root arrays. Malformed metadata stays in the archive with notices. Export includes valid embedded strings in their original order and spelling even when the import skipped local tag assignments. A comma inside a tag is part of one name. Review defaults to All in the UI. Omitted API policy means None. All creates every eligible missing tag atomically, Existing assigns only reviewed catalog matches and None assigns nothing. Overlong candidates block All without truncation. Applying reviewed tags on an existing character adds assignments and preserves unsaved character text. Duplication copies assignments using the shared catalog. Local organization leaves embedded export tags, model input, memory and lore unchanged.

<!-- ore:end -->

Character/book/link/new tags/assignments/pictures/command receipt save together after reviewed library revision and idle checks. Catalog changes require renewed review. Uncertain acknowledgements retain frozen source/policy/ID for exact explicit retry; no automatic resend. Legacy fingerprints remain readable: omitted/explicit None are equivalent, pre-tags fingerprints replay only None, and absent old reports mean unavailable. Revision is a precondition, not part of the payload fingerprint. Replay after deletion returns its recorded result without recreating data.

Local tag filters use all selected identities. Renaming a tag preserves its selection. A catalog change can advance an open Character editor’s baseline only when every other dependency still matches. Organization-only changes preserve prompt-source revisions. [Tag normalization and limits](../src/shared/tags.ts)

## Character pictures

<!-- ore:fact pictures.portrait -->

Pictures are separate immutable originals/previews with independent Character crop/thumbnail associations; duplication can share original bytes but cannot couple crop edits. No Persona picture/background/remote-asset system is implemented. Cropped portraits appear in Character/Chats libraries, Character selectors and chat sidebars. Library placeholders are independent of the chat portrait visibility setting. Clicking a chat portrait opens the authenticated original with centered fit and Close/Escape/background dismissal.

Manual PNG/JPEG/WebP replacement validates before replacing the recoverable editor draft. Crop uses normalized oriented geometry v1, integer-rounded square pixels and 1×–4× zoom. Apply accepts a draft, Cancel/Escape restores it, and editor Save commits text, tags and picture together. Saving a crop for the reviewed saved picture sends its version key and crop so the server can use the stored original. Cached original bytes support recovery after concurrent replacement within the standalone replacement limit. Stale saves retain local image and crop while explicitly adopting saved text and tags. Exact uncertain-save retries freeze the whole command. Closing or reloading discards picture drafts.

<!-- ore:end -->

Image-bearing PNG card import validates metadata before art, defaults to centered crop, and blocks the UI commit if art is invalid. No Import without picture UI exists; legacy explicit API modes/receipts remain compatible. Bound metadata extraction/hash and receipt lookup precede strict decode so historical successful receipts remain replayable after stricter decoder changes or deletion. A legacy receipt never attaches newly supplied art. New fingerprints include original digest and effective picture policy, excluding derived encoding versions.

The browser sends the selected card as a binary request for review and again on confirmation. The server verifies the reviewed file digest. One binary card request or saved-picture recrop can run at a time. An incomplete upload releases the slot without saving. Exact retries reuse the command identity. Fresh commits check the library revision. Legacy base64 HTTP commands retain their original limits.

Pinned sharp validates signature/decoder, applies EXIF orientation, converts sRGB and produces alpha-preserving PNG previews/thumbnails from original pixels. Originals remain exact bytes privately. WebP uses frame zero; APNG uses the IDAT first frame and rejects containers whose default is outside the animation. At most 256 frames are accepted. Renditions strip metadata. Low resolution is a hint, not rejection.

Source, decoded metadata, stored character JSON, picture upload and derived raster limits are distinct. Backup reconstruction must accept the full storage range of a valid imported card. [Card limits](../src/shared/character-card-limits.ts), [Picture contract](../src/shared/pictures.ts), [Picture decoding](../src/server/picture-worker.ts)

Each native task uses one libvips thread, no sharp cache, 256 MiB V8 heap; native memory is not capped by that heap. Cancellation/timeout kills the child and frees its slot only on exit. Preview disconnect cancels work; submitted saves may finish and need receipt reconciliation. Process decoding outside write transactions. Check picture/library/global-idle preconditions at commit and clean only proven unreferenced assets. Picture-only saves advance picture/cache metadata without changing prompt sources, lore or historical input. Auth precedes resource existence/304; versioned raster resources use private revalidation/ETags and nosniff, originals no-store/safe attachment names. No public upload directory or filesystem URL is created.

## Saved message pictures

<!-- ore:fact pictures.turns -->

Drop PNG, JPEG or WebP files on a saved player message or selected response, or choose **Attach picture to input** or **Attach picture to response** under **More turn actions**. ORE appends pictures in file order as separate Markdown paragraphs and saves the batch immediately. The composer draft stays separate. Pending responses, live output and unsent drafts are ineligible. A batch fails together if a file is invalid, the message would exceed its limit, or Markdown such as an open code fence would prevent an image from rendering.

Edit the message to move an `![](ore-image:<key>)` marker or remove it. Each key belongs to that player message or response variant. Only rendered Markdown images count. Removing the last occurrence in that message releases its reference. A copied branch or continued reply inherits its own references. Regeneration keeps earlier variants and their pictures. Deletion releases the affected references and ORE deletes the stored original and preview once no message, variant or Character uses them. Pasting a key into another message cannot attach the file.

The transcript displays a proportional preview. The ordinary Markdown image exclusion and source revision rules apply. Attaching pictures makes no provider call. An edit that only changes local pictures and leaves the filtered prose unchanged skips Automatic guidance. Use a full backup to transfer the images.

MCP `list_turn_pictures` returns keys for all saved variants and player input. Read an authenticated PNG preview with `turn_picture` and the key, supplying `input.variantId` for a reply. Use `attach_turn_pictures` with Edit permission, the branch and part revisions, selected variant ID or null for player input, a fresh request ID and ordered base64 files. The operator accepts up to 20 MB combined per command. Check `request_status` after a lost reply and reuse the exact command for a retry. Use `edit_turn` to reposition or remove markers. Removing a saved picture also requires Delete permission. The drop highlight and file picker are browser controls.

<!-- ore:end -->

[Upload bounds](../src/shared/turn-pictures.ts) and [image processing limits](../src/shared/pictures.ts) apply before saving. The server checks the batch against the captured branch, message and selected variant again after decoding. It commits the text, owner links, immutable assets and command receipt together. Only the exact message owner can resolve a local key. Arbitrary relative image URLs stay blocked.

## Markdown and speech

<!-- ore:fact appearance.markdown -->

Story uses one Markdown renderer for greetings, user input, assistant responses, selected response versions and streamed/failed/cancelled partial text. Emphasis, strong emphasis, headings, ordered/unordered lists, blockquotes, inline/fenced code and the GitHub-flavored table, strikethrough and task-list extensions are supported. Soft line breaks remain visible. Paragraphs stay separate during streaming and after completion. Code and tables scroll horizontally inside the conversation when needed. The generation caret and paragraph layout are local browser presentation outside MCP's scope.

Editors and persistence keep the original source. Speech/prose styling is a display transformation; Markdown images additionally have the model-input exclusion described below. Lore scanning retains the original transcript, and saved historical requests stay immutable. Existing records need no migration. Raw HTML is displayed literally and never executed. Links accept HTTP(S), mailto and same-page fragments, with external destinations opening in a separate tab without opener/referrer access. Relative and unsafe schemes are inert. Markdown images with absolute HTTP(S) destinations load inline, including empty-alt and reference-style images. They load lazily, fit the message width without changing aspect ratio, and send no referrer. Blocked schemes, relative URLs and failed loads display `[Image: alt text]` (or the localized generic image label). Raw HTML images remain literal text. Remote resources load directly in the browser without a server proxy or saved copy. [Saved message pictures](#saved-message-pictures) use a separate authenticated local source. Their continued availability and browser mixed-content restrictions still apply. Turn-size observation keeps the latest reply in view when an image finishes loading, while retaining an earlier reading position.

<!-- ore:end -->

### Images and model input

<!-- ore:fact prompts.images -->

Before assembling future model requests, the shared core parser removes rendered Markdown images, their alt text and destinations. Image-only links and definitions used only by images are also removed; definitions shared with ordinary text links stay available to those links. Escaped syntax, code examples and raw HTML remain literal prose. Surrounding source Markdown is preserved without serialization. Editors, stored greetings, alternate replies, exports and backups retain the original image syntax. An image-only part contributes no outgoing message, but its turn retains its identity, completion, coverage and compaction membership.

The same filtering applies to resolved prompt/card/persona/lore text and memory, and to summary extraction, promotion, earlier context and repair before JSON encoding. Token budgets measure the filtered outgoing input. First-layer requests retain original source baselines as local provenance outside the provider body, so repairs still compare the actual saved source revisions. Saved summaries and historical requests are never rewritten; legacy summaries can still contain prose previously derived from images. Image edits retain ordinary source-revision/staleness rules.

<!-- ore:end -->

### Quoted speech

<!-- ore:fact appearance.speech -->

Balanced `"…"`, `“…”`, `«…»` and `„…“` spans are bold and use the selected speech color, including the quotation marks. Nested pairs are included in the outer span. Straight and curly single quotes never start or end a quotation, including leading apostrophes such as `'em`. This recognizes quoted text, including quotations that are not literally spoken dialogue; it does not infer narrative meaning. Unclosed streamed quotations remain ordinary text until their closing mark arrives.

Speech styling covers complete detected spans, including em dashes (`—`) inside quotations and opening/resuming dialogue dashes. Dashes separating speech from recognized author clauses remain plain because they fall outside those spans.

Detection runs on inline prose after Markdown parsing. A quotation may cross emphasis, strong emphasis or link-label boundaries. Code, images, raw HTML and other non-prose nodes form barriers; code contents and link destinations are never restyled. Parsing is local to an inline block, so a quotation does not extend across blank paragraphs, table cells or unrelated list items.

The Story composer highlights dialogue in the editable source. The native text field owns scrolling and selection in both drafts and turn edits. Selected text uses the system selection colors. Where the browser cannot highlight ranges directly in a textarea, the focused field temporarily shows plain text while a range is selected so the selection and surrounding lines move together. Dialogue colors return when the selection collapses or focus leaves the field. Highlighting pauses during input method composition and in forced colors mode.

These are local display changes. The MCP operator can inspect and change saved appearance settings within its permissions, but cannot inspect or move a browser's selection or scroll position.

<!-- ore:end -->

### Optional Russian dialogue

`russian-dialogue.ts` is independent of the quotation detector. Its deliberately limited heuristic:

1. Requires an em dash followed by horizontal whitespace at the start of a line, allowing indentation and nonbreaking spaces. An em dash inside ordinary narration does not activate dialogue mode.
2. Uses the opening dash to identify speech. Spaced em dashes inside balanced quotations do not divide its detected coverage; the opening dash and internal dashes receive speech styling.
3. Checks at most twelve words of the first clause after a separating dash, stopping at sentence punctuation, a colon or a quotation. An explicit vocabulary recognizes common attribution/action verbs, including inflected `передразнила`, `буркнула`, `пробормотали` and present-tense `отвечает`. A later sentence or quoted phrase cannot supply an attribution for an earlier spoken aside.
4. After a speech punctuation boundary, also recognizes third-person action or body-language clauses such as `она отшатнулась` or `у Аири голос сорвался`. A sentence ending, including one inside a balanced quotation, also supports specific first-person actions, interrupted-utterance descriptions such as `я не закончила фразу`, and short narrative beats such as `Пауза.` or `И всё.`. First- and second-person cues such as `у меня голос сорвался` or `руки у тебя дрожали` keep those asides out of the third-person fallback.
5. A complete pair of em dashes can mark an interruption without a known attribution. After a spoken comma, an author sentence ending in a period needs an action cue in its opening clause, such as `за спиной щёлкнул замок`, `Мира перебирает ключи` or the first-person gesture `я закатил глаза`. Conditional and correlative continuations such as `если холодно, — прикрой окно` and `там, где пусто, — там и чисто` restrict this inference.
6. Resumes speech at a following spaced dash when the author clause ends with a comma, colon or sentence punctuation. An earlier dash within an unfinished author sentence can be skipped when the opening clause supplies evidence of narration. The resuming dash receives speech styling. The separator and preceding whitespace stay plain along with the author clause, including subsequent narrative sentences.
7. Resets at each line. A line containing code or another non-prose barrier is left to quotation-only detection.

This is a bounded word-pattern heuristic, not a Russian grammar parser. Unfamiliar attributions, unusual punctuation or narration resembling speech can produce missed/incorrect boundaries. Body-language clauses need a recognized subject/past-tense predicate; line-wrapped em-dash dialogue is not inferred across separate lines. No model or language service is used.

Set `defaultSpeechOptions.russianDialogue` to `false` in `src/web/ui/text/ChatMarkdown.tsx` to disable this detector while retaining quotes. The component also accepts independent `speech` options for tests/future controls. The combiner in `direct-speech.ts` is the only integration point for removing the Russian module. Each Character and Persona editor has a **Speech color** selector. Story uses the selected character’s color for assistant speech and the selected persona’s color for user speech, including greetings, response versions and streamed/terminal partial text. Cards start at **Not set**. **Set color** enables an override; **Clear color** removes it when the card is saved. Unset cards and missing selections use the matching default from **Application Settings → Chats & presets → Chat appearance**, initially following the [theme’s speech defaults](PALETTE.md#approval-and-lock). Explicit card colors take precedence over app defaults. Changing a saved color updates existing chat presentation. The renderer sets `--direct-speech-color` separately on each Markdown container; detection remains unchanged.

Colors are optional local library metadata (`speechColor`, opaque six-digit hex; null in a save command clears the saved value), stored in the existing JSON records without a migration or rewrite of older data. Omitted values preserve saved colors in older-client/internal updates. Color-only saves advance the library cache revision while preserving prompt-bearing record revisions, chat revisions, memory, lore and historical requests. Colors never enter prompt sources or compatible character/persona exports. Duplication and application backups retain them. Unsaved colors follow the ordinary editor close, failed-save and conflict handling. Application defaults can follow the active theme (null) or use a saved color override. Existing saved colors are preserved; the theme-color actions in Chat appearance explicitly clear app overrides. Character/Persona overrides still take precedence. Application defaults are saved together with a revision check in a private `<database>.appearance.json` sidecar. They update other open windows through existing change notifications, survive restarts and content import/wipe, and are excluded from content backups. Failed writes preserve the prior configuration; malformed files report an error instead of silently resetting defaults. If loading appearance fails, Story remains available with a visible error and Retry, using the last successfully loaded appearance or factory defaults on first load. The appearance editor saves valid changes immediately, retains failed choices with Retry, and automatically reconciles competing revisions without overwriting unrelated fields. App-default color pickers save on valid hex, HSL or palette changes and close without undo; library pickers keep Apply/Cancel.

<!-- ore:fact appearance.scale -->

Text scale applies to both chat prose and the composer, independently of controls/source editors. Appearance/theme/default-color persistence is owned by settings, not transcript revision. Raw imported/model content remains untrusted regardless of display formatting.

<!-- ore:end -->

## Verification boundaries

Extend existing card/lore/tag/picture/inline-image/author-note suites with temporary real SQLite and mock transport. Check exact outgoing input, preserved inactive metadata, bounds, no-op/isolation, stale writes, rollback, legacy receipts and cancellation/restart. UI layout changes need desktop/phone-sized checks in all shipped themes. Structural round trips and regex/formatting heuristics do not establish external-engine equivalence, semantic relevance, universal speech detection or real-device behavior.
