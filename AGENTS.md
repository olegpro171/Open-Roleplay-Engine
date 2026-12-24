# AGENTS.md

## Purpose and working agreement

**ORE** is a personal LLM frontend focused on story writing. It supports model Connections, prompt composition, persistent chats, and dependable context management. Predictable behavior, inspectable model input, and control over summaries take priority over feature breadth. The GitHub repository is `olegpro171/Open-Roleplay-Engine`.

The user directs product decisions and manually tests features; they do not routinely review the code. **The implementing agent owns code quality, regression prevention, data safety, and technical verification.** Manual acceptance testing complements those responsibilities; it does not replace them. Deliver maintainable, complete changes and report verification honestly.

Before creating a merge commit, discuss its proposed message with the user and wait for agreement on the wording. If the user has already supplied the exact message, use it.

## Scope and sources of truth

Discussion and review stay at the design stage until implementation is requested. Follow the user's latest explicit decisions. Resolve routine technical choices independently. Ask when a missing decision affects product behavior, data preservation, compatibility or scope, using a concrete roleplay example where helpful. A prior suggestion, test or existing implementation alone cannot settle product policy. Obtain agreement before introducing a dependency, framework, service or broader feature. Marinara Engine is independent. Modifying it or importing its code, data or credentials requires a request. Inspect the license before proposing reuse.

Use the sections relevant to the task:

| Question | Primary reference |
| --- | --- |
| What behavior has the user accepted? | [Product contract](CONCEPTS.md), including [open decisions](CONCEPTS.md#open-decisions-and-scope). Consult before design, documentation or implementation. |
| Where does the change belong? | [Architecture and module map](IMPLEMENTATION.md#module-map). Before planning or implementing, read the affected architecture sections, including [generation and provider transport](IMPLEMENTATION.md#generation-and-transport) for Connections. |
| How do memory selection, budgeting and repair work? | [Memory contract](docs/CONTEXT.md) |
| What may enter a prompt or round-trip through an import? | [Compatibility contract](docs/COMPATIBILITY.md) |
| How do backups, credentials and protected files work? | [Data contract](docs/DATA.md) |
| How do I install, develop or qualify a release? | Start with the [contributor README](README.md), [development commands](IMPLEMENTATION.md#development-commands), and [npm scripts and supported runtime](package.json). For installation, packaging, and recovery use the [release guide](docs/RELEASES.md), including the [minimum launcher check before qualification](docs/RELEASES.md#windows-launcher-version-management). |
| How do I run the synthetic Python visualizer? | Follow the isolated [compaction lab workflow](experiments/compaction/README.md). |

## Before editing

1. Inspect the working tree and applicable instructions. Preserve existing changes, including edits in files the task touches.
2. Trace the workflow through callers, shared contracts, persistence and tests. Identify the owning module and sibling paths that enforce the same rule.
3. State the risk and how you will check it. For nontrivial changes, include the user-visible outcome, affected modules and how saved or asynchronous work recovers.
4. For a bug, establish the failing scenario and explain the broken invariant before editing. Reproduce it with a regression test when feasible. Distinguish confirmed evidence from hypotheses when reproduction is blocked.

### Git branches and releases

- Check the current Git branch before editing and again before committing. Do development work on `develop` or a task branch based on `develop`. If the checkout is on `main` or `staging`, move to an appropriate development checkout before editing. Preserve existing edits and unpublished commits. Use a separate checkout if switching would disturb them, and surface any unpublished `main` commits that the task needs before proceeding.
- Reserve `staging` for release candidates and `main` for stable releases. Never create development commits on either branch. Before pushing, verify the destination ref and the exact commit being sent. Update `main` only through the [release promotion workflow](docs/RELEASES.md#automated-windows-releases), by fast-forwarding to the exact staging commit that passed qualification.

## Implementation and data safety

- Before recreating behavior the platform or an existing project control provides, try the built-in behavior against the reported case. Add custom logic only for a specific requirement the built-in approach cannot meet. If a fix needs another workaround, revisit that choice first.
- Fix the rule in its owning module across equivalent inputs and workflows. Reuse shared schemas, request assembly and token measurement. Special cases need a domain or compatibility reason. Preserve user input on validation failure.
- Use readable control flow, names and explicit states. Keep TypeScript strict. Narrow or validate uncertain values with Zod or the established boundary parser. Explain any necessary local type exception. Update producers and consumers together.
- Keep refactoring distinguishable from behavior changes. Extract helpers for a distinct responsibility or shared policy. Explain non-obvious invariants, remove obsolete paths, and keep required paths free of placeholders and test-only branches. Update the lockfile for authorized dependency changes.
- Keep long-chat reads and rendering bounded where possible. Measure performance claims with representative synthetic data while preserving history and integrity checks.
- Use versioned migrations and test both fresh creation and upgrade from a populated older database. Preserve identities, revisions, corrections, selections and retained historical requests. Applied migrations stay immutable.
- Enforce branch operation ownership and pending-turn limits on the server. Chat-wide settings and shared library mutations must check all affected branches. Perform provider work outside SQLite transactions. Recheck ownership and captured revisions inside the short transaction that commits coupled changes.
- Distinguish cancellation, observer disconnect, provider failure and restart. Reject late results, reconcile on reconnect and release resources on every exit path. Preserve completed steps. Explicit retries must be safe after an uncertain acknowledgement. Preserve retained request bodies, estimates, source revisions and endpoint usage. Restart must never silently repeat paid work.
- Use temporary databases and synthetic or copied fixtures for destructive tests. Live SQLite backups must include committed WAL data. Verify restoration before claiming restore safety. Use the local mock provider for routine tests and synthetic keys for credential checks. Real-provider use requires authorization.
- Validate imports, provider responses and commands at the trust boundary. Preserve authentication, origin, LAN admission, TLS and credential-forwarding rules. Map public fields explicitly and exclude credentials from ordinary responses, logs, errors and previews. Only documented protected exports may carry saved keys. Keep untrusted HTML, instructions and unsupported metadata inert.

## MCP coverage for user-facing features

When adding, changing, renaming or removing a user-facing feature, complete the following steps in the same development task. The task is complete only when MCP supports all applicable reads and actions and the technical knowledge base is current.

1. Start from the feature. Check whether an agent can inspect its state and perform each applicable action through MCP within existing permissions. Check existing operations first, then extend them or add operations as needed. For renamed or removed features, check for obsolete operations and references. Catalog checks alone cannot detect a feature missing from MCP.
2. Verify the workflow through MCP. Check allowed and denied operations, data integrity and consistency with application behavior, including indirect effects.
3. Update technical topics, marked facts in their owning contracts, action bindings and factory definitions as needed. Run `npm run knowledge:check` and review `npm run knowledge:impact` against the task's starting revision. If HEAD has moved, pass the starting commit after `--`.
4. Tell Oleg which practical articles, agent instructions and search bindings need to be added or reviewed. Leave their content to the guide authors and approval to Oleg.

If a feature is display-only or security, privacy or an owner decision limits MCP access, document the exception and its reason in the technical knowledge base and the final report. Keep enough information for the agent to explain the feature and its limitations.

Internal refactoring that preserves observable behavior requires no changes to MCP or the knowledge base.

## Frontend architecture

Before changing `src/web/`, read the [browser architecture](IMPLEMENTATION.md#browser-architecture) and identify which module owns the workflow and how long its state must survive.

- Keep the application shell focused on composing screens and coordinating interactions between features.
- Keep feature-specific behavior in its owning directory under `features/`. Never import a sibling feature, even for types. Connect features through `app/`.
- Put shared application workflows in `workspace/` and reusable controls in `ui/`. Keep shared modules independent of their consumers.
- When a component takes on a distinct responsibility, extract a focused component, hook or module. Avoid accumulating unrelated behavior in large screens or the shell.
- Keep unsaved drafts separate from confirmed server state. Preserve pending work and recovery actions across navigation. Check ownership before applying late results so they cannot overwrite newer edits or affect another branch.
- Keep composer keystrokes and changing input estimates from rerendering every loaded turn. Use the [frontend benchmark](tests/measure-frontend.ts) to verify performance claims.
- When changing module boundaries or imports, run `npm test -- tests/web-architecture.test.ts`. Fix dependency direction, sibling imports and eager import cycles at their source. Never weaken or bypass the [architecture checks](tests/web-architecture.test.ts) to accommodate a feature.

## Interface changes

- Read the [localization contract](docs/LOCALIZATION.md) before changing application text. Maintain English and Russian together, including accessibility text. Carry core and server diagnostics as `LocalizedMessage` descriptors with English fallbacks and translate them at presentation time. Remove unused keys after checking consumers and retained historical diagnostics. Keep model-bound text and user content literal.
- Reuse existing controls, shared styles and semantic palette roles. Read the [palette rules](docs/PALETTE.md) before styling. New colors, changed values or derivations, and expanded exceptions require explicit agreement. Preserve the palette fixtures and guards.
- Preserve keyboard access, focus and desktop/phone layouts. Distinguish loading, empty, failed, stale, cancelled and completed states. Report success after server confirmation, keep recoverable drafts on failure, and guard subscriptions and responses against changes of branch or selection.

### Design conventions for new or revised UI

- **Dialogs that load or refresh content.** Keep the dialog’s size and position stable as it switches between loading and ready states. Center a standalone loading label in the content area and keep footer actions in place as results arrive or text wraps. Verify with a delayed read at desktop and phone widths, comparing the dialog and button positions before and after the content appears.
- **Expandable sections.** Use native `<details>` with the shared `DisclosureSummary` heading and its trailing chevron. Never use the browser-default disclosure triangle or a text triangle as its replacement.
- **Dropdowns.** Keep the selected label on one line and fade its trailing edge only when the text overflows. Keep portraits and arrows visible. Show the full label in the open menu.
- **Underlined navigation tabs.** Use the underline to identify the selected tab. Omit the pointer-press outline and preserve a visible keyboard focus indicator.
- **Short numeric settings.** Align value fields in a compact column close to their labels, including on wide screens. Use the available panel width to determine when the rows need to reflow.
- **Expandable rows with separators.** Leave space between each clickable heading and the separator lines so its hover fill, pressed outline and keyboard focus indicator stay clear of the lines.
- **Repeated row actions.** Use the shared quiet button style for secondary actions repeated on every row, such as Move… in an ordering list. Keep the label visible and preserve the keyboard focus indicator.
- **Editor help.** Place brief guidance beside the field it explains. Include extra detail when it helps someone make a choice or recover from an error. Omit routine explanations of internal mechanics.

## Verification requirements

Choose checks by the behavior at risk and the reach of the change, not by line count or file extension. Before editing, briefly identify what could break and the checks that will address it; a sentence is enough for a small change. Inspect shared consumers when judging scope: a local margin adjustment differs from changing a global layout rule, just as an icon differs from a one-line transaction change. A successful build alone does not establish behavioral correctness, and asking the user to click through a feature is not a substitute for the agent's required verification.

| Change | Expected evidence |
| --- | --- |
| Documentation only | Accuracy, link, and command consistency review; no application build or test suite required. |
| Isolated styling or copy | Inspect the affected UI; check relevant desktop/phone sizes and both sides of changed breakpoints for layout changes. Use an existing focused browser check when useful. No unrelated Vitest or full browser suite required. |
| Static SVG/icon addition or replacement | Build (includes typechecking) and inspect affected controls for rendering, alignment, sizing and accessible labels. No unrelated suites required when interaction and state behavior are unchanged. |
| Core policy or functional bug fix | Focused Vitest checks of observable behavior, boundaries, and the regression. Check invariants across a sequence when state carries forward. |
| Persistence, migration, or operation lifecycle | Tests using real temporary SQLite databases/coordinators: successful commit plus relevant rollback, stale revision, duplicate command, cancellation, or reopen/restart cases. |
| Provider or request assembly | Controlled mock-provider tests of exact outgoing input/parameters, credential exclusion, and affected malformed/failed/incomplete stream cases. |
| User workflow, interaction or UI state | Build, relevant Playwright workflows with meaningful state assertions, and affected unit tests. Inspect desktop and phone-sized rendering when layout changes. |
| Broad refactoring, dependencies, build/test infrastructure, or uncertain impact | Full `npm run check` by the user or through the expressly requested background workflow, plus focused evidence for changed behavior. |

- Combine the applicable rows for mixed changes and expand verification when shared consumers or failures reveal wider impact. Do not classify a behavior change as cosmetic because its diff is small.
- For new or changed UI, inspect affected controls and states in every shipped theme at relevant desktop and phone sizes. Check readability, surfaces, borders, icons, interaction states and semantic colors. Extend existing theme tests where appropriate; duplicating the entire workflow suite for every theme is unnecessary.
- For a reproducible functional defect, add a regression test and establish that it fails for the original reason before the fix when feasible. Where feasible, also verify an equivalent case that differs from the reported example, choosing the variation to challenge the claimed generality of the fix. Derive expectations from the requirement, not by copying the implementation's calculation into the test. Isolated cosmetic corrections may use focused visual verification; do not invent tests that merely assert wording, class names, SVG paths, or implementation details.
- Test important failures and boundaries alongside the happy path. For example, editing an archived turn must leave all its direct memory consumers stale even when another repaired consumer returns unchanged. Assert saved state and model-call counts when no-call/reuse behavior is part of the promise.
- Use real core/persistence paths for integration tests and mock external transport at the boundary. Avoid mocking away the invariant under test. Keep fixtures deterministic, isolated, and representative; wait for observable conditions instead of arbitrary sleeps, and clean up test processes/databases.
- Never delete, skip, weaken, or rewrite a failing expectation solely to obtain a green run. An accepted behavior change may require updating a test; explain why its old expectation no longer applies and retain meaningful coverage. Do not loosen types, validation, security, or error handling to satisfy a test.
- Investigate relevant failures and fix those introduced by the change. Distinguish demonstrably pre-existing failures and environment blockers from regressions; a rerun that happens to pass is not evidence that a flaky failure is resolved.

### Full-suite checks by request

- Agents run focused tests by default. Run the full suite only when the user explicitly requests it. A request to get all checks passing authorizes sequential reruns for that task after diagnosing and fixing in-scope failures; do not ask again for every iteration. Do not start a full suite based on a phase or commit alone, split it into batches to bypass this rule, or dispatch release CI instead.
- For an agent-run full suite, use the [background workflow](IMPLEMENTATION.md#requested-background-full-check) once per iteration. End the turn after launch; do not poll, tail the log, wait in a loop, or start a parallel check. Continue from the completion callback or when the user hands back its summary. If you cannot reliably target the current Codex chat, explain the blocker instead of polling or silently starting a run.
- On completion, review the summary and only the relevant log sections. For a failure, reproduce it with focused checks and fix it before starting another full run. Stop if blocked by permissions, infrastructure, concurrent edits, or a decision outside the request. Do not rerun without a relevant change or a diagnosed transient cause, and do not weaken checks to obtain a pass.
- Before a release or broad change, report whether full verification is pending and why; if needed, ask the user to request the background run or run `npm run check` themselves. Do not poll a user-run suite. Distinguish passed, failed, interrupted and not-run stages, and report agent-run checks separately from user-reported results.

## Final review and handoff

Before declaring completion, read the final diff as a reviewer. Review the chosen behavior as well as its implementation: could all added tests pass while another ordinary instance of the reported failure class remains unresolved? Trace the changed behavior through affected callers and error paths, not just new lines. Check for violated product invariants, data loss, stale writes, credential exposure, missing migration/compatibility handling, duplicated policy, dead code, and tests that would pass even if the feature were broken. Fix findings within scope and rerun affected checks. Do not treat passing tests or a review tool's approval as proof that no defects remain.

The final report should state the outcome, relevant checks actually run and their results, and any remaining limitations or unresolved risks. When using focused verification, state its scope and that the full suite was not run; this is a valid handoff under the policy above. Provide a short manual acceptance path when it helps the user assess the feature. Clearly distinguish implemented, automatically tested, manually observed, and unverified behavior. Do not claim real-provider quality from mock responses, actual phone support from emulation, or a clean test run when required checks were blocked.

## What belongs in documentation

### Shared documentation and MCP knowledge

Write all ORE knowledge documents, editorial search phrases and relevance queries in English. The MCP agent searches the knowledge base in English, searches saved user content in its original language and explains results in the user's language. Preserve automatic indexing of localized feature names and the application's separate interface localization contract.

Development agents own technical contracts, their published fact boundaries, feature and action names, the MCP protocol, indexing, ranking, catalog validation and builds. Follow the [MCP coverage requirements](#mcp-coverage-for-user-facing-features) when behavior changes. Technical tests may check actual identifiers and localized feature labels. Test ranking and phrase matching with isolated fixtures.

Guide authors own practical articles, additional MCP instructions and the complete editorial search catalog, including queries, synonyms, problem-to-topic mappings, search recommendations and relevance checks. This includes bindings to technical topics without articles. Obtain the project owner's explicit approval for the exact changes before creating, editing, moving, publishing, withdrawing or deleting any of these materials, including review entries, examples and links. A development task alone grants no editorial authority. Keep practical associations out of code, technical facts and technical test expectations. Follow [guide ownership](docs/guide/AGENTS.md) and the [authoring reference](docs/guide/AUTHORING.md). Developer instructions, authoring documentation, unapproved mappings and relevance checks stay outside both published indexes.

### Maintaining the contracts

Document a fact when a future maintainer needs it to make a product decision, preserve a user-visible or safety guarantee, or perform an installation, release or recovery procedure. Record the rationale when the implementation alone leaves it unclear. For example, “restart requires explicit retry before another paid model call” should survive a different implementation. The coordinator and its tests can answer how interruption is detected. Leave accurate documentation unchanged after verifying that it still covers the feature and its MCP limitations.

Give each rule one home. Use CONCEPTS.md for accepted behavior and open decisions, IMPLEMENTATION.md for module ownership and cross-module workflows, README.md for contributor setup, and the existing focused contract for detailed policy. If one module, schema or test answers the question, inspect it directly. Link to it when it would be hard to find. Keep current defaults, preset names, field inventories and screen layouts in their owning sources. Include an exact value or UI step when someone needs it for compatibility or to carry out a procedure.

Update the owning passage when a decision changes. Use links for other audiences. Keep test results in the handoff and superseded decisions in Git history. Preserve third-party notices and keep feature briefs, task diaries and community-process files out of the maintained docs.
