# Write, edit or choose a different reply

<!-- ore:uses generation.send guidance.learning repair.freshness pins.selection lorebooks.state -->

A turn pairs the player's contribution with a reply. A completed turn can have an empty part, as in a greeting. A pending turn is waiting for its first successful reply.

| Goal | Control | Effect |
| --- | --- | --- |
| Write both sides yourself | **Composer actions → Add manual turn** | Saves a completed turn. |
| Finish a pending input by hand | **Write response** | Completes that turn. |
| Keep another handmade answer | **More turn actions → Add response variant** | Adds a version, selected by default. You can keep the existing selection. |
| Fix a line in place | Edit the relevant part | Changes the selected story and can affect memory. |
| Explore another future | [Branch](branches.md) before the divergence | Keeps a separate playthrough. |

Manual additions make no model calls. Saving an edit can trigger [Automatic guidance](guidance.md) when enabled. If all you want is an alternate answer, keep the original available.

**Switching response versions in Story changes the selection.** Later turns keep their text. Read them for contradictions and check pins and memory. If turn 20 now says the bridge held, turn 21 may still describe a fall.

The branch shares its next-turn draft across devices. Editing an old turn preserves that draft. Escape leaves the field with its text intact. To cancel a turn edit use Control+Esc on Mac or Alt+Esc on Windows and Linux.

Deletion removes a whole turn with its variants and linked generation requests. It resets lore activation history. Review the impact before confirming. Deleting the latest turn can remove summaries and their dependents, returning surviving turns to full text. Deleting an earlier archived turn uses reviewed repair for affected memory.
