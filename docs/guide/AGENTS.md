# Guide ownership

Follow the [project agreement](../../AGENTS.md) and [authoring reference](AUTHORING.md).

- Write one English edition of every article and MCP instruction. Search phrases and example queries may be in English or Russian. The agent explains results in the user's language.
- Guide authors work in a separate Codex project. They own `articles/`, `operator/` and `search/`. This includes all practical recommendations, examples, links, synonyms, query variants, topic associations, audiences and relevance checks, even for technical topics with no article.
- Obtain the ORE owner's explicit approval for the exact editorial changes before creating, editing, renaming, moving, publishing, withdrawing or deleting them. This also covers changes to the review file. Show proposals and diffs separately from technical work. Changes to an approved revision require fresh agreement.
- Keep unapproved article and instruction drafts outside the published directories. Every document in those directories ships. Entries in `search/review.json` are candidates for discussion only. Moving any of them into `search/approved.json` requires explicit approval for publication. File names and passing checks cannot establish consent.
- Development agents maintain technical contracts, fact markup, feature and operation names, indexing, ranking, the catalog format, validation and this technical reference. Report affected editorial materials to the owner when facts or operations change. Preserve their text, mappings and expectations until the owner agrees to a revision.
- Use fact IDs and MCP action names to reference technical details. Run the [local checks](AUTHORING.md#local-checks). Keep synthetic test data outside the published sources. Never encode a practical problem-to-feature choice in a technical test or ranking rule.
