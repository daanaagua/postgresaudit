# Security Policy

## Supported Boundary

PostgresAudit is a local evidence toolkit. It should not receive or store production credentials in this repository, issues, pull requests, examples, or screenshots.

Supported security expectations:

- The collector should work with a restricted read-only PostgreSQL user.
- Local files are not uploaded automatically.
- `EXPLAIN ANALYZE` requires explicit consent because it runs the query.
- Benchmark live modes require explicit consent and sandbox/staging context.
- Mutation, DDL, and multiple-statement SQL should be rejected by the safe EXPLAIN path.

## Reporting a Vulnerability

Please do not open a public issue containing secrets, exploit details for an active deployment, or private database content.

Use GitHub private vulnerability reporting when available, or contact the maintainer through the support channel linked at:

https://databaseoptimizationtool.com/contact

Include:

- affected command
- expected safety boundary
- observed behavior
- minimal synthetic reproduction
- whether credentials, schema, query text, or hostnames were exposed

## Data Handling

Generated `audit.json`, `explain.json`, benchmark artifacts, and handoff files can contain sensitive database structure or workload information. Review and redact before sharing.

