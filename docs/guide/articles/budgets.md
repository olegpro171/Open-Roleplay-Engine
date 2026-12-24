# What to do when a request is too large

<!-- ore:uses memory.tail memory.modes pins.budget lorebooks.budget generation.budget connections.capacity -->

A token is a small unit of text. The complete input includes instructions, card fields, lore, notes, pins, memory, recent messages, the new input and message overhead. The visible length of the latest reply tells you little about the total. ORE uses one local estimator across models. Provider counts can differ.

## Read the denominator

If a Connection has a 32,000-token window and reserves 4,000 for output, its physical input capacity is 28,000. A working **input target** of 20,000 already describes input. Subtracting 4,000 again would leave unnecessary space.

- **Fit input target** aims for the saved target. A configured sending allowance can admit a small excess below its threshold. The physical limit still applies.
- **Maximum compression** uses physical input capacity when managed memory is active. **Cache-first** can set a lower limit. An inactive Summary marker or missing memory preset can bring the saved target back into play.
- The **lore cap** controls which entries enter the request. The total input limit governs whether the resulting request can be sent.

## Free the right space

Open **Request inspector → Context** and find the largest sources. Check pins repeated in Messages, duplicated card fields, old notes, lengthy constant entries and previous swipes. If fixed content alone is too large, compressing the past cannot solve it. For Continue, the entire target turn must fit. With managed memory, the protected tail and full-batch rules can leave too little eligible material to compress.

Trim obsolete directions first. Review [memory settings](memory.md) if older text dominates. Change a Connection limit only if the selected model actually supports it. Check the revised estimate in the same mode before paying for another attempt.
