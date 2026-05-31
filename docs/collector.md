# Collector

`postgresaudit collect` creates a local `audit.json` file from PostgreSQL catalog and statistics views.

```bash
postgresaudit collect --url "$DATABASE_URL" --out audit.json
postgresaudit validate --file audit.json
```

## What It Collects

- database version, size, and selected settings
- table size, estimated live/dead rows, scan counts, and vacuum/analyze timestamps where available
- index size, scan counts, validity, uniqueness, and definitions
- `pg_stat_statements` query metrics when the extension is available
- catalog shape: columns, constraints, foreign keys, relation stats, index definitions, and column statistics
- generated local findings and coverage notes

## What It Does Not Do

- It does not upload files.
- It does not create, drop, or rebuild indexes.
- It does not run `VACUUM`, `ANALYZE`, or `ALTER SYSTEM`.
- It does not grant itself extra privileges.

## Review Before Upload

Open `audit.json` locally. Remove or redact business-sensitive object names, query text, tenant values, comments, hostnames, or other data your policy does not allow you to share.

