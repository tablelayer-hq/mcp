---
name: {{cli}}-author
description: Draft a definition (metric, filter, dimension, rule, example) for people to review in {{productName}}.
---

# Author

1. Use `search` and `get_definition` to check that the definition does not exist yet.
2. Use `describe_dataset` and `join_path` to find the fields and joins it needs.
3. Call `propose_definition` with a body: `kind`, `slug`, `name`, a one-sentence `description`, and references as `fld:`/`ds:` keys or `filter:<slug>`.
4. A proposal lands as a suggestion. People review and certify it; never claim it is certified.
