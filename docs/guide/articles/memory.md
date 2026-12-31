# Choose how much of a long chat to keep in context

<!-- ore:uses prompts.sources summaries.sources summaries.corrections budgets.limits cache.forecast summaries.length -->

The transcript is your full playthrough. **Context** is the smaller amount the model receives for one request. ORE can keep recent turns in full and use progressively shorter summaries for older events. You can still open the original turns.

## Choose a policy

Check **Chat settings → Context** for the memory preset and mode, and the prompt preset for the **Summary** and **Messages** markers. With both enabled and memory configured, ORE can combine older summaries with recent text.

| Mode | When to consider it | What to expect |
| --- | --- | --- |
| Fit input target | You want to keep detail until the input needs shrinking. | Preparation stops when it fits. A later run can bring originals or finer summaries back. |
| Maximum compression | You want to shrink every eligible group, even when space remains. | More rewriting can cost calls and lose nuance. Protected recent turns stay in full. |
| Cache-first | Repeated input may be cheaper than rewriting a stable prefix. | A [forecast](cache.md) weighs costs before the next generation or manual preparation. The limit still applies. |

With Summary disabled, Messages takes the newest uninterrupted run of whole turns that fits, including eligible archived originals. Saved memory remains available. Turning off Summary is different from **Clear memory**, which deletes summary versions, candidates and preparation history. Check the impact before changing the preset itself.

## Why a turn is still in full

The memory preset protects a recent stretch by turn count or text volume. Older turns enter the first layer in whole batches. With five protected turns and batches of three, seven completed turns leave only two eligible. The eighth allows a batch of three. Eligibility alone need not start work. Older summaries can later be combined in complete groups while preserving recent summaries at each level.

## Prepare deliberately

**Inspect memory → Prepare chat** can reuse compatible saved work or make multiple provider calls without writing a story reply. **Save next summary** takes one step. A separate summarizer Connection is optional. In **Libraries → Memory presets**, the first-layer prompt guides the initial retelling. The higher-layer prompt guides merging. Shorter targets save space but give the model less room to retain qualifications. If the same distinction keeps disappearing only when summaries merge, test that stage first. Sending can also trigger preparation. Automatic retries can multiply attempts. With automatic retry enabled, zero in the maximum retries field selects the default.

Review any proposed deletion of saved alternatives or corrections before continuing. A confirmed deletion persists even if later work fails. Stop preserves completed work. Closing the browser leaves it running. Check the [selected summaries](summaries.md) and [actual request](inspection.md) after an important change.
