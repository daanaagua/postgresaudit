# Local Companion Commands

The CLI is a local companion for Database Optimization Tool. It prepares evidence for review; it is not a production automation agent.

## Commands

```bash
postgresaudit collect --url "$DATABASE_URL" --out audit.json
postgresaudit validate --file audit.json
postgresaudit handoff --file audit.json --out handoff.md
postgresaudit explain --url "$DATABASE_URL" --query-file slow-query.sql --out explain.json
postgresaudit benchmark-plan --schema schema.sql --original-query before.sql --optimized-query after.sql --environment sandbox --out benchmark.json
postgresaudit benchmark-prepare --spec benchmark.json --dry-run --out fixture-prep.json
postgresaudit benchmark-run --spec benchmark.json --dry-run --out benchmark-artifact.json
```

## Execution Boundaries

- `collect`, `validate`, `handoff`, and `benchmark-plan` do not execute production changes.
- `explain` defaults to non-ANALYZE planning.
- `benchmark-prepare --dry-run` and `benchmark-run --dry-run` do not connect to a database.
- Live benchmark modes require explicit consent and must target sandbox or staging.

