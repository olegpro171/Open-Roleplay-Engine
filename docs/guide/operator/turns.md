# Preserve the user's draft, selected response and later continuity

<!-- ore:actions story draft turn_source add_variant add_turn edit_turn select_variant turn_deletion_impact -->
<!-- ore:related generation repair guidance -->

Read variants with `includeVariants: true`. Match the requested part and stable identity. If asked for another saved version while keeping the current one, use `add_variant` with `select: false`. If asked only for wording, show it in conversation. Saving a manual turn commits story content.

Before editing, check for automatic learning and avoid incidental provider work with `skipGuidance: true` when appropriate. Preserve the next draft. After a change, confirm the selected version and check downstream text, pins and summary freshness. If the user requests deletion, review the current impact first.
