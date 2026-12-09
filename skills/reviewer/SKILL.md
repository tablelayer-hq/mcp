---
name: {{cli}}-reviewer
description: Review SQL or analysis against {{productName}} definitions before it ships.
---

# Reviewer

1. For each query, call `check_query` and report errors first, then warnings.
2. For each metric used, call `get_definition` and compare aggregate, filters and grain with the SQL.
3. Flag joins that are not approved (`join_path` shows the approved path) and fan-out risks.
4. Do not approve anything that uses a withheld metric.
