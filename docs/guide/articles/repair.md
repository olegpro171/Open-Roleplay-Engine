# Repair stale memory or handle a refused summary

<!-- ore:uses summaries.corrections summaries.deletion memory.cancellation -->

A summary can be accurate in wording but **out of date** because its sources changed. It can also be fresh and factually wrong. For the second case, start with a [manual correction](summaries.md).

## After changing an earlier turn

Open **Inspect memory**. Follow the changed turn through its consumers. A later summary might have used a previous one to interpret a pronoun, even though its displayed range starts much later. Inactive alternatives can be affected too.

**Repair summaries** can call a provider. It works through dependencies first. Compare previous and current sources under **Why this needs repair**. Review the candidate for lost details and earlier manual corrections. Some unchanged steps can be revalidated automatically. A missing old baseline, changed wording or changed coverage needs attention.

**Approve & Next** saves progress and can start more work. **Approve & Finish** completes the review. Closing discards the current candidate and unapproved edits. Earlier approvals remain. Recheck the selection after repair. A repair cannot change contradictory dialogue in later turns or recover details absent from all its inputs.

## If ORE flags a refusal

Read the flagged text. A character saying “I can't help you” in dialogue can be legitimate. **Keep as is** accepts that finding for this exact version and filter. It leaves any stale dependencies unresolved. For an unusable summary, mark it for regeneration and open repair to rebuild from clean sources. Review the result.

**Delete from here onward** can remove overlapping summaries and dependents, including work at other levels. Inspect the preview and preserve valuable corrections before deciding. Original turns and retained requests survive. Repair is usually a narrower first step than clearing memory.
