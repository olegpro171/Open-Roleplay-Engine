# Writing for the ORE knowledge base

Read [guide ownership](AGENTS.md) first. Write all articles, instructions, editorial search phrases and relevance queries in English. ORE automatically indexes localized feature names from the built-in interface catalogs.

The agent searches the knowledge base in English and explains results in the user's language. Write phrases and test queries that capture the goal, problem or observed behavior without assuming a solution. The agent can try alternative English wording or relevant feature names, then read the matching topics before making recommendations. Searches of messages, lorebooks and other user data use the original language of the content.

## Files and topic IDs

Paths below are relative to `docs/guide/`. Create a directory when its first file is ready.

| Path | Contents |
| --- | --- |
| `articles/<topic>.md` | An English article for readers and MCP |
| `operator/<topic>.md` | An English MCP instruction, standalone or paired with an article |
| [search/approved.json](search/approved.json) | Approved search phrases and optional editorial checks |
| [search/review.json](search/review.json) | Unapproved candidates, available only in explicit local previews |

Every article and instruction in the two Markdown directories ships. Keep drafts elsewhere. The repository exposes all source files, including MCP instructions. Keep secrets out of them.

The filename without `.md` is the stable topic ID. Start with a lowercase Latin letter and use lowercase Latin letters, digits and hyphens. Use the same ID to pair an article with an instruction. Matching a technical topic includes all its facts in MCP. For a task spanning several features, choose a new ID and reference individual facts with `ore:uses`. Use `npm run knowledge:list` to check existing IDs first.

## Markdown and directives

Use UTF-8, one plain-text H1 and a nonempty body. Subheadings, lists, tables and code blocks are supported. Avoid HTML and embedded images. A link such as `[Details](sample-detail.md)` also creates a reference to a file in the same directory. Local anchors and HTTP(S) links without credentials are allowed. The compiler does not fetch external resources.

Put each directive on its own top-level line outside code, lists, quotes and tables. All article directives are optional. Separate IDs with spaces. Repeated directives merge their lists and remove duplicates.

| Supported syntax | Scope and effect |
| --- | --- |
| `<!-- ore:uses prompts.sources lorebooks.scan -->` | Either audience. Include specific technical facts |
| `<!-- ore:related sample-detail -->` | Either audience. Link to existing documents in the same directory by ID. Cycles are allowed. MCP returns direct references and loads a target only on request |
| `<!-- ore:actions inspect_lore analyze_prompt -->` | Instructions only. Reference MCP actions by name, without tool names |
| `<!-- ore:fact lorebooks.scan -->` | Developers only. Open a fact in its technical contract. Join two or more topic-style segments with dots. The first segment names the technical topic |
| `<!-- ore:end -->` | Developers only. Close the current fact. Facts cannot nest |

### Format examples

The following placeholders illustrate an article in `articles/sample-task.md` and an instruction in `operator/sample-task.md`.

```markdown
# Sample task

<!-- ore:uses prompts.sources lorebooks.scan -->

Approved article text goes here.
```

```markdown
# Sample instruction

<!-- ore:uses inspection.preview -->
<!-- ore:actions inspect_lore analyze_prompt -->
<!-- ore:related sample-detail -->

Approved instruction text goes here.
```

The last directive requires `operator/sample-detail.md`. Omit that line until the target exists.

## Search phrases and relevance checks

Use the same JSON format for both search files. This synthetic example assumes the two sample documents above. Search phrases live in these files exclusively. The old `ore:keywords` directive is rejected.

```json
{
  "phrases": [
    {
      "topic": "sample-task",
      "audience": "shared",
      "en": ["sample query", "example wording"]
    },
    {
      "topic": "sample-task",
      "audience": "operator",
      "en": ["sample operator query"]
    }
  ],
  "checks": [
    { "query": "sample query", "topic": "sample-task", "top": 3, "index": "guide" },
    { "query": "sample operator query", "topic": "sample-task", "top": 1 }
  ]
}
```

- A phrase group targets an existing **topic ID**, never a fact ID or an action name. A technical topic accepts phrases even if it has no article. A phrase cannot create a topic.
- `shared` adds phrases to both indexes. It requires a technical topic or an article. `operator` adds them to MCP only and can target any topic, including a standalone instruction.
- Use one group per topic and audience in each file. Supply at least one English phrase in `en`. A phrase can appear under several topics. Include synonyms and alternative wording as separate strings. The catalog rejects additional language fields.
- Queries and phrases are limited to 500 characters. Each phrase needs a searchable word. An exact topic ID comes first. Text matching ignores case, punctuation and common function words and gives extra weight to matching multiword phrases. Prefix matches also count. Check the actual order before proposing a change.
- `checks` is optional. Write each `query` in English. Each example expects `topic` among the first `top` results, from 1 to 10. Use `index` to select `guide` or `mcp` (default). Examples never enter either search index. Validation checks their structure and references. Authors verify the language. Only the relevance command tests the expected rankings.

The owner reviews the exact phrases, bindings, audiences and checks. After approval for publication, move only the agreed entries from `review.json` into `approved.json`, merging with any existing group. Leave undecided entries in review. Run the normal checks again to verify the published combination.

## Local checks

Use the [ORE development setup](../../README.md#develop-locally) and run these commands from the repository root. They read the working tree without starting ORE, contacting a model or changing the installed indexes.

| Command | Result |
| --- | --- |
| `npm run knowledge:list` | Technical and authored topics, fact IDs with their source files and action names grouped by MCP tool |
| `npm run knowledge:check` | Validate Markdown, links, facts, actions and approved catalog structure |
| `npm run knowledge:check -- --review` | Also validate the candidates |
| `npm run knowledge:search -- "Lorebooks"` | Show ranked MCP topic IDs using approved phrases |
| `npm run knowledge:search -- --review "sample query"` | Preview MCP ranking with candidates added to approved phrases |
| `npm run knowledge:search -- --guide --review "sample query"` | Preview the public index. Omit `--review` for the published selection |
| `npm run knowledge:relevance` | Run approved examples and show actual rankings. A missed expectation returns a nonzero exit status |
| `npm run knowledge:relevance -- --review` | Run both sets of examples against the combined preview |
| `npm run knowledge:impact -- develop` | List changed facts and dependent documents compared with a Git revision. Omit `-- develop` to compare with HEAD |

To review a binding, run the same query with and without `--review`. The preview adds all candidates together. A passing result only confirms the specified rank. Authors judge whether a topic is helpful.

After rebuilding and restarting ORE, use `ore_help({search: "Lorebooks"})`, `ore_help({topic: "lorebooks"})` or `ore_help({fact: "lorebooks.scan"})` to inspect the running version. Use `ore_help({action: "inspect_lore"})` for the current action schema. MCP always uses the published selection.
