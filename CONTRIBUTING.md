# Contributing

Thanks for improving PostgresAudit. This repository is intentionally limited to the local toolkit: CLI commands, evidence schemas, synthetic examples, safety docs, and tests.

## Local Setup

```bash
npm install
npm run check
```

## Pull Request Rules

- Keep generated examples synthetic. Do not add customer schema, production SQL, emails, hostnames, credentials, logs, screenshots, or chat transcripts.
- Do not add SaaS backend code, authentication, billing, Cloudflare/D1 configuration, AI provider routes, or production deployment files.
- Preserve the default safety boundary: read-only collection, manual upload, no production writes.
- Add or update tests when changing command behavior, validation contracts, redaction behavior, or benchmark safety checks.
- Keep docs explicit about what is evidence, what is a recommendation, and what still needs owner review.

## Release Notes

Use plain language. Do not claim automatic tuning, guaranteed speedups, zero risk, or production execution unless the feature actually does that and the safety model has been reviewed.

