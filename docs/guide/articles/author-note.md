# Use the Author’s note for a short scene direction

<!-- ore:uses prompts.impersonate guidance.placement generation.regenerate -->

Use the Author’s note when one short instruction deserves particular attention in this branch. Its default **System** role and position near the latest input can give it a strong effect. The effect varies with the model and the rest of the prompt. ORE sets placement and role. There is no fixed numerical weight.

## Try it for one scene

Open **Chat details → Guidance → Author’s note**. For a quiet breakfast after a long investigation, try this.

> Stay with the conversation at breakfast. Let both people respond to each other before returning to the case.

Valid changes save immediately. Check **Prompt peek**. When the scene ends, clear or replace the note. Closing the dialog leaves it saved. A note that keeps asking for breakfast can pull the next scene back to the table.

A temporary inventory can help recover a lost object. Once the object is found, an obsolete list can contradict the story. Put the durable rule about who collects lost objects in the [lorebook](lorebooks.md). Keep the recovery in history. If you only want one replacement answer, use guidance in [Regenerate…](generation.md).

## What depth means

The note needs the **Messages** marker. At depth 0 it follows the newest eligible history message, including a pending player message. At depth 1 it goes before that message. Higher values count individual messages, and an excessive depth places it before the oldest included one. At the same depth other injections come first.

The note stays inside Messages. Later preset blocks and a regeneration action can still follow it. **Impersonate** can receive it too. It consumes input space each time it is included and stays out of narrative summaries. For a whole plot, [build an arc](story-planning.md) you can revise as the story develops.
