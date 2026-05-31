# Privacy and Redaction

Generated files can contain sensitive database structure and workload information. Treat them like internal engineering artifacts.

Review before sharing:

- schema, table, column, index, and constraint names
- normalized query text from `pg_stat_statements`
- EXPLAIN plan filters, join predicates, and relation names
- tenant identifiers, emails, account ids, comments, hostnames, or business-specific literals
- benchmark fixture assumptions

The CLI redacts common sensitive plan literals from EXPLAIN content, but redaction is not a substitute for human review.

Recommended workflow:

1. Generate files locally.
2. Inspect them in an editor.
3. Remove policy-sensitive sections.
4. Validate the remaining JSON.
5. Upload only approved evidence.

