# Back up, restore or erase ORE data

<!-- ore:uses operator.data connections.accounts transcripts.jsonl -->

For a full copy, sign in at the local address on the server computer. Open **Settings → Data → Data backup** and choose **Save...** under **Save backup**. Choose **Save** in the dialog. The portable snapshot includes private story content, pictures and saved model keys. Use a nonempty password and keep it separately. Anyone with a blank-password file can open it. ORE cannot recover a lost password.

The snapshot excludes owner credentials, sessions and connector authority. The portable password does not protect the live database or local upgrade snapshots. A ChatGPT account may need to be selected or connected again after moving.

## Read the import review

Import adds distinct identities and can replace overlapping ones after confirmation. Equal names can refer to different records. A matching chat identity replaces that entire chat, including branches absent from the incoming copy. A shared record can change future requests in retained chats. An incoming profile without a key can clear an overlapping key. Check blockers, affected records and every overwrite before confirming. Save a current backup first if you need a recovery point.

## Choose the right scale

For one scene use a branch. To move selected dialogue use [JSONL](transcripts.md). To replace one branch's summaries use [summary files](summaries.md). **Wipe application data** removes all chats, user libraries, keys, pictures and tags and recreates the bundled presets. The owner account and connector settings survive. A browser wipe keeps only the initiating session. An operator wipe signs out all browser sessions.
