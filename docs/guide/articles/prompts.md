# Control writing style and the sources in a prompt

<!-- ore:uses author-note.marker characters.depth pins.placement generation.instructions summaries.sources -->

The prompt preset is an ordered list of instructions and places where ORE inserts other material. Open **Libraries → Prompts**. Duplicate a working preset before experimenting. Select the intended version in **Chat settings → Generation**.

## Give each block a job

- **Text blocks** tell the model how to write. A reusable direction such as “Show who can reach the door before the player chooses a move” can help across stories.
- **Character** includes the checked parts of the card. Individual field markers can position them separately. Check for accidental duplication. **Persona** supplies the player's identity.
- **Summary**, **Pinned messages** and **Messages** supply compressed history, chosen excerpts and original messages respectively. Messages also provides a home for the Author’s note. Lore uses eligible destinations, without a separate lore marker.
- **Card system prompt** and **Card post-history instructions** each use the card field or that marker's fallback. A card can include `{{original}}` to insert the fallback there. Independent preset text remains active. Name macros `{{char}}` and `{{user}}` expand once in supported authored text. Conversation text stays literal.

Read the role, order and switches. A saved preset can contain advisory warnings. A missing marker can explain why a perfectly good piece of writing never reached the model. Rendered Markdown images, including alt text, are stripped from future model input. Put essential information in ordinary prose.

## Direct the right mode

**Impersonate** has its own included blocks and player instruction. Check a draft with explicit guidance and an empty draft. The Author’s note can enter through Messages. The Character depth note applies to story replies. Opening, continuation and regeneration have their own instructions. Summarization uses a separate memory preset.

## Fix the source of a pattern

If characters keep explaining every pause, try “Do not explain the meaning of a pause after dialogue.” Remove another rule that demands an interpretation after every line. Test whether the pause is now explained through a repeated gesture. Use [a controlled comparison](prompt-testing.md) before declaring the change effective. For a specific character's planned deception, write the act in the [plot](story-planning.md).
