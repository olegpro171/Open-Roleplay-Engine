# Separate stale input, semantic errors and filter findings

<!-- ore:actions memory summary_sources summary_dependencies compare_summaries resolve_refusals prepare_memory job repair_action wait_for_operation -->
<!-- ore:related summaries memory operator -->

Identify the actual blocking revision, its selected status and its downstream consumers. Check whether a finding is a false positive, a lost fact or a stale dependency. Diagnose from saved evidence. Starting a repair uses `prepare_memory` in repair mode. `repair_action` applies to the resulting job. Both a start and an approval can cause provider work.

Do not treat matching text highlights as proof of meaning. Check all direct consumers even if one repair produced identical text. At a review boundary, explain the substantive change, any unknown earlier input and the consequences of closing. Respect the user's approval scope. Verify current coverage before declaring that generation can resume.
