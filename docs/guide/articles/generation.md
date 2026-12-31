# Send, retry, regenerate, continue or write for me

<!-- ore:uses turns.editing prompts.impersonate memory.preparation -->

Choose the action by what should happen to the current turn. These actions can call a provider, including memory work.

| I want to… | Use | What changes |
| --- | --- | --- |
| Start without a greeting | Generate an opening | Requests an opening in an empty story. |
| Play my next move | Send | Saves the input and requests a reply. |
| Retry an interrupted first reply | Regenerate on the pending turn | Requests a fresh answer to the same input. Partial output is not continued. |
| Replace the latest answer | Regenerate | Keeps the old answer available as a variant. |
| Extend the latest answer | Continue | Saves a new version containing the original and the addition. |
| Get help writing my part | Impersonate | Produces a suggestion to review before sending. |

For **Continue**, the composer must be empty and the suggestion panel closed. Copy any draft you want to keep before clearing it. On the latest completed turn the composer switches from Send to Continue. It needs Messages and a readable reply in full. **Composer actions → Impersonate** becomes available when no turn is pending and the other generation requirements are met.

## Ask for one different answer

Open **Regenerate…** and write what to keep or change. “Keep the ferryman's refusal. End before he locks the gate.” Quick regeneration ignores saved guidance and previous swipes. The dialog lets you include earlier versions. For ordinary turns, both the guidance and the earlier versions require the **Messages** marker. That sends all nonblank visible variants, including duplicates and the selected one, and takes space. The edited player input is used even if earlier answers predate that edit.

The guidance draft stays available for this turn across attempts. Clear it when done. The next accepted player turn or deletion of the latest turn clears it. To try an earlier scene, [fork the story](branches.md).

## Review a suggested move

With **Impersonate**, the composer draft can guide the suggestion. **Edit** replaces the draft and can be undone. With the suggestion panel open, **Send** submits the selected suggestion. Check its viewpoint and whether events have changed since it was created.

## Recover without sending twice

Closing the browser leaves accepted work running. Reopen the branch and check its state. A failed first reply can leave a pending input. Failed regeneration keeps the previous reply. A cancelled continuation discards the unfinished addition. After an interruption, inspect the attempt before choosing a retry.
