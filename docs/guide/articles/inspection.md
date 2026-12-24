# See what the model actually received

<!-- ore:uses budgets.preview prompts.diagnostics lorebooks.inspection -->

For **“Why did it write that?”** open the saved attempt. For **“Will my edit reach the next reply?”** preview the draft. These questions have different evidence.

## Investigate an existing reply

1. In **Chat details → Request inspector**, choose the saved attempt by turn, action, time and status. Several attempts can belong to one turn. A handwritten version has no generation request of its own.
2. Under **Messages**, search for a distinctive phrase. Read the surrounding text, role and order. Look for a conflicting instruction farther down. Check **Context** for the input breakdown and resolved lore.
3. Check the actual model and parameters. Under **Response**, distinguish provider completion from ORE accepting the result. A failed or rejected attempt may open here first. Saved output can be partial.
4. Use **Compare** to put two retained requests side by side. If the selected story was edited later, the original request still describes that earlier attempt.

## Test the next reply

Open **Prompt peek** or choose **Next request** in the inspector. Change an unsent draft to check a trigger. Look for the expected text as well as its source. This preview makes no model call. It shows the request before any further preparation. Stale memory or overflow can still prevent sending. To identify the precise keyword source, ask a connected assistant for a live lore inspection. Historical attempts cannot reconstruct that trace.

**Copy request JSON** can include private dialogue and hidden plot material. For troubleshooting, prefer **Copy debug details** when the story itself is unnecessary. Review anything you share.

Finding a rule in a request establishes that ORE included it. To evaluate what the model does with it, [compare the results](prompt-testing.md).
