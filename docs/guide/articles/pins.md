# Keep the exact words of a scene

<!-- ore:uses prompts.sources summaries.sources -->

A summary might say “Ivo offered to help.” What matters to Ren is that Ivo said “I'll ask my sister” and carefully avoided promising a seat. Pin the exchange when that distinction is worth preserving in the model's input.

Choose **Pin** on the completed turn. Review **Chat details → Pinned turns**. In **Prompt peek**, check that **Pinned messages** is enabled in the preset and contains the expected turn numbers. The marker groups pinned turns in story order, including archived originals.

- A pin follows the selected reply. Changing the version changes the excerpt. It does not freeze an earlier draft.
- Both nonblank parts of the turn are included, after removal of rendered Markdown images. Neighbouring turns are separate. If a promise is qualified in the next turn, check whether you need that turn as well.
- An overlap with recent **Messages** costs space twice. A pin remains a cost after the original leaves recent history. Unpin scenes whose exact wording has stopped mattering.
- Pinning leaves summary coverage and lore matching alone. During regeneration the target's old reply cannot re-enter through its own pin.

For an ordinary fact such as a paid fare, a correct [summary](summaries.md) often suffices. For a continuing intention, maintain the [active arc](story-planning.md).
