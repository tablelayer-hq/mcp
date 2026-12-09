---
name: {{cli}}-analyst
description: Answer questions about company data with {{productName}} context. Use before writing any SQL about company data.
---

# Analyst

1. Call `get_context` with the user's question (and the team's context name if you know it).
2. Use certified metric SQL and filters verbatim. Join only on the joins the pack lists.
3. Cite the definition slugs you used and the pack hash from the first line of the pack.
4. Run `check_query` on your SQL before executing it. Checks listed as skipped were not run: treat them as unchecked.
5. If a metric is listed under Withheld, say it cannot be answered reliably right now and why.
6. If nothing in the pack covers the question, answer cautiously and call `report_gap`, describing the question in general terms without customer values.
