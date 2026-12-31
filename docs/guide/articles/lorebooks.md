# Make a lorebook entry reach the model

<!-- ore:uses prompts.sources inspection.preview -->

A lorebook supplies pieces of the world when they are useful. A book can hold the laws of a port, a pilot's private motives and a [long-running plot](story-planning.md). Decide which entries need to be present throughout an arc and which only matter when a subject appears.

## Set up one entry

In **Libraries → Lorebooks**, open or create a book and choose **Add entry**. Put the information the model needs in **Lore content**. A title helps you find it. Choose keys or **Constant activation**, set **Priority and placement**, enable the entry and save. Select the book in **Chat settings → Story**. A new chat may inherit a Character's default. An existing chat has its own selection.

For a ferry timetable, try literal keys `ferry` and `east channel`. Test “We take the ferry” in a draft and check resolved lore. Test an unrelated draft too. A previous mention in the scan window can still count. Keep the hidden cause of a blockade available independently if it must govern scenes where nobody mentions the ferry.

## If it is missing, check in this order

1. **Selection.** Is this the right book and entry? Is it enabled with usable content? Check for copies with the same name.
2. **Matching.** Scan depth counts original nonblank messages, including eligible greetings, archived originals and pending input. Zero scans none. Summaries and fixed instructions cannot supply a keyword. Literal keys match substrings. With **Require a secondary-key match** enabled and a populated secondary list, match at least one key from each list. Enter regex patterns one per line. V3 regex mode overrides Constant and ignores ordinary secondary and exclusion keys.
3. **Placement.** After Character needs an included nonempty character source. A field position needs that field. In-history placement needs **Messages**. Placement depth counts outgoing history messages. It is separate from scan depth. There is no extra lorebook marker to add.
4. **Space.** High priority helps an entry get admitted. At equal priority, constants go first. Even constants have to fit the lore cap, including message overhead. A small entry can fit after a large one was excluded. Use **Arrange entries** for insertion order. Raising priority alone does not move prose later in the request.
5. **Special rules.** Recursive scanning can discover new matches through admitted, placeable entries. Imported control lines can limit activation. Context pressure can exclude entries marked `ignore_on_max_context`. World Info settings such as probability or cooldown can be preserved without running. Read the compatibility notices.

## Check the result

Open [Prompt peek or Request inspector](inspection.md). Find the entry in resolved lore and its text among the outgoing messages. For the precise triggering source, ask a connected assistant to inspect lore with the same live draft. A preview never spends an activation. Successful story replies can advance match state. Editing the entry's meaning can reset it.

If the text arrived and the character ignored it, check competing instructions, knowledge and motives. Another keyword cannot improve delivery of text that is already there.
