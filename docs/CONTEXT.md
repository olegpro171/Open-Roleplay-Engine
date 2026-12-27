# Memory, budgeting and repair contract

This is the current agent reference for managed coverage, preparation, corrections, repair and reference counting. [CONCEPTS.md](../CONCEPTS.md) owns turn/prompt semantics and [IMPLEMENTATION.md](../IMPLEMENTATION.md) owns module/operation boundaries. These rules apply with Summary enabled; Summary-off uses request-local recent whole turns and makes no memory calls.

## Measurement and limits

<!-- ore:fact budgets.counting -->

ORE uses local `o200k_base` for every model, with no model mappings, service, byte fallback, character divisor or provider-derived calibration. It counts the actual text of each resolved message before JSON escaping and treats special-looking strings as ordinary text. Framing is 3 units plus 3 per message plus encoded role strings. This is a shared approximation, not an endpoint template guarantee.

<!-- ore:end -->

The bounded cache in [the token counter](../src/core/tokens.ts) holds 512 entries and at most two million UTF-16 units, excluding individual texts over 100,000 units.

Use this counter for full input, allocations, summary labels/separators, promotion pressure, complete-request savings and summarizer source/prior-context windows.

<!-- ore:fact summaries.length -->

Model-text filtering precedes counting. In new presets, extraction requests 30% of the tokens in the covered player and character text; promotion requests 50% of the tokens in the actual ordered child texts. Both percentages are editable. Count filtered text separately per part, excluding earlier reference memory, instructions and framing. Round to the nearest token with a minimum target of one. In proportional mode, expand `{{target_tokens}}` or append the size instruction if a generation template omits it. Ordinary repair preserves unaffected wording. Presets without percentages retain their fixed token target. Measure the actual output and require savings in the complete request. Reserve summarizer output using its Connection limits.

<!-- ore:end -->

<!-- ore:fact connections.capacity -->

The [ChatGPT plan endpoint](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) has no configurable output limit. Use zero for its internal reservation, send no output cap and keep summary length instructions independent of this value. The full chosen input capacity is available. Cache-first uses its unpriced fallback when a plan Connection lacks comparable token prices.

<!-- ore:end -->

<!-- ore:fact budgets.limits -->

In **Fit input target**, separate the input-only working target from physical context/input capacity and reserved output. Do not subtract output twice. Sending fits at target equality; the optional overshoot allowance permits only an excess strictly less than its threshold (default enabled, 100 tokens). Equality at the threshold prepares. Preparation and post-response checks aim for the target, not target plus allowance. Physical overflow fails independently and does not trigger preparation by itself. Required content cannot be silently truncated or guarantees reduced.

**Maximum compression** applies when the request enables Summary and the chat selects a memory preset. Use the Connection's context window minus reserved output for the story input limit and lore pressure. The saved target and sending allowance are inactive. With Summary disabled, recent-history selection uses the saved target. Without a memory preset, the ordinary input target still applies. Estimates count the complete input for each view. The meter describes its denominator as input target, input limit or input capacity. The Chat Details counter shows the estimate and its limit. Read historical limits and active mode from that attempt.

**Cache-first** has the same activation conditions and fallback as Maximum compression. Its optional input limit can lower physical input capacity. Equality fits and there is no overshoot allowance. The same limit governs lore pressure, estimates and dispatch.

<!-- ore:end -->

New saved request metadata records counting method/version, reference encoding, approximate framing, limits and `verified: false`. Keep old bodies, estimates and usage immutable, including historical model/fallback metadata. Endpoint usage stays attached to its exact attempt and may be unavailable. Changing estimates or settings alone leaves the saved selection in place. Normal UI retains estimate wording; detailed technical metadata belongs in inspection, not repeated labels.

<!-- ore:fact budgets.preview -->

Previews/plans use authoritative full server assembly. Estimate-only projections contain no prose; full inspection loads on demand. Pending input, fixed blocks, eligible lore, notes, pinned excerpts, summaries and framing all count. Read-only inspection may show overflow/staleness without bypassing generation checks.

<!-- ore:end -->

<!-- ore:fact pins.budget -->

The pinned block is fixed story input. Reserve it before selecting the Summary-off suffix and charge any overlapping Messages copy as ordinary history. Managed planning measures the full branch for pins even while testing a reduced verbatim tail. A compacted turn can leave Messages while its pin still consumes space. Required-input overflow can be resolved in Pinned turns. Pin changes make no provider calls and keep the committed memory selection.

<!-- ore:end -->

## Stable coverage and preparation

Persist the committed selection/cutoff separately from saved summary existence. Emit selected coverage in original conversation order, without overlapping parent/child/original representations or unexplained gaps. Restart loads that state; never rebuild it from transcript length or current token totals.

<!-- ore:fact memory.tail -->

Protect all pending input separately. By default protect the newest `L` completed turns. A preset can instead protect a minimum token volume: count model-visible player and selected reply text backwards through whole completed turns, including the turn that reaches the threshold. A zero threshold still protects the newest completed turn if present. When the history falls short, protect every completed turn. The editor initially suggests 3,000 when enabling token mode. Intentionally blank completed turns count. Summarize exactly the oldest `B` eligible completed verbatim turns when a full batch remains outside the minimum tail. For `L=100`, `B=3`, 102 verbatim completed turns provide no full batch. The residual stays verbatim. A raised minimum can restore whole batches to verbatim during Prepare. Summary-only prompts preserve their archived cutoff and can promote within it.

<!-- ore:end -->

<!-- ore:fact generation.budget -->

Continue requires Messages and a latest completed reply with model-visible text. In managed mode the target must be verbatim before starting. During preparation for Continue, the effective minimum tail is at least one. In recent-history mode the required input includes the entire target turn before choosing how many older whole turns fit. The continuation instruction and its message framing count toward the request budget. The separate post-reply job uses ordinary saved-story input and the configured minimum tail.

With Messages enabled, completed-turn regeneration budgets the numbered responses and swipe framing only when the attempt includes previous swipes. Any nonblank guidance shares that user message. Excluding swipes without guidance adds zero messages and zero framing tokens. Recent-history selection, managed preparation, lore pressure and final dispatch all measure this content. The synthetic message supplies no turn coverage and never enters summary source text. If required input still exceeds the applicable limit after preparation, the attempt fails before the story call and keeps the selected reply.

The opening scene instruction and its framing are required input during opening generation, opening retry and greeting regeneration. The instruction supplies no transcript coverage. Preparation and lore pressure measure the same opening input as the dispatch, while the post-reply job measures the committed story.

<!-- ore:end -->

<!-- ore:fact memory.promotion -->

When no first-layer batch is eligible and preparation still requires compression, promote only full contiguous oldest groups of selected summaries. Preserve the configured newest retained count per source level (zero allows no floor). Older selected spans must be at least as compact as newer spans; a promotion cannot make its range deeper than an older selected span.

For positive summary pool `S` after required non-summary input and actual tail, level `k` has soft allowance `A_k=S/2^k`. Rank eligible levels by selected token occupancy `U_k/A_k`, breaking ties toward the deeper level. `U_k` excludes inactive saved children. Take that level's oldest eligible group. Soft shares neither reserve/pad space nor trigger work on their own. Nonpositive capacity or no eligible candidate fails when required history cannot fit. Actual tokens, not summary count, determine pressure.

<!-- ore:end -->

Capture source, dependency, configuration, selection and operation revisions. Save each paid attempt and its request before dispatching outside the transaction. Validate output and complete-request savings, then recheck those revisions and save the approved result with its working coverage. A non-shrinking output stops preparation. Commit the selection and cutoff with each generated result that preserves valid coverage and freshness. Regenerate keeps its selection request-local. A valid selection may be over target. Recheck complete input against the limit at the final selection. Failure and cancellation retain the latest committed selection and any completed results. Save next summary advances the current selection by one eligible replacement and saves that replacement and its selection together.

<!-- ore:fact summaries.sources -->

Extraction and compression have separate editable conservative continuity prompts. Each batch is standalone; promotion rewrites the whole group rather than concatenating deltas. Supply at most three fitting preceding selected summaries as interpretive reference, tracking their revisions as dependencies but not extra coverage. Keep live lore, handwritten Author’s notes, Automatic guidance and the dedicated pinned block out of narrative summarization. Facts, chronology, uncertainty and knowledge attribution are semantic goals, not validated guarantees.

<!-- ore:end -->

<!-- ore:fact memory.preparation -->

Manual Prepare, Send, Continue, Impersonate, Regenerate and post-reply work share the same next-operation policy. Fit input target and Maximum compression start with all original turns and an empty working cutoff. Regenerate uses its request-local view of those turns, with the previous reply excluded from summary sources, and saves the fitting selection for that request. Summary-only prompts replay promotions within their saved coverage. Fit input target stops at the first valid fit, which may return detail to verbatim or keep finer memory than the previous selection. Manual Prepare operates without sending a message. In target mode, generation checks the sending allowance and post-reply preparation checks the saved target. Maximum compression exhausts eligible whole extractions and promotions even when input fits. Generation waits for this selection before dispatch. In those two modes a successful story reply commits before checking the saved story for further eligible work. An already compact selection needs no job. When complete input still exceeds capacity after all eligible replacements, retain valid progress and report the excess. A failed or non-shrinking replacement stops the run. Opening a chat, changing sources or settings, selecting variants and typing drafts make no provider calls.

Send can accept one pending turn during manual Prepare or automatic post-reply preparation. Until acceptance, the draft stays available for inspection and a rejected Send leaves the original preparation and any deletion review intact. The new reply takes ownership of the running job, which finishes against the committed story without repeating the in-flight request. Before generating the reply, check the full input including the new turn and prepare further if needed. Cancellation, failure or interruption after acceptance leaves the turn pending for explicit retry. Save next summary and Repair still block Send.

<!-- ore:end -->

## Cache-first decisions

<!-- ore:fact cache.prices -->

Cache-first starts at the valid committed selection and replays from originals when a larger protected tail requires it. Preserve the normal whole batches, promotion order, minimum tail, review and freshness rules. Evaluate on manual Prepare and before each generation using that request’s actual input. Wait without a post-reply job so the next decision can account for elapsed time and changed input. Save next summary remains an explicit single step.

Use USD per million tokens for input, cache reads and output on each relevant Connection. Optional settings specify the total rate for writes, cache lifetime, minimum prefix, block size and rates above input thresholds. Zero is a price. A missing rate leaves the corresponding work unpriced. A requested OpenRouter lookup can fill supported rates for the selected model. Check the result against provider routing. Changing the endpoint or model clears its prices.

<!-- ore:end -->

<!-- ore:fact cache.evidence -->

Compare keeping the current selection with successive eligible replacements. A change early in the prompt can lose the discount on the entire suffix, even when reusing a saved summary for free. Estimate reuse from three kinds of evidence.

- Each saved Connection learns cache reliability across its chats by elapsed time, request type and intervening calls. This includes Send, Continue, Regenerate, Impersonate, extractions, promotions, repairs and Automatic guidance. Until an eligibility minimum is known, compare prefixes of similar lengths so misses on tiny matches do not undermine reliable long matches. More recent reports carry more weight. A sustained change in recent results reduces the influence of older reports. Stable partial reads give higher confidence than alternating hits and misses with the same average. A reported zero is evidence of a miss. Missing reports and interrupted calls supply no hit or miss. Calls can still interrupt an earlier cache entry. Repeated measurements can establish a block size and minimum eligible length. Explicit cache settings take precedence.
- Only compatible previous requests from this branch can supply matching prompt tokens. A new chat inherits the Connection’s statistics and starts without any warm prefix. Use the branch’s own turns and Send intervals for growth and continuation estimates. A Continue, Regenerate or Impersonate affects the next cache prediction without counting as another full turn.
- The memory preset revision and its resolved Connection jointly determine summary statistics across chats. Learn extraction and promotion lengths and billed token ratios separately from accepted generated results. Price estimates may use these ratios. Context limits always use the original reference measurement.

<!-- ore:end -->

When memory and story share a Connection, apply the expected effect of each paid memory call to the surviving story prefix. With separate Connections, account for the elapsed time on the story Connection. Repeated memory requests can earn their own discount on matching instructions, including across intervening story requests. Estimate how much of a previous prompt survives up to its first change. Never add together matches from different requests. Saved reuse makes no provider call. Treat different saved Connections independently, even with identical model names and endpoints. See the [data contract](DATA.md#content-backups) for persistence and invalidation.

<!-- ore:fact cache.forecast -->

Charge each story input token once at the ordinary, read or write rate. Include tier-dependent differences in story output cost. Charge projected paid memory requests for their own input and estimated output. Compare preparing now with waiting and grouping later batches over a bounded sequence of requests, weighted by the likelihood of continuing. Evaluate low, expected and high reuse separately. The scenarios describe plausible costs, without guaranteeing statistical coverage. Keep more detail on close calls, including when a small expected saving could reverse into a much larger loss. Estimated payback compares preparing now with the best expected schedule that waits at least one request, including its later preparation costs. Skip optional work whose costs cannot be compared. If the input exceeds the limit, continue real preparation until it fits or a normal obstruction stops progress, even without pricing or beyond the forecast.

A forecast starts no provider work. Recheck the remaining recommendation after paid results and use the actual assembled request for the final limit check. Retain the initial recommendation with the story request for comparison with reported usage. Connection statistics compare the original predicted reads with reported reads on matching story requests, including reported zeros. A positive bias means ORE overestimated reuse. Predictions depend on future turns, actual summary sizes, provider caching and routing. No forecast, price or local cache identity enters provider input.

<!-- ore:end -->

## Exact saved reuse

<!-- ore:fact memory.reuse -->

Reuse fresh approved Level 1 summaries at compatible whole boundaries in the saved layout, including batches created under earlier sizes. Use the current size for new batches. Reuse a parent only for the exact eligible ordered child revisions, subject to chronology and retention floors. Recheck prior and editorial dependencies and complete-input savings. Resolve the summarization Connection only for a model call. A null summarization Connection selects the chat’s Connection. Importing a memory preset whose saved Connection ID is unavailable uses this default and shows a warning. A matching local ID is preserved.

Replay uses indexed saved results along one chronological path. It does not search competing tilings or record a duplicate step per reused result. Commit consecutive reused results together at the next wait or at the final fit if their selection is valid. Save next summary still records its single reuse and selection. Paid steps record before and after working estimates and keep their original requests. A saved replay that reaches the same selection without waiting leaves the selection revision and saved results intact. Historical Refresh records and frames remain inspectable with their original turn membership.

<!-- ore:end -->

<!-- ore:fact memory.review -->

Before a replacement that supersedes an unused saved alternative at the same level, pause and show the same dependency-cascade preview as Delete summary. Keep the provenance required by the committed and working selections. Review is required for generated and manually corrected summaries alike. Highlight the deleted summaries and restored turns. Confirm commits the reviewed deletion and any cutoff changes before replanning. A later preparation failure leaves the confirmed deletion committed. Decline cancels the run, retaining memory at the pause. A pending Send turn and the selected Regenerate reply are preserved on decline. Restart interrupts an unanswered review and an explicit retry creates a fresh review. Mark removed preparation results in history and retain their original requests.

<!-- ore:end -->

## Layout changes

<!-- ore:fact memory.layout -->

Changing Turn batch or Promotion group preserves the committed layout, its historical versions, and the children and dependencies needed for provenance. Keep saved checkpoints that still match full batches after the cutoff or full promotion groups in the committed selection. Prune superseded inactive layouts, including promotions wholly inside the archived prefix. For example, a committed cutoff at turn 12 stays in place when the batch grows from three to four. An unused 13–15 summary is discarded and the next eligible batch is 13–16. Switching back can require generating those summaries again.

Review the affected branches and any approved correction that would be removed before committing a size change or latest-turn deletion. A shared preset can affect every branch of multiple chats. The setting or deletion, cleanup and selection checkpoint commit together with current revisions and idle guards. Reads, restarts and upgrades preserve saved memory and make zero model calls. Legacy stored alternatives remain subject to exact next-operation eligibility.

Installing a bundled version or restoring the standard presets preserves all existing summaries, corrections and committed coverage, including inactive alternatives. Future preparation applies the selected preset’s current batch and promotion settings. The normal eligibility and review checks apply before reusing or superseding saved alternatives.

Library deletion checks the same selection and layout rules on every branch of each linked chat. Clearing requires an empty committed cutoff. Replacing the preset can keep managed memory, including with the built-in memory preset, when the resulting layout keeps saved summaries, corrections and committed coverage. If the candidate needs cleanup, the deletion review names the affected branches. Change the preset through Chat Settings to review that cleanup, or choose a compatible replacement. The library command preserves all saved memory and preparation history and makes no provider calls.

<!-- ore:end -->

## Manually edited summaries

<!-- ore:fact summaries.corrections -->

Manual edits create approved versions and remain visible in Inspect memory. Selection uses the same coverage, budget, savings and freshness rules for every summary. Prepare can replace an edited summary with lower levels or originals while retaining the saved edit for later use. Details that only exist in the displaced revision can disappear from the model input. Inspect memory shows whether a revision is selected directly, represented by a higher summary or retained for inspection.

Saved child and reviewed editorial links still record actual dependencies on exact revisions. A summary that consumes an edited revision through one of these links can represent it in the selection. Earlier context remains a freshness dependency without contributing coverage.

Direct saves compare trimmed storage text after revision/idle/latest-approved checks. Identical saves do not write a version, set manual flags, invalidate dependents, change selection or advance revisions. Changed saves preserve old versions and source links; editing stale memory leaves it stale and supplies the edited baseline for repair. Editing a retained summary does not claim activation in model input.

<!-- ore:end -->

## Freshness and response variants

<!-- ore:fact repair.freshness -->

Track actual consumed turn parts, child summaries, original earlier-context and editorial revisions. A source edit invalidates every direct consumer and its dependents, including higher layers and summaries outside nominal coverage. Clearing an archived part retains turn membership but removes its prior content; deleting a whole turn changes structure. Never use displayed turn numbers as identities or silently restore edited originals alongside stale summaries.

Concurrency revisions advance monotonically; source-content provenance can return to an unchanged saved response A after A→B→A. That restores freshness only if all other sources/dependencies still match. A repair against B establishes a new baseline; selecting A cannot clear unrelated changes.

<!-- ore:end -->

Regeneration uses the temporary selection described in IMPLEMENTATION; it never rewrites later transcript turns.

## Reviewed repair

<!-- ore:fact repair.review -->

Repair visits the latest approved version of each stale summary, including inactive alternatives. Prioritize requested refusal reconstructions and selected memory. Visit required child, prior and editorial dependencies before their consumers. Selected stale memory blocks story generation that requires it. Repairing an inactive summary saves a new version without activating it or removing historical versions. Use a separate editable minimal-repair prompt with the existing summary and complete before/after pairs for all changed consumed inputs. Retain original earlier-context membership; do not select additional prior memory. Changed input must fit together or fail before transport. Persist complete local original first-layer baselines outside provider bodies for subsequent repairs; unknown historical baselines remain unknown.

Changed text, changed coverage or dependency membership, and missing baselines require review. Candidates are editable. Approve & Next saves before generating the next dependent; Approve & Finish completes. Regenerate retains a still-valid candidate if the replacement request fails, but never makes an obsolete candidate approvable. Close cancels work and discards unapproved candidate/local edits, keeping approved progress. Reopen generates fresh remaining work; no draft persistence or automatic paid repair retries.

<!-- ore:end -->

<!-- ore:fact repair.dependencies -->

Repair compares source prose after the same display-image filtering used for model requests. Within explicit repair only, complete identical consumed text/structure permits transactional local revalidation as a new approved version, preserving flags/old versions/provenance. Exactly identical model output may auto-save only with known baseline and unchanged ordered coverage/dependencies. Record `inputs_unchanged` separately from `model_unchanged`. Every direct consumer of changed A must still be checked even when B returned unchanged. Propagation stops through B only where a dependent's other consumed inputs are also unchanged. Never clear downstream staleness indiscriminately.

Reviews expose old/new prose and the actual incorporated before/after source/prior inputs. Matching/highlighting is textual, not semantic. Rejected heuristic output can be inspected read-only but cannot be approved. Stream phases reflect observed Connecting/Reasoning/Generating activity, not inferred encrypted provider state. Saved failed output is distinct from discardable candidates.

Repair does not rewrite later transcript contradictions. A higher-layer repair cannot recover facts already lost from its sources. Conflicting manual canon and source edits remain a review problem; no semantic authority or automatic continuity rewrite is implied.

<!-- ore:end -->

## Refusal checks and retries

<!-- ore:fact repair.filter -->

The summary-output gate rejects obvious refusals/filter metadata, empty/non-text/placeholder output, repetition loops and incomplete/truncated streams. Check for usable text after removing display images. Conflicting completion reasons for the same response invalidate the stream. Text checks look for common English and Russian refusal phrasing at the start of the response so quoted dialogue inside the story can pass. These checks are heuristic. Late cancelled results cannot commit.

<!-- ore:end -->

Saved checks use `summaryRefusalFilterVersion`, independent of release identity. Increment it when saved-text detection changes. Locally cache each saved revision/filter result, including historical versions used for future comparisons.

<!-- ore:fact repair.findings -->

Saved refusal checks change quality metadata only, not source/text revisions or selections, and make no model calls. Current approved identities form findings. Unresolved refused inputs in selected dependencies block use/preparation on the server; unrelated retained alternatives are excluded from reuse. Summary-off ignores them.

<!-- ore:end -->

<!-- ore:fact repair.refusals -->

- Keep as is records acceptance for the exact text revision/filter only; it clears neither source staleness nor later findings after edits/filter changes.
- Regenerate & repair retains versions, invalidates consumers and explicitly includes requested inactive roots. Reconstruct unusable roots from all clean current turns/children with extraction/compression prompts, original prior dependencies and current clean editorial inputs. Always review these candidates; no unchanged-input shortcut applies.
- Consumer minimal repair supplies corrected sources while withholding refused baselines with neutral `beforeOmitted: unusable_summary` provenance. Withheld inputs cannot qualify for known-unchanged shortcuts. Exclude refused summary text from previous/current summary fields, earlier context and corrections; unresolved current inputs fail. Original transcript/model instructions are not censored.
- Delete from here onward previews all identities with any version crossing the earliest covered finding plus dependency cascade, including crossing parents. Confirm atomically deletes those versions and keeps only a surviving selected prefix; original turns/requests remain. Cancel changes nothing. Subsequent Prepare is ordinary rebuilding.

For MCP, `refusal_deletion_impact` reviews the exact findings, filter version and branch revision. `resolve_refusals` with action `delete` requires that review's token. Keep and regenerate take no deletion token.

<!-- ore:end -->

Quality/reconstruction metadata uses optional summary JSON preserved by backup validation. Resolution commands recheck current approved revisions, filter version, chat and ownership transactionally. Stale previews must reopen. Restart retains decisions/reconstruction reasons without model calls.

<!-- ore:fact memory.retries -->

Preparation continues until the selected mode’s stopping condition is satisfied. The number of model requests per job is uncapped. The job captures the retry allowance for each request. Automatic retry defaults to ten retries per request, including when the saved maximum is zero. Only transport and output failures retry, after one cancellable second. Planning, stale state, persistence and non-shrinking failures stop. Reviewed repair has its own explicit actions. Absent retry fields preserve no-retry command semantics.

<!-- ore:end -->

If storage temporarily prevents recording a failure, retain ownership and retry only the local status write. Recovery must never repeat a model request.

<!-- ore:fact memory.cancellation -->

Preparation can be stopped even when its turn is outside the visible transcript. Estimated input in Memory and Chat Details follows the committed selection. It can rise as a valid replay step restores some turns to verbatim. A Regenerate job measures its working request with the old reply included as an alternative only when the attempt includes swipes and Messages is enabled. Once accepted, Stop aborts provider waits or retry delays, prevents further dispatch and rejects late results. The most recent active selection remains committed and completed summaries remain saved for reuse. A cancelled Send leaves its turn pending and a cancelled Regenerate retains the previous selected reply. Browser disconnection leaves server work running. Restart marks unfinished work interrupted and requires an explicit action to retry.

<!-- ore:end -->

## Summary JSON

<!-- ore:fact summaries.export -->

In **Inspect memory**, open **Summary files** and choose **Export all summaries in JSON**. Edit the `text` fields in a JSON editor, then choose **Import summaries from JSON** in the same branch. The review shows how many saved versions the file replaces and how many turns its selection archives. Confirm **Replace summaries** to apply the entire file. An empty summary list, selection and cutoff explicitly replace memory with no summaries.

**Export active as plain text** downloads the current branch’s committed selection as UTF-8 `.txt`, in chronological order with blank lines between summaries. Each block has the same layer and turn-range header as the story request, for example `[Memory L3, turns 1–27]`. The file preserves the selected versions’ saved prose, including when the Summary marker is disabled or the saved selection needs repair. Both exports use the same size limit. Use JSON when you intend to reimport the file.

The UTF-8 file uses `format: "ore-summaries"` and `version: 1`, with branch identity, `summaries`, `selected` and `archivedTurnIds`. It contains all approved versions across layers, including inactive alternatives, with turn references, dependency links and manual flags. Unapproved candidates, transcript prose, requests and credentials are outside this file. The file is plaintext and limited to 25 MB, with at most 1,000,000 UTF-16 units per summary. Keep the branch identity and structure when editing prose. Structural changes must preserve the ordered coverage and all referenced records. The selection must use current versions and represent the exact completed prefix. Manually edited summaries can be retained with no active coverage.

<!-- ore:end -->

<!-- ore:fact summaries.import -->

Import accepts the supplied text literally as the user’s reviewed memory, including existing refusal-like text. Current summaries use the branch’s current turn revisions and the latest imported versions of their dependencies. Review the affected layers in the external editor when source facts change. Old versions retain their version links. Invalid coverage, incompatible links or a stale confirmation prevent the replacement. Use the original branch or an exact backup that retains its identity and turn IDs. A branch copy or JSONL import uses different identities.

Import rechecks the branch revision and operation ownership and commits all versions, selection and cutoff together. It makes no model calls and creates no repair session. Original turns, settings, lore state and historical request bodies stay intact. Imported summaries receive new internal identities so older preparation and story requests keep their original provenance. Preparation history marks replaced results as deleted. Later source edits use the ordinary freshness and repair rules. The imported versions start without historical model-input baselines, so later first-layer repair can require review of an unknown previous input. A failed write retains the previous memory. If the result cannot be confirmed, inspect the current branch before importing again.

<!-- ore:end -->

## Deletion and verification boundaries

<!-- ore:fact summaries.deletion -->

Delete summary previews a reverse dependency cascade across every version, including child, prior, correction and based-on consumers. Keep the selected prefix before the earliest deleted active span and return its archived suffix to verbatim. During a partial repair, count only surviving source turns when determining that prefix. Retained later summaries qualify for reuse only on an exact eligible step.

In MCP, `summary_dependencies` follows a specific version. Use `summary_deletion_impact` on the current approved version to review the entire cascade, including the affected identities, saved versions, manual corrections and turns returning to verbatim context. `delete_summary` requires the returned token. Deletion reviews are specific to the action, branch, revision and impact. ORE validates them in the transaction that applies the deletion. An unreviewed or changed command cannot delete memory.

<!-- ore:end -->

<!-- ore:fact turns.deletion -->

Whole-turn deletion at the end of a branch keeps the longest valid prefix of whole committed summaries that leaves the protected completed tail. Remove any summary identity with a saved version that covers the deleted turn, and cascade to consumers of any version of those identities. If deleting turn 15 cuts through a summary for 13–15, surviving turns 13–14 return to verbatim. Shortening the verbatim tail can also move the cutoff back. Summaries displaced by that retreat keep their saved versions, including edits, and remain available for exact reuse. A selected summary can still reference surviving saved dependencies outside the cutoff. Preserve history for surviving turns under the ordinary deletion rules, including immutable request bodies and historical deleted-result markers. Earlier-turn deletion continues to use reviewed repair for affected archived coverage.

<!-- ore:end -->

<!-- ore:fact memory.clear -->

Clear memory explicitly deletes all summary versions, candidates and preparation records while preserving original turns, selected memory preset and story requests. It is distinct from deleting transcript turns or application data.

The MCP read `clear_memory_impact` includes the versions and manual corrections along with counts of preparation jobs, steps and saved preparation requests. Only surviving archived turns return to verbatim context, even when a deleted source still awaits repair. `clear_memory` requires the review token even when there are no active summaries.

<!-- ore:end -->

Focused suites include context-core/application/reuse/refresh/delete, automatic-memory, summary-validation, response-variants, inline-images and their browser workflows. Check sequences, saved state and provider-call counts, not just final arithmetic. Important cases include fixed residual tails, historical batch boundaries, replay from originals, restart, stale/cancelled results, deactivation and reuse of edited summaries, every direct consumer after unchanged repair, no-call reuse and source deletion. Synthetic coverage/equality tests do not prove real-model recall, optimal defaults or actual phone behavior.
