---
name: {{cli}}-migrate-prompts
description: Move rules and metric descriptions from a hand-written analyst prompt into {{productName}} definitions.
---

# Migrate prompts

1. Split the prompt into fragments: rules ("never…", "always…"), metric descriptions, join hints, examples.
2. For each fragment, `search` for an existing definition. If one exists and disagrees, report the disagreement instead of proposing.
3. Propose missing rules and metrics with `propose_definition`, quoting the fragment in the description.
4. Leave anything that names customer values out; describe it in general terms instead.
