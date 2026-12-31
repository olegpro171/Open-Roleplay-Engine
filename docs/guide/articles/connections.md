# Choose a model and connect it to ORE

<!-- ore:uses operator.permissions memory.reuse budgets.limits data.scope -->

A Connection saves the route to a model, its limits and request settings. In **Libraries → Connections**, choose the type that matches how you access the model.

- **ChatGPT** uses an eligible plan or credits. Choose **Continue with ChatGPT**, select the account and an available model, then save. ORE assembles its own story context. Conversations in the desktop app do not become part of the story. A plan limit stops the operation for explicit retry. ORE does not switch to API billing.
- **OpenAI-compatible API** uses the provider's API base URL, model identifier and key if required. Choose a listed model or enter its ID manually. Changing the base address can require entering the key again. Check the destination before doing so.

Select the saved Connection in **Chat settings → Generation**. A memory preset can name a different summarizer. Without a separate selection, summarization uses the chat Connection. Check which one handled a failed request before adjusting limits.

## If a reply fails

Check the endpoint, account, model, and the [request result](inspection.md). Leave optional parameters unset when you want provider defaults. The provider's reported window and the window you chose can differ. The ChatGPT plan connection uses no configurable output cap. Changing a saved profile can affect other chats.

**Export...** saves a Connection profile. API keys are excluded by default. Only a local session on the server computer offers **Include API key** for an API profile. Use a nonempty password if the file contains private material. Import creates a new record. Reconnect a ChatGPT account locally after moving installations. The [desktop connector](operator.md) has its own setup.
