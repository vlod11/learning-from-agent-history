# Scheduled review prompt

Run `learning-from-agent-history` in review-only mode for the explicitly configured history sources and target agents. Use the last 30 days, existing inventories and the primary ledger. Check copy versions, cross-agent skill map, stale-fact and permission-review candidates. Treat inferred command categories and keyword matches as leads, not proof. Generate a dated report and render the review page, including when there are no proposals; record new proposals as `proposed`. Never apply changes, create links, change permissions, send messages, or schedule another job. Notify only about meaningful findings or a failure.

Before scheduling, replace “explicitly configured history sources and target agents” with the user's approved selection and choose language and artifact mode. Creating or changing a schedule requires an explicit user request and the relevant scheduling tool.
