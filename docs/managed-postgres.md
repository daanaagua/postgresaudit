# Managed PostgreSQL Notes

Managed PostgreSQL providers can restrict visibility into extensions, settings, host metrics, and privileged catalog views.

Common effects:

- `pg_stat_statements` may be unavailable or require provider-specific setup.
- some settings may be hidden or fixed by the provider.
- superuser-only views are often blocked.
- extension installation can require a separate admin workflow.

The toolkit should still keep useful low-privilege evidence:

- table and index size
- scan counts
- dead-row estimates
- relation and index definitions
- safe EXPLAIN evidence
- explicit coverage notes for missing signals

Do not treat missing managed-provider signals as proof that the database is healthy.

