# Connect ChatGPT to ORE and choose permissions

<!-- ore:uses connections.plan inspection.requests -->

The desktop connector lets an assistant read and operate saved ORE content through MCP. A ChatGPT **Connection** lets ORE request writing from a model. You can use either independently.

## Connect on the server computer

1. Start ORE and sign in locally. Open **Settings → Access → ChatGPT**.
2. Read the sharing notice and review **Agent permissions**. Access starts off. Even **Read only** allows retrieval of all saved content, including requests and reasoning. Retrieved material goes to OpenAI for processing.
3. Select **Enable ChatGPT access**, choose **Connect to ChatGPT** and install ORE in the desktop app. Keep the ORE server running. In a new local conversation try `@ORE list my chats`.

**Standard** allows creation and editing. Deletion, provider calls, Connection management, preferences, phone access and wiping data have separate controls. **Full access** enables all of them. The API permission can allow unlimited calls, including retries, guidance and memory work. ORE applies these settings without a per-command prompt.

## Give the assistant a precise job

“Read the last three selected turns and tell me what my character knows. No spoilers or edits.” For ongoing work, [define the story brief](story-stewardship.md). The connector operates on saved state. It cannot navigate your browser or grant itself more access.

Signing out of the browser leaves the connector enabled. Revoking access blocks new commands. Accepted work can continue. If a connection drops, check the branch before retrying. A closed desktop transport needs the client to relaunch its bridge. ORE does not queue offline requests.
