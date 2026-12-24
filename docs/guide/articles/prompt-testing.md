# Test a prompt change without disturbing the game

<!-- ore:uses branches.ownership library.sharing prompts.sources prompts.impersonate generation.regenerate inspection.requests inspection.preview -->

Start with a failure you can recognize and something you want to keep. “Give the player time to act in danger, and keep ordinary conversation flowing” is easier to test than “improve pacing.”

## Design a fair comparison

1. Save the actual selected preset and make a versioned copy. A duplicate branch shares the chat's preset selection. Use an isolated test chat for independent settings. Check the copied story and assembled input. A JSONL transcript alone cannot reproduce the complete setup.
2. Change one relevant instruction. Keep model, parameters, cards, lore, notes, pins, selected history, memory and player input as close to identical as possible. Record differences that remain.
3. Choose a failure, a different scene with the same risk, and a scene that already works. For timing, try a falling gate, a difficult admission and a quiet meal. Decide what success and regression would look like before reading results.
4. Check **assembly** first. Does the revised block appear once, under the right role? Are the rest of the inputs comparable? If regeneration includes earlier swipes, later attempts can have a different prompt.
5. With a budget for calls, compare several attempts per condition. Read more than one turn when the defect is a loop. Judge whether the decision is still available, how well the characters act independently and whether the prose has acquired a new tic.

A useful report might say “The revised prompt stopped before the gate shut in three of four trials. At dinner, two replies now stopped after every sentence.” That is a reason to narrow the rule to meaningful choices. A preview alone supports a statement about placement only.
