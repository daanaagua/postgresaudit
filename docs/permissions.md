# Permissions

Use a dedicated PostgreSQL role for collection. Do not run the collector as a superuser.

```sql
create role postgresaudit_readonly login password 'replace-with-a-secret';
grant connect on database your_database to postgresaudit_readonly;
grant usage on schema public to postgresaudit_readonly;
grant select on all tables in schema public to postgresaudit_readonly;
alter default privileges in schema public grant select on tables to postgresaudit_readonly;
```

Optional visibility depends on your environment:

- `pg_stat_statements` may require extension installation and role grants.
- managed providers may hide some system views or settings.
- object names can still reveal business information even when values are not collected.

If a signal is unavailable, the CLI should preserve a coverage note instead of pretending the evidence exists.

