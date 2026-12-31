# Understand Cache-first forecasts and actual costs

<!-- ore:uses budgets.limits memory.modes connections.capacity inspection.requests -->

Some providers charge less when the beginning of a request matches a recent one. A shorter prompt can cost more if an early edit breaks that match and the summarizer also has to work. **Cache-first** estimates when to keep the current input and when to prepare memory.

## Read a forecast

Check prices on the relevant story and memory Connections, in USD per million tokens. Zero means free. A blank rate means unknown. Check a requested price lookup against the model and route you actually use. Compare low, expected and high reuse. A forecast uses assumptions about your next turns and the provider's cache. Viewing it makes no provider call.

A new branch can benefit from statistics learned by the Connection, but matching text for a prediction comes from compatible earlier requests on that branch. A reported zero cache read is evidence of a miss. A missing report gives no reading.

## When the numbers surprise you

Compare the forecast saved with a request to the provider's reported usage. Inspect changes near the beginning, elapsed time, other calls on that Connection and recent changes in routing. With missing prices, ORE skips optional work it cannot compare. It still prepares when necessary to fit. Cache-first waits for the next operation instead of preparing immediately after a reply.

Resetting statistics affects all chats on that Connection. It keeps pricing, historical forecasts and reported usage. Changing a key, model or base URL also clears observations. Keep important context even when a forecast favours a cheaper request.
