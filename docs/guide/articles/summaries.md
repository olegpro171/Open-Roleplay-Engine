# Read and correct a summary without losing the original

<!-- ore:uses memory.preparation repair.freshness inspection.requests -->

Open **Chat details → Inspect memory → Current memory**. In **Summary layers**, select the span containing the scene. Check **Source turns and dependencies** and the version being examined.

A Level 1 summary condenses original turns. Higher levels rewrite groups of earlier summaries. A preceding summary can supply background without adding its turns to the new span. The summarizer works from its own sources. Live lore, scene notes, learned guidance and the separate pinned block stay out. The original conversation can still be a source even if a turn is pinned.

## Correct the first meaningful error

Suppose the original says “The pilot saw no light in the window.” A summary says “He verified the cabin was empty.” Restore what he saw and leave the conclusion open. Check later summaries that relied on that claim.

1. Confirm the fact in the selected original. Trace it through the layers to see where it changed.
2. On the current approved revision, use **Edit summary**, adjust only the affected wording, then **Save summary edit**. Keep unrelated corrections. Earlier approved versions remain available.
3. Check dependencies and [repair stale summaries](repair.md) as needed. Editing stale text alone leaves it stale.
4. Check whether the revision is **selected directly**, represented by another summary, or merely retained. Inspect the resulting request. A new preparation can replace a manual edit in the active selection while keeping the saved version.

## Choose a file for the job

**Summary files → Export active as plain text** gives you the committed selection to read, even if the marker is off. **Export all summaries in JSON** includes approved versions and links for editing. Keep the structure, branch identity and turn IDs. Reimport replaces the entire summary set after review. An empty valid set can clear it. A branch copy and a transcript import have different identities. Both summary exports contain readable private prose. Use a [full backup](data.md) for broader recovery.
