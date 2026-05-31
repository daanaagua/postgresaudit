# Evidence Levels

Evidence levels prevent a rough idea from looking like a validated production result.

| Level | Typical input | Appropriate claim |
| --- | --- | --- |
| problem-only | "dashboard is slow" | A direction for investigation. |
| SQL draft | query text | Query-shape risks and possible next checks. |
| schema-backed | query plus table/index shape | Candidate indexes or rewrites for owner review. |
| plan-backed | EXPLAIN JSON | Planner-backed behavior and validation tasks. |
| collector-backed | `audit.json` | Workload, table, and index history for prioritization. |
| benchmark-backed | staging/sandbox artifact | Before/after comparison outside production. |

High-risk recommendations should include validation steps, rollback thinking, and an owner decision point.

