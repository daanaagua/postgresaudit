# PostgresAudit Local Handoff

## Safety Boundary

- This handoff does not include production credentials.
- This handoff does not execute production changes.
- This handoff is not uploaded automatically; upload audit.json only if policy allows.
- Treat all recommendations as evidence for review, not automatic remediation.

## Database Summary

- Database: synthetic_store
- Collector version: 0.1.0
- Tables: 1
- Indexes: 1
- Queries: 1
- Findings: 1
- pg_stat_statements: available

## Coverage Notes

- Catalog snapshot is present but empty; schema evidence coverage is missing.

## Top Findings

- **high** expensive_query on `select * from orders where customer_id = $1 order by created_at desc`: mean_exec_time=1200ms, calls=1200, temp_blks_written=64. Recommendation: Run EXPLAIN with representative parameters before index or rewrite work.

## Upload Next Steps

- Review this handoff with the database owner and application owner.
- Upload the validated audit JSON to the project workspace if policy allows.
- Keep credentials out of uploads and tickets.
- Attach approved EXPLAIN outputs as separate evidence before changing indexes or settings.

