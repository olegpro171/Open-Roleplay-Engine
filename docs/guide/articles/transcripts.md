# Move a chat with JSONL or keep an exact backup

<!-- ore:uses branches.ownership data.collisions summaries.import -->

Use **Export chat as JSONL** to carry the selected story into a compatible reader or start a new playthrough. Use a [full ORE backup](data.md) to keep alternate responses, exact turn state, memory, settings and request history.

For an independent chat, open **New chat → Import chat**. Review participants before confirming. A missing or ambiguous name can leave a field blank. For a new branch, use **Chat branches → Import**. It inherits the parent chat's settings. Both paths skip card greetings. Check the actual card and book when several share a name.

## Check the last exchange

The format carries messages. ORE pairs player and assistant entries in order. Consecutive speakers can produce empty opposite parts. An unmatched final player message becomes pending, even if you originally considered that turn finished. Read it before choosing **Regenerate** to retry the pending turn.

Export includes archived originals and selected answers. Foreign alternate replies and memories do not become working ORE memory on import. System messages and recognized group chats are rejected. The original file stays unchanged. For a long import, inspect [the memory plan](memory.md) before starting preparation. A summaries file from another branch cannot restore this new branch's memory.
