#!/usr/bin/env node
import { Client } from "pg";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const COLLECTOR_VERSION = "0.1.0";

function parseArgs(argv) {
  const [firstArg] = argv;
  const command = firstArg && !firstArg.startsWith("-") ? firstArg : "collect";
  const esSubcommand = command === "es" && argv[1] && !argv[1].startsWith("-") ? argv[1] : "";
  const args = {
    command,
    esSubcommand,
    file: "",
    templateFile: "",
    paramsFile: "",
    index: "",
    queryFile: "",
    benchmarkSpecFile: "",
    out: "",
    url: "",
    includeQueries: true,
    pretty: true,
    dryRun: false,
    analyze: false,
    analyzeConfirmed: false,
    benchmarkConfirmed: false,
    confirmProfile: false,
    originalQueryFile: "",
    optimizedQueryFile: "",
    schemaFile: "",
    targetRows: "1000000",
    environment: "sandbox",
  };
  const startIndex = command === "es" && esSubcommand ? 2 : command === firstArg ? 1 : 0;

  if (!["collect", "validate", "handoff", "explain", "benchmark-plan", "benchmark-prepare", "benchmark-run", "es"].includes(command)) {
    throw new Error(`Unknown command: ${command}`);
  }
  if (command === "es" && !["render-template", "mapping", "profile"].includes(esSubcommand)) {
    throw new Error(`Unknown es command: ${esSubcommand || "(missing)"}`);
  }

  for (let index = startIndex; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--url" || arg === "--connection-string") args.url = argv[++index] ?? "";
    else if (arg === "--file") args.file = argv[++index] ?? "";
    else if (arg === "--template") args.templateFile = argv[++index] ?? "";
    else if (arg === "--params") args.paramsFile = argv[++index] ?? "";
    else if (arg === "--index") args.index = argv[++index] ?? "";
    else if (arg === "--query-file") args.queryFile = argv[++index] ?? "";
    else if (arg === "--spec") args.benchmarkSpecFile = argv[++index] ?? "";
    else if (arg === "--original-query") args.originalQueryFile = argv[++index] ?? "";
    else if (arg === "--optimized-query") args.optimizedQueryFile = argv[++index] ?? "";
    else if (arg === "--schema") args.schemaFile = argv[++index] ?? "";
    else if (arg === "--target-rows") args.targetRows = argv[++index] ?? "";
    else if (arg === "--environment") args.environment = argv[++index] ?? "";
    else if (arg === "--fixture-config") args.fixtureConfigFile = argv[++index] ?? "";
    else if (arg === "--out") args.out = argv[++index] ?? "";
    else if (arg === "--no-queries") args.includeQueries = false;
    else if (arg === "--compact") args.pretty = false;
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--analyze") args.analyze = true;
    else if (arg === "--i-understand-analyze-runs-query") args.analyzeConfirmed = true;
    else if (arg === "--i-understand-benchmark-runs-sql") args.benchmarkConfirmed = true;
    else if (arg === "--confirm-profile") args.confirmProfile = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  args.url ||= command === "es"
    ? process.env.ES_URL ?? ""
    : command === "benchmark-prepare"
      ? process.env.BENCHMARK_DATABASE_URL ?? ""
      : command === "benchmark-run"
      ? process.env.BENCHMARK_DATABASE_URL ?? process.env.DATABASE_URL ?? ""
      : process.env.DATABASE_URL ?? "";
  return args;
}

function printHelp() {
  console.log(`PostgresAudit collector

Usage:
  postgresaudit collect --url "$DATABASE_URL" --out audit.json
  postgresaudit explain --url "$DATABASE_URL" --query-file query.sql --out explain.json
  postgresaudit benchmark-plan --schema schema.sql --original-query before.sql --optimized-query after.sql --target-rows 10000000 --environment sandbox --out benchmark.json
  postgresaudit benchmark-prepare --spec benchmark.json --dry-run --out fixture-prep.json
  postgresaudit benchmark-prepare --spec benchmark.json --url "$BENCHMARK_DATABASE_URL" --i-understand-benchmark-runs-sql --out fixture-prep.json
  postgresaudit benchmark-run --spec benchmark.json --dry-run --out benchmark-artifact.json
  postgresaudit benchmark-run --spec benchmark.json --url "$BENCHMARK_DATABASE_URL" --i-understand-benchmark-runs-sql --out benchmark-artifact.json
  postgresaudit es render-template --template template.json --params params.json --url "$ES_URL"
  postgresaudit es mapping --index products --url "$ES_URL"
  postgresaudit es profile --template template.json --params params.json --index products --url "$ES_URL" --confirm-profile
  postgresaudit validate --file audit.json
  postgresaudit handoff --file audit.json --out handoff.md
  DATABASE_URL="postgres://readonly:pass@host:5432/db" postgresaudit collect

Options:
  --url, --connection-string   PostgreSQL connection string. Defaults to DATABASE_URL.
  --file                       Read collector JSON from file.
  --template                   Read Elasticsearch search template JSON from file.
  --params                     Read Elasticsearch template params JSON from file.
  --index                      Elasticsearch index for mapping/profile commands.
  --query-file                 Read one SELECT or WITH query for safe EXPLAIN capture.
  --spec                       Read a sql-performance-validation-spec-v1 benchmark plan.
  --original-query             Read original SQL for a benchmark plan.
  --optimized-query            Read optimized SQL for a benchmark plan.
  --schema                     Read schema SQL for a benchmark plan, or override schema import for benchmark-prepare.
  --target-rows                Target generated rows for sandbox/staging benchmark planning.
  --environment                Benchmark environment: sandbox, staging, or production_readonly.
  --fixture-config             Optional JSON config for fixture distribution weights.
  --out                        Write collector JSON or handoff markdown to file instead of stdout.
  --no-queries                 Skip pg_stat_statements query collection.
  --compact                    Emit compact JSON.
  --dry-run                    Build a benchmark artifact plan without executing SQL.
  --analyze                    Use EXPLAIN ANALYZE; this runs the query.
  --i-understand-analyze-runs-query
                               Required exact confirmation for --analyze.
  --i-understand-benchmark-runs-sql
                               Required exact confirmation for benchmark-prepare or benchmark-run without --dry-run.
  --confirm-profile            Required for Elasticsearch profile command.

Safety:
  Collector sets statement_timeout and default_transaction_read_only=on.
  Explain defaults to EXPLAIN (FORMAT JSON, BUFFERS), without ANALYZE, so it does not run the user query.
  Explain accepts only one SELECT or WITH statement, allows one trailing semicolon, and rejects mutation/DDL SQL.
  EXPLAIN ANALYZE runs the query and requires --i-understand-analyze-runs-query plus manual review for side-effecting functions.
  benchmark-plan writes a spec only. It does not connect to a database or execute SQL.
  benchmark-prepare --dry-run does not connect to a database. benchmark-prepare without --dry-run imports schema and generates fixture data only in sandbox/staging and requires --i-understand-benchmark-runs-sql.
  benchmark-run --dry-run does not connect to a database. benchmark-run without --dry-run runs only local EXPLAIN ANALYZE in sandbox/staging and requires --i-understand-benchmark-runs-sql.
  ES_URL is used only locally. Local files are not uploaded automatically; review explain.json or es evidence JSON before uploading as evidence.`);
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value) {
  return typeof value === "string";
}

function isNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isBoolean(value) {
  return typeof value === "boolean";
}

function isNullableString(value) {
  return value === null || isString(value);
}

function isNullableNumber(value) {
  return value === null || isNumber(value);
}

function isStringArray(value) {
  return Array.isArray(value) && value.every(isString);
}

function count(value) {
  return Array.isArray(value) ? value.length : 0;
}

function databaseName(audit) {
  return audit.database.database_name ?? audit.database.name ?? "unknown";
}

function collectorVersion(audit) {
  return audit.meta.collector_version ?? "unknown";
}

function pgStatStatementsStatus(audit) {
  const available = audit.database.stats?.pg_stat_statements_available;
  if (available === true) return "available";
  if (available === false) return "unavailable";
  return "unknown";
}

function catalogCounts(audit) {
  if (!isRecord(audit.catalog)) return null;
  return {
    columnsCount: count(audit.catalog.columns),
    constraintsCount: count(audit.catalog.constraints),
    foreignKeysCount: count(audit.catalog.foreign_keys),
    relationStatsCount: count(audit.catalog.relation_stats),
    indexDefinitionsCount: count(audit.catalog.index_definitions),
    columnStatisticsCount: count(audit.catalog.column_statistics),
  };
}

function validateAuditShape(audit) {
  if (!isRecord(audit)) {
    throw new Error("Invalid audit JSON: root must be an object");
  }

  const requiredObjects = ["meta", "database"];
  for (const key of requiredObjects) {
    if (!isRecord(audit[key])) {
      throw new Error(`Invalid audit JSON: ${key} must be an object`);
    }
  }

  const requiredArrays = ["tables", "indexes", "queries", "findings"];
  for (const key of requiredArrays) {
    if (!Array.isArray(audit[key])) {
      throw new Error(`Invalid audit JSON: ${key} must be an array`);
    }
  }

  if (audit.catalog !== undefined) {
    validateCatalogShape(audit.catalog);
  }
}

function validateCatalogShape(catalog) {
  if (!isRecord(catalog)) {
    throw new Error("Invalid audit JSON: catalog must be an object");
  }
  for (const key of ["columns", "constraints", "foreign_keys"]) {
    if (!Array.isArray(catalog[key])) {
      throw new Error(`Invalid audit JSON: catalog.${key} must be an array`);
    }
  }
  for (const key of ["relation_stats", "index_definitions", "column_statistics"]) {
    if (catalog[key] !== undefined && !Array.isArray(catalog[key])) {
      throw new Error(`Invalid audit JSON: catalog.${key} must be an array`);
    }
  }

  if (catalog.relation_stats !== undefined && !catalog.relation_stats.every(isCatalogRelationStat)) {
    throw new Error("Invalid audit JSON: catalog.relation_stats contains invalid rows");
  }
  if (catalog.index_definitions !== undefined && !catalog.index_definitions.every(isCatalogIndexDefinition)) {
    throw new Error("Invalid audit JSON: catalog.index_definitions contains invalid rows");
  }
  if (catalog.column_statistics !== undefined && !catalog.column_statistics.every(isCatalogColumnStatistic)) {
    throw new Error("Invalid audit JSON: catalog.column_statistics contains invalid rows");
  }
}

function isCatalogRelationStat(row) {
  return (
    isRecord(row) &&
    isString(row.schema) &&
    isString(row.table) &&
    isString(row.relkind) &&
    isNumber(row.reltuples) &&
    isNumber(row.relpages) &&
    isString(row.relpersistence) &&
    isBoolean(row.relispartition)
  );
}

function isCatalogIndexDefinition(row) {
  return (
    isRecord(row) &&
    isString(row.schema) &&
    isString(row.table) &&
    isString(row.index) &&
    isString(row.access_method) &&
    isStringArray(row.columns) &&
    isStringArray(row.include_columns) &&
    isStringArray(row.opclasses) &&
    isBoolean(row.is_unique) &&
    isBoolean(row.is_primary) &&
    isBoolean(row.is_valid) &&
    isBoolean(row.is_ready) &&
    isBoolean(row.is_partial) &&
    isNullableString(row.predicate) &&
    isNullableString(row.definition)
  );
}

function isCatalogColumnStatistic(row) {
  return (
    isRecord(row) &&
    isString(row.schema) &&
    isString(row.table) &&
    isString(row.column) &&
    isBoolean(row.inherited) &&
    isNullableNumber(row.null_frac) &&
    isNullableNumber(row.avg_width) &&
    isNullableNumber(row.n_distinct) &&
    isNullableNumber(row.correlation) &&
    isNumber(row.most_common_freqs_count) &&
    isNumber(row.histogram_bounds_count)
  );
}

async function loadAuditFile(file) {
  if (!file) {
    throw new Error("Missing --file");
  }

  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not read ${file}: ${message}`);
  }

  let audit;
  try {
    audit = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in ${file}: ${message}`);
  }

  validateAuditShape(audit);
  return audit;
}

async function loadQueryFile(file) {
  if (!file) {
    throw new Error("Missing --query-file");
  }

  try {
    return await readFile(file, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not read --query-file: ${message}`);
  }
}

function redactCredentials(message) {
  return String(message)
    .replace(/\b(postgres(?:ql)?:\/\/)([^:\s/@]+)(?::([^@\s/]+))?@/gi, (_match, protocol, user) => `${protocol}${user}:<redacted>@`)
    .replace(/\b(https?:\/\/)([^:\s/@]+)(?::([^@\s/]+))?@/gi, "$1<redacted>@")
    .replace(/\bAuthorization\s*:\s*(?:Bearer|ApiKey)\s+[A-Za-z0-9._~+/=-]+/gi, "Authorization: [REDACTED_SECRET]");
}

function redactEsContent(value) {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  return redactCredentials(serialized)
    .replace(/\b(?:Bearer|ApiKey)\s+[A-Za-z0-9._~+/=-]+/gi, "[REDACTED_SECRET]")
    .replace(/("(?:password|secret|token|apiKey|api_key|authorization)"\s*:\s*")([^"]+)(")/gi, "$1[REDACTED_SECRET]$3");
}

async function loadJsonFile(file, label) {
  if (!file) throw new Error(`Missing --${label}`);
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in --${label}: ${message}`);
  }
}

async function loadOptionalBenchmarkFixtureConfig(file) {
  if (!file) return { config: DEFAULT_BENCHMARK_FIXTURE_CONFIG, raw: "" };
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid fixture config in --fixture-config: ${message}`);
  }
  try {
    return { config: normalizeBenchmarkFixtureConfig(JSON.parse(raw)), raw };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid fixture config in --fixture-config: ${message}`);
  }
}

async function esRequest(args, method, path, body = undefined) {
  if (!args.url) throw new Error("Missing --url or ES_URL");
  const baseUrl = args.url.replace(/\/+$/, "");
  const headers = { "Content-Type": "application/json" };
  if (process.env.ES_API_KEY) headers.Authorization = `ApiKey ${process.env.ES_API_KEY}`;
  if (process.env.ES_BEARER_TOKEN) headers.Authorization = `Bearer ${process.env.ES_BEARER_TOKEN}`;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let content;
  try {
    content = JSON.parse(text);
  } catch {
    content = text;
  }
  return {
    ok: response.ok,
    status: response.status,
    content,
  };
}

async function esRenderTemplate(args) {
  const template = await loadJsonFile(args.templateFile, "template");
  const params = await loadJsonFile(args.paramsFile, "params");
  const response = await esRequest(args, "POST", "/_render/template", { source: template, params });
  const redactedContent = redactEsContent(response.content);
  return {
    meta: {
      command: "es render-template",
      collector_version: COLLECTOR_VERSION,
      source: "postgresaudit-cli",
      generated_at: new Date().toISOString(),
    },
    summary: {
      endpoint: "_render/template",
      http_status: response.status,
      ok: response.ok,
    },
    content_hash: createHash("sha256").update(redactedContent).digest("hex"),
    redacted_content: redactedContent,
  };
}

async function esMapping(args) {
  if (!args.index) throw new Error("Missing --index");
  const response = await esRequest(args, "GET", `/${encodeURIComponent(args.index)}/_mapping`);
  const redactedContent = redactEsContent(response.content);
  return {
    meta: { command: "es mapping", collector_version: COLLECTOR_VERSION, source: "postgresaudit-cli", generated_at: new Date().toISOString() },
    summary: { endpoint: "_mapping", index: args.index, http_status: response.status, ok: response.ok },
    content_hash: createHash("sha256").update(redactedContent).digest("hex"),
    redacted_content: redactedContent,
  };
}

async function esProfile(args) {
  if (!args.confirmProfile) throw new Error("Elasticsearch profile requires --confirm-profile because it can run a search locally.");
  if (!args.index) throw new Error("Missing --index");
  const template = await loadJsonFile(args.templateFile, "template");
  const params = await loadJsonFile(args.paramsFile, "params");
  const response = await esRequest(args, "POST", `/${encodeURIComponent(args.index)}/_search/template`, { source: template, params, profile: true });
  const redactedContent = redactEsContent(response.content);
  return {
    meta: { command: "es profile", collector_version: COLLECTOR_VERSION, source: "postgresaudit-cli", generated_at: new Date().toISOString() },
    summary: { endpoint: "_search/template", index: args.index, http_status: response.status, ok: response.ok },
    content_hash: createHash("sha256").update(redactedContent).digest("hex"),
    redacted_content: redactedContent,
  };
}

function redactExplainContent(value) {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  return serialized
    .replace(/\bpostgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[REDACTED_POSTGRES_URI]")
    .replace(/("(?:password|passwd|pwd)"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED_PASSWORD]"')
    .replace(
      /("([A-Za-z0-9_-]*(?:secret|token|private_key|client_secret)[A-Za-z0-9_-]*)"\s*:\s*)"[^"]*"/gi,
      '$1"[REDACTED_SECRET]"',
    )
    .replace(/\b(password|passwd|pwd)\s*=\s*("[^"]*"|'[^']*'|[^\s,;)\]}]+)/gi, "$1=[REDACTED_PASSWORD]")
    .replace(/\b(password|passwd|pwd)\s*:\s*("[^"]*"|'[^']*'|[^\s,;)\]}]+)/gi, "$1: [REDACTED_PASSWORD]")
    .replace(
      /(?:\\?")?(password|passwd|pwd)(?:\\?")?\s*=\s*("[^"]*"|'[^']*'|[^\s,;)\]}]+)/gi,
      "$1=[REDACTED_PASSWORD]",
    )
    .replace(/\bAuthorization\s*:\s*Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Authorization: Bearer [REDACTED_BEARER_TOKEN]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED_BEARER_TOKEN]")
    .replace(/\b((?:x-)?api[-_ ]?key)\s*[:=]\s*("[^"]*"|'[^']*'|[A-Za-z0-9._~+/=-]{16,})/gi, "$1=[REDACTED_API_KEY]")
    .replace(/\b(aws_access_key_id)\s*[:=]\s*("?)(AKIA[0-9A-Z]{16})\2/gi, "$1=[REDACTED_AWS_KEY]")
    .replace(
      /\b(aws_secret_access_key)\s*[:=]\s*("[^"]*"|'[^']*'|[A-Za-z0-9/+=]{32,})/gi,
      "$1=[REDACTED_AWS_SECRET]",
    )
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[REDACTED_EMAIL]")
    .replace(
      /(?:\\?")?([A-Za-z0-9_-]*(?:secret|token|private_key|client_secret)[A-Za-z0-9_-]*)(?:\\?")?\s*=\s*("[^"]*"|'[^']*'|[A-Za-z0-9._~+/=-]{16,})/gi,
      "$1=[REDACTED_SECRET]",
    )
    .replace(
      /\b([A-Za-z0-9_-]*(?:secret|token|private_key|client_secret)[A-Za-z0-9_-]*)\s*[:=]\s*("[^"]*"|'[^']*'|[A-Za-z0-9._~+/=-]{16,})/gi,
      "$1=[REDACTED_SECRET]",
    )
    .replace(/\b(sk|pk)_(?:live|test)_[A-Za-z0-9]{12,}\b/g, "[REDACTED_API_KEY]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[REDACTED_SECRET]")
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{12,}\b/g, "[REDACTED_SECRET]");
}

function parseRedactedJsonOrNull(content) {
  try {
    return JSON.parse(content);
  } catch {
    return null;
  }
}

function startsDollarQuote(sql, index) {
  const rest = sql.slice(index);
  const match = rest.match(/^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/);
  return match ? match[0] : null;
}

function maskSqlCommentsAndStrings(sql) {
  let masked = "";
  let index = 0;

  while (index < sql.length) {
    const char = sql[index];
    const next = sql[index + 1];

    if (char === "-" && next === "-") {
      masked += "  ";
      index += 2;
      while (index < sql.length && sql[index] !== "\n") {
        masked += " ";
        index += 1;
      }
      continue;
    }

    if (char === "/" && next === "*") {
      masked += "  ";
      index += 2;
      while (index < sql.length) {
        const blockChar = sql[index];
        const blockNext = sql[index + 1];
        masked += blockChar === "\n" ? "\n" : " ";
        index += 1;
        if (blockChar === "*" && blockNext === "/") {
          masked += " ";
          index += 1;
          break;
        }
      }
      continue;
    }

    if (char === "'") {
      masked += " ";
      index += 1;
      while (index < sql.length) {
        const quoteChar = sql[index];
        masked += quoteChar === "\n" ? "\n" : " ";
        index += 1;
        if (quoteChar === "'") {
          if (sql[index] === "'") {
            masked += " ";
            index += 1;
            continue;
          }
          break;
        }
      }
      continue;
    }

    if (char === '"') {
      masked += " ";
      index += 1;
      while (index < sql.length) {
        const identChar = sql[index];
        masked += identChar === "\n" ? "\n" : " ";
        index += 1;
        if (identChar === '"') {
          if (sql[index] === '"') {
            masked += " ";
            index += 1;
            continue;
          }
          break;
        }
      }
      continue;
    }

    const dollarTag = startsDollarQuote(sql, index);
    if (dollarTag) {
      masked += " ".repeat(dollarTag.length);
      index += dollarTag.length;
      const closeIndex = sql.indexOf(dollarTag, index);
      const end = closeIndex === -1 ? sql.length : closeIndex + dollarTag.length;
      while (index < end) {
        masked += sql[index] === "\n" ? "\n" : " ";
        index += 1;
      }
      continue;
    }

    masked += char;
    index += 1;
  }

  return masked;
}

function stripTrailingExplainSemicolon(sql, maskedSql) {
  const trimmedMaskedEnd = maskedSql.search(/\s*$/);
  const effectiveEnd = trimmedMaskedEnd === -1 ? maskedSql.length : trimmedMaskedEnd;
  const beforeTrailingWhitespace = maskedSql.slice(0, effectiveEnd);

  if (!beforeTrailingWhitespace.endsWith(";")) {
    return sql.trim();
  }

  return sql.slice(0, beforeTrailingWhitespace.length - 1).trim();
}

function validateExplainSql(rawSql) {
  const sql = rawSql.replace(/^\uFEFF/, "");
  const maskedSql = maskSqlCommentsAndStrings(sql);
  const compactMasked = maskedSql.trim();

  if (!compactMasked) {
    throw new Error("Unsafe EXPLAIN query: --query-file is empty after comments");
  }

  const semicolons = [...compactMasked].filter((char) => char === ";").length;
  if (semicolons > 1 || (semicolons === 1 && !compactMasked.endsWith(";"))) {
    throw new Error("Unsafe EXPLAIN query: only a single statement with one optional trailing semicolon is allowed");
  }

  if (!/^(select|with)\b/i.test(compactMasked)) {
    throw new Error("Unsafe EXPLAIN query: only SELECT or WITH queries are allowed");
  }

  const dangerousKeyword = /\b(insert|update|delete|drop|alter|create|truncate|merge|call|copy|vacuum|analyze|grant|revoke|comment|refresh|cluster|reindex|listen|notify|do|execute)\b/i;
  const dangerousMatch = compactMasked.match(dangerousKeyword);
  if (dangerousMatch) {
    throw new Error(`Unsafe EXPLAIN query: mutation or DDL keyword rejected (${dangerousMatch[1].toLowerCase()})`);
  }

  return stripTrailingExplainSemicolon(sql, maskedSql);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function buildExplainCommand(analyze) {
  return analyze ? "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)" : "EXPLAIN (FORMAT JSON, BUFFERS)";
}

function buildExplainOutput({ querySql, planRows, analyze }) {
  const queryPlan = planRows[0]?.["QUERY PLAN"];
  const content = redactExplainContent(queryPlan);
  const parsedRedactedPlan = parseRedactedJsonOrNull(content);
  const redactedPlanRows = parsedRedactedPlan ? [{ ...planRows[0], "QUERY PLAN": parsedRedactedPlan }] : [];

  return {
    meta: {
      command: "explain",
      generated_at: new Date().toISOString(),
      collector_version: COLLECTOR_VERSION,
      source: "postgresaudit-cli",
    },
    query_sha256: sha256(querySql),
    safety: {
      analyze,
      read_only: true,
      upload_content_path: "content",
    },
    content,
    plan_rows: redactedPlanRows,
  };
}

function createExplainClient(args) {
  return new Client({
    connectionString: args.url,
    application_name: "postgresaudit-explain",
  });
}

async function explain(args, clientFactory = createExplainClient) {
  if (args.analyze && !args.analyzeConfirmed) {
    throw new Error("Safety error: --analyze runs the query and requires --i-understand-analyze-runs-query");
  }
  if (!args.url) {
    throw new Error("Missing --url or DATABASE_URL");
  }

  const rawSql = await loadQueryFile(args.queryFile);
  const querySql = validateExplainSql(rawSql);
  const client = clientFactory(args);

  await client.connect();
  try {
    await client.query("set statement_timeout = '15s'");
    await client.query("set lock_timeout = '2s'");
    await client.query("set default_transaction_read_only = on");

    const explainSql = `${buildExplainCommand(args.analyze)} ${querySql}`;
    const result = await client.query(explainSql);
    return buildExplainOutput({ querySql, planRows: result.rows, analyze: args.analyze });
  } finally {
    await client.end();
  }
}

function parsePositiveInteger(value, label) {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return parsed;
}

function normalizeBenchmarkEnvironment(value) {
  const environment = String(value || "sandbox").trim().toLowerCase();
  if (environment === "production") {
    throw new Error("production benchmark is not supported; use sandbox or staging instead.");
  }
  if (!["sandbox", "staging", "production_readonly"].includes(environment)) {
    throw new Error("Benchmark environment must be sandbox, staging, or production_readonly");
  }
  return environment;
}

async function readRequiredTextFile(file, optionName) {
  if (!file) {
    throw new Error(`Missing --${optionName}`);
  }
  return readFile(file, "utf8");
}

function shellQuoted(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

const DEFAULT_BENCHMARK_FIXTURE_CONFIG = {
  distributions: {
    hotspot_dimension: {
      hot_key_percent: 5,
      hot_row_percent: 80,
    },
    recent_heavy_time_series: {
      recent_days: 30,
      recent_row_percent: 70,
      history_days: 365,
    },
    cross_table_ratio_reference: {},
  },
};

function normalizeBenchmarkFixtureConfig(value) {
  if (!isRecord(value)) throw new Error("fixture config must be a JSON object");
  if (value.version !== undefined && value.version !== "postgresaudit-fixture-config-v1") {
    throw new Error("fixture config version must be postgresaudit-fixture-config-v1");
  }
  const distributions = isRecord(value.distributions) ? value.distributions : {};
  const hotspot = isRecord(distributions.hotspot_dimension) ? distributions.hotspot_dimension : {};
  const recent = isRecord(distributions.recent_heavy_time_series) ? distributions.recent_heavy_time_series : {};
  const ratio = isRecord(distributions.cross_table_ratio_reference) ? distributions.cross_table_ratio_reference : {};
  const normalized = {
    distributions: {
      hotspot_dimension: {
        hot_key_percent: benchmarkFixturePercent(hotspot.hot_key_percent, DEFAULT_BENCHMARK_FIXTURE_CONFIG.distributions.hotspot_dimension.hot_key_percent, "distributions.hotspot_dimension.hot_key_percent"),
        hot_row_percent: benchmarkFixturePercent(hotspot.hot_row_percent, DEFAULT_BENCHMARK_FIXTURE_CONFIG.distributions.hotspot_dimension.hot_row_percent, "distributions.hotspot_dimension.hot_row_percent"),
      },
      recent_heavy_time_series: {
        recent_days: benchmarkFixturePositiveInteger(recent.recent_days, DEFAULT_BENCHMARK_FIXTURE_CONFIG.distributions.recent_heavy_time_series.recent_days, "distributions.recent_heavy_time_series.recent_days"),
        recent_row_percent: benchmarkFixturePercent(recent.recent_row_percent, DEFAULT_BENCHMARK_FIXTURE_CONFIG.distributions.recent_heavy_time_series.recent_row_percent, "distributions.recent_heavy_time_series.recent_row_percent"),
        history_days: benchmarkFixturePositiveInteger(recent.history_days, DEFAULT_BENCHMARK_FIXTURE_CONFIG.distributions.recent_heavy_time_series.history_days, "distributions.recent_heavy_time_series.history_days"),
      },
      cross_table_ratio_reference: {
        ...(ratio.referenced_key_space === undefined ? {} : { referenced_key_space: benchmarkFixturePositiveInteger(ratio.referenced_key_space, undefined, "distributions.cross_table_ratio_reference.referenced_key_space") }),
      },
    },
  };
  if (normalized.distributions.recent_heavy_time_series.history_days < normalized.distributions.recent_heavy_time_series.recent_days) {
    throw new Error("fixture config distributions.recent_heavy_time_series.history_days must be greater than or equal to recent_days");
  }
  return normalized;
}

function benchmarkFixturePercent(value, fallback, label) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1 || value > 99) throw new Error(`fixture config ${label} must be an integer between 1 and 99`);
  return value;
}

function benchmarkFixturePositiveInteger(value, fallback, label) {
  if (value === undefined) {
    if (fallback === undefined) throw new Error(`fixture config ${label} is required`);
    return fallback;
  }
  if (!Number.isInteger(value) || value < 1) throw new Error(`fixture config ${label} must be a positive integer`);
  return value;
}

function buildBenchmarkFixturePlan(schemaSql, targetRows, fixtureConfig = DEFAULT_BENCHMARK_FIXTURE_CONFIG) {
  const tables = parseBenchmarkCreateTables(schemaSql);
  if (tables.length === 0) {
    return {
      plan: {
        mode: "fallback_seed_plan",
        target_rows: targetRows,
        tables: [],
        safety: {
          executes_sql_in_benchmark_plan: false,
          review_required_before_running: true,
        },
      },
      dataGeneration:
        `-- Sandbox/staging only. Review before running. No CREATE DATABASE or production writes are performed by benchmark-plan.\n` +
        `-- No CREATE TABLE statements were parsed, so this fallback only documents the target row count.\n` +
        `select ${targetRows} as planned_target_rows;`,
    };
  }

  const orderedTables = orderBenchmarkTablesForFixture(tables);
  const plannedTables = orderedTables.map((table, index) => ({
    name: table.name,
    insertion_order: index + 1,
    target_rows: targetRows,
    ...(table.foreignKeys.length > 0 ? { foreign_keys: table.foreignKeys.map(plannedBenchmarkForeignKey) } : {}),
    ...(table.checkConstraints.length > 0 ? { check_constraints: table.checkConstraints.map(plannedBenchmarkCheckConstraint) } : {}),
    columns: table.columns.map((column) => plannedBenchmarkColumn(column, targetRows, fixtureConfig)),
  }));

  return {
    plan: {
      mode: "schema_aware_insert_plan",
      target_rows: targetRows,
      tables: plannedTables,
      safety: {
        executes_sql_in_benchmark_plan: false,
        review_required_before_running: true,
        allowed_environments: ["sandbox", "staging"],
      },
    },
    dataGeneration: [
      "-- Sandbox/staging only. Review before running. benchmark-plan emits this fixture SQL but does not execute it.",
      "-- Tune distributions and foreign-key dimensions to match production shape before measured benchmark runs.",
      ...orderedTables.flatMap((table) => [benchmarkCheckConstraintComment(table), benchmarkCrossTableRatioComment(table, targetRows, fixtureConfig), buildBenchmarkTableInsertSql(table, targetRows, fixtureConfig)].filter(Boolean)),
    ].join("\n\n"),
  };
}

function parseBenchmarkCreateTables(schemaSql) {
  const tables = [];
  const tableRegex = /create\s+table\s+(?:if\s+not\s+exists\s+)?((?:"[^"]+"|[a-zA-Z_][\w$]*)(?:\s*\.\s*(?:"[^"]+"|[a-zA-Z_][\w$]*))?)\s*\(/gi;
  let match;
  while ((match = tableRegex.exec(schemaSql)) !== null) {
    const openParenIndex = tableRegex.lastIndex - 1;
    const closeParenIndex = findMatchingParen(schemaSql, openParenIndex);
    if (closeParenIndex < 0) continue;
    const rawName = match[1];
    const tableBody = schemaSql.slice(openParenIndex + 1, closeParenIndex);
    const tableName = normalizeSqlIdentifier(rawName.split(".").at(-1) ?? rawName);
    const columns = parseBenchmarkColumns(tableBody);
    const foreignKeys = parseBenchmarkForeignKeys(tableBody);
    const enumChecks = parseBenchmarkEnumChecks(tableBody);
    const checkConstraints = parseBenchmarkCheckConstraints(tableBody, columns);
    annotateBenchmarkForeignKeyColumns(columns, foreignKeys);
    annotateBenchmarkEnumColumns(columns, enumChecks);
    if (columns.length > 0) tables.push({ name: tableName, rawName, columns, foreignKeys, checkConstraints });
    tableRegex.lastIndex = closeParenIndex + 1;
  }
  return tables;
}

function findMatchingParen(sql, openIndex) {
  let depth = 0;
  let quote = null;
  for (let index = openIndex; index < sql.length; index += 1) {
    const char = sql[index];
    const next = sql[index + 1];
    if (quote) {
      if (char === quote && next === quote) {
        index += 1;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function parseBenchmarkColumns(tableBody) {
  return splitTopLevelCommas(tableBody)
    .map((item) => item.trim())
    .filter(Boolean)
    .filter((item) => !/^(constraint|primary\s+key|foreign\s+key|unique|check|exclude)\b/i.test(item))
    .map((item) => {
      const match = item.match(/^("[^"]+"|[a-zA-Z_][\w$]*)\s+([\s\S]+)$/);
      if (!match) return null;
      const name = normalizeSqlIdentifier(match[1]);
      const definition = match[2].trim();
      return {
        name,
        type: inferBenchmarkColumnType(definition),
        definition,
        references: parseInlineBenchmarkReference(definition),
        enumValues: parseInlineBenchmarkEnumValues(definition, name),
      };
    })
    .filter(Boolean);
}

function parseBenchmarkForeignKeys(tableBody) {
  return splitTopLevelCommas(tableBody)
    .map((item) => item.trim())
    .map((item) => {
      const match = item.match(/^(?:constraint\s+("[^"]+"|[a-zA-Z_][\w$]*)\s+)?foreign\s+key\s*\(([^)]+)\)\s+references\s+((?:"[^"]+"|[a-zA-Z_][\w$]*)(?:\s*\.\s*(?:"[^"]+"|[a-zA-Z_][\w$]*))?)\s*\(([^)]+)\)/i);
      if (!match) return null;
      return {
        columns: splitSqlIdentifierList(match[2]),
        referencedTable: normalizeSqlIdentifier(match[3].split(".").at(-1) ?? match[3]),
        referencedColumns: splitSqlIdentifierList(match[4]),
      };
    })
    .filter(Boolean);
}

function parseInlineBenchmarkReference(definition) {
  const match = definition.match(/\breferences\s+((?:"[^"]+"|[a-zA-Z_][\w$]*)(?:\s*\.\s*(?:"[^"]+"|[a-zA-Z_][\w$]*))?)\s*\(([^)]+)\)/i);
  if (!match) return undefined;
  return {
    table: normalizeSqlIdentifier(match[1].split(".").at(-1) ?? match[1]),
    column: splitSqlIdentifierList(match[2])[0] ?? "id",
  };
}

function parseBenchmarkEnumChecks(tableBody) {
  return splitTopLevelCommas(tableBody)
    .map((item) => item.trim())
    .filter((item) => /^(?:constraint\s+("[^"]+"|[a-zA-Z_][\w$]*)\s+)?check\s*\(/i.test(item))
    .flatMap((item) => parseBenchmarkEnumChecksFromExpression(item));
}

function parseBenchmarkCheckConstraints(tableBody, columns) {
  const columnNames = columns.map((column) => column.name);
  return splitTopLevelCommas(tableBody)
    .map((item) => item.trim())
    .filter(Boolean)
    .flatMap((item, itemIndex) => {
      const tableLevel = item.match(/^(?:constraint\s+("[^"]+"|[a-zA-Z_][\w$]*)\s+)?check\s*\(/i);
      if (tableLevel) {
        return extractBenchmarkCheckExpressions(item).map((expression, expressionIndex) =>
          buildBenchmarkCheckConstraint({
            name: normalizeSqlIdentifier(tableLevel[1] ?? `table_check_${itemIndex + expressionIndex + 1}`),
            expression,
            columnNames,
          }),
        );
      }

      const columnMatch = item.match(/^("[^"]+"|[a-zA-Z_][\w$]*)\s+([\s\S]+)$/);
      if (!columnMatch) return [];
      const columnName = normalizeSqlIdentifier(columnMatch[1]);
      return extractBenchmarkCheckExpressions(columnMatch[2]).map((expression, expressionIndex) =>
        buildBenchmarkCheckConstraint({
          name: expressionIndex === 0 ? `${columnName}_check` : `${columnName}_check_${expressionIndex + 1}`,
          expression,
          columnNames,
          fallbackColumns: [columnName],
        }),
      );
    });
}

function buildBenchmarkCheckConstraint({ name, expression, columnNames, fallbackColumns = [] }) {
  const enumChecks = parseBenchmarkEnumChecksFromExpression(expression);
  const referencedColumns = referencedBenchmarkCheckColumns(expression, columnNames);
  return {
    name,
    expression,
    columns: referencedColumns.length > 0 ? referencedColumns : fallbackColumns,
    kind: enumChecks.length > 0 ? "enum_distribution" : "complex_check",
  };
}

function extractBenchmarkCheckExpressions(value) {
  const expressions = [];
  const regex = /\bcheck\s*\(/gi;
  let match;
  while ((match = regex.exec(value)) !== null) {
    const openParenIndex = value.indexOf("(", match.index);
    if (openParenIndex < 0) continue;
    const closeParenIndex = findMatchingParen(value, openParenIndex);
    if (closeParenIndex < 0) continue;
    expressions.push(value.slice(openParenIndex + 1, closeParenIndex).trim());
    regex.lastIndex = closeParenIndex + 1;
  }
  return expressions;
}

function referencedBenchmarkCheckColumns(expression, columnNames) {
  return columnNames.filter((columnName) => {
    const escaped = escapeRegExp(columnName);
    return new RegExp(`(?<![a-zA-Z0-9_$])"?${escaped}"?(?![a-zA-Z0-9_$])`, "i").test(expression);
  });
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseInlineBenchmarkEnumValues(definition, columnName) {
  return parseBenchmarkEnumChecksFromExpression(definition).find((item) => item.column === columnName)?.values;
}

function parseBenchmarkEnumChecksFromExpression(expression) {
  const checks = [];
  const regex = /(?:"([^"]+)"|([a-zA-Z_][\w$]*))\s+in\s*\(([^)]*)\)/gi;
  let match;
  while ((match = regex.exec(expression)) !== null) {
    const values = parseBenchmarkSqlStringList(match[3]);
    if (values.length === 0) continue;
    checks.push({ column: normalizeSqlIdentifier(match[1] ?? match[2]), values });
  }
  return checks;
}

function parseBenchmarkSqlStringList(value) {
  return splitTopLevelCommas(value)
    .map((item) => item.trim())
    .map((item) => {
      const match = item.match(/^'((?:''|[^'])*)'(?:\s*::\s*[a-zA-Z_][\w$]*)?$/);
      return match ? match[1].replaceAll("''", "'") : null;
    })
    .filter(Boolean);
}

function splitSqlIdentifierList(value) {
  return splitTopLevelCommas(value).map((item) => normalizeSqlIdentifier(item.trim())).filter(Boolean);
}

function annotateBenchmarkForeignKeyColumns(columns, foreignKeys) {
  for (const foreignKey of foreignKeys) {
    foreignKey.columns.forEach((columnName, index) => {
      const column = columns.find((item) => item.name === columnName);
      if (!column) return;
      column.references = {
        table: foreignKey.referencedTable,
        column: foreignKey.referencedColumns[index] ?? foreignKey.referencedColumns[0] ?? "id",
      };
    });
  }
}

function annotateBenchmarkEnumColumns(columns, enumChecks) {
  for (const enumCheck of enumChecks) {
    const column = columns.find((item) => item.name === enumCheck.column);
    if (!column) continue;
    column.enumValues = enumCheck.values;
  }
}

function orderBenchmarkTablesForFixture(tables) {
  const byName = new Map(tables.map((table) => [table.name, table]));
  const ordered = [];
  const visiting = new Set();
  const visited = new Set();

  function visit(table) {
    if (visited.has(table.name)) return;
    if (visiting.has(table.name)) return;
    visiting.add(table.name);
    for (const dependency of benchmarkTableDependencies(table)) {
      const referencedTable = byName.get(dependency);
      if (referencedTable) visit(referencedTable);
    }
    visiting.delete(table.name);
    visited.add(table.name);
    ordered.push(table);
  }

  for (const table of tables) visit(table);
  return ordered;
}

function benchmarkTableDependencies(table) {
  return Array.from(new Set(table.columns.map((column) => column.references?.table).filter(Boolean)));
}

function plannedBenchmarkColumn(column, targetRows, fixtureConfig) {
  const role = inferBenchmarkColumnRole(column);
  const distribution = benchmarkColumnDistribution(column, role, targetRows, fixtureConfig);
  return {
    name: column.name,
    type: column.type,
    role,
    ...(column.references ? { references: column.references } : {}),
    ...(distribution ? { distribution } : {}),
  };
}

function plannedBenchmarkForeignKey(foreignKey) {
  return {
    columns: foreignKey.columns,
    referenced_table: foreignKey.referencedTable,
    referenced_columns: foreignKey.referencedColumns,
    composite: foreignKey.columns.length > 1 || foreignKey.referencedColumns.length > 1,
    column_pairs: foreignKey.columns.map((column, index) => ({
      column,
      referenced_column: foreignKey.referencedColumns[index] ?? foreignKey.referencedColumns[0] ?? "id",
    })),
  };
}

function plannedBenchmarkCheckConstraint(checkConstraint) {
  const reviewRequired = checkConstraint.kind !== "enum_distribution";
  return {
    name: checkConstraint.name,
    expression: checkConstraint.expression,
    columns: checkConstraint.columns,
    kind: checkConstraint.kind,
    fixture_generation: {
      status: reviewRequired ? "review_required" : "derived",
      review_required: reviewRequired,
      reason: reviewRequired
        ? "Non-enum CHECK constraints can include cross-column or expression logic; review generated fixture SQL before benchmark-prepare."
        : "Enum CHECK values are converted into fixture distribution values.",
    },
  };
}

function benchmarkCheckConstraintComment(table) {
  const checks = Array.isArray(table.checkConstraints) ? table.checkConstraints.filter((check) => check.kind !== "enum_distribution") : [];
  if (checks.length === 0) return null;
  return [
    `-- CHECK constraints detected for ${table.name}: ${checks.map((check) => check.name).join(", ")}`,
    "-- Review generated fixture data against these non-enum CHECK constraints before running benchmark-prepare.",
  ].join("\n");
}

function benchmarkCrossTableRatioComment(table, targetRows, fixtureConfig) {
  const foreignKeyColumns = table.columns.filter((column) => column.references);
  if (foreignKeyColumns.length === 0) return null;
  const referencedKeySpace = benchmarkReferenceKeySpace(targetRows, fixtureConfig);
  const childRowsPerReferencedKey = Math.ceil(targetRows / referencedKeySpace);
  return [
    `-- Cross-table ratio hints for ${table.name}:`,
    ...foreignKeyColumns.map(
      (column) =>
        `-- ${column.name} -> ${column.references.table}.${column.references.column} uses ${referencedKeySpace} referenced keys; approx ${childRowsPerReferencedKey} child rows per key. Review against production cardinality.`,
    ),
  ].join("\n");
}

function splitTopLevelCommas(value) {
  const parts = [];
  let start = 0;
  let depth = 0;
  let quote = null;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    const next = value[index + 1];
    if (quote) {
      if (char === quote && next === quote) {
        index += 1;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(value.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
}

function normalizeSqlIdentifier(value) {
  return String(value).trim().replace(/^"|"$/g, "").replaceAll('""', '"');
}

function inferBenchmarkColumnType(definition) {
  const lower = definition.toLowerCase();
  if (/^double\s+precision\b/.test(lower)) return "double precision";
  if (/^timestamp\s+with\s+time\s+zone\b/.test(lower)) return "timestamp with time zone";
  if (/^timestamp\s+without\s+time\s+zone\b/.test(lower)) return "timestamp without time zone";
  const match = lower.match(/^[a-zA-Z_][\w]*(?:\s*\([^)]*\))?/);
  return match ? match[0] : "unknown";
}

function inferBenchmarkColumnRole(column) {
  const name = column.name.toLowerCase();
  const definition = column.definition.toLowerCase();
  const type = column.type.toLowerCase();
  if (column.references) return "foreign_key_reference";
  if (column.enumValues?.length > 0) return "enum_distribution";
  if (name === "id" || /\bprimary\s+key\b/.test(definition)) return "sequential_id";
  if (/_id$/.test(name)) return "dimension_reference";
  if (/date|time|timestamp/.test(type) || /(created|updated|published|time|date)_?at$/.test(name)) return "time_series";
  if (/^(status|state|type|category|segment|tier|level)$/i.test(name)) return "enum_distribution";
  if (/numeric|decimal|double|real|float|int|serial|money/.test(type)) return "numeric_distribution";
  if (/bool/.test(type)) return "boolean_toggle";
  if (/text|char|uuid/.test(type)) return "label_distribution";
  if (/json/.test(type)) return "json_stub";
  return "constant_stub";
}

function buildBenchmarkTableInsertSql(table, targetRows, fixtureConfig) {
  const columns = table.columns;
  const dimensionRows = benchmarkReferenceKeySpace(targetRows, fixtureConfig);
  const columnList = columns.map((column) => quoteSqlIdentifier(column.name)).join(", ");
  const expressions = columns.map((column) => `  ${benchmarkColumnExpression(column, dimensionRows, fixtureConfig)} as ${quoteSqlIdentifier(column.name)}`).join(",\n");
  return [
    `-- ${table.name}: planned ${targetRows} rows`,
    `insert into ${quoteSqlIdentifier(table.name)} (${columnList})`,
    "select",
    expressions,
    `from generate_series(1, ${targetRows}) as gs;`,
  ].join("\n");
}

function benchmarkReferenceKeySpace(targetRows, fixtureConfig) {
  const configured = fixtureConfig?.distributions?.cross_table_ratio_reference?.referenced_key_space;
  const base = Number.isInteger(configured) ? configured : Math.ceil(targetRows / 100);
  return Math.max(1, Math.min(targetRows, base));
}

function benchmarkColumnExpression(column, dimensionRows, fixtureConfig) {
  const role = inferBenchmarkColumnRole(column);
  const type = column.type.toLowerCase();
  if (role === "sequential_id") return "gs";
  if (role === "dimension_reference" || role === "foreign_key_reference") return benchmarkDimensionExpression(column, dimensionRows, fixtureConfig);
  if (role === "time_series" && /^date\b/.test(type)) return benchmarkDateSeriesExpression(fixtureConfig);
  if (role === "time_series") return benchmarkTimestampSeriesExpression(fixtureConfig);
  if (role === "enum_distribution") return benchmarkEnumExpression(column);
  if (role === "numeric_distribution") return "(10 + (gs % 100000) / 10.0)";
  if (role === "boolean_toggle") return "(gs % 2 = 0)";
  if (role === "label_distribution" && /^uuid\b/.test(type)) return "('00000000-0000-0000-0000-' || lpad((gs % 1000000000000)::text, 12, '0'))::uuid";
  if (role === "label_distribution") return `concat(${sqlStringLiteral(column.name)}, '_', gs)`;
  if (role === "json_stub" && type === "json") return "'{}'::json";
  if (role === "json_stub") return "'{}'::jsonb";
  return "null";
}

function benchmarkDimensionExpression(column, dimensionRows, fixtureConfig) {
  if (!isHotspotDimensionColumn(column)) return `((gs - 1) % ${dimensionRows}) + 1`;
  const config = fixtureConfig.distributions.hotspot_dimension;
  const hotKeyRows = Math.max(1, Math.ceil(dimensionRows * (config.hot_key_percent / 100)));
  return `case when ${benchmarkPercentCondition(config.hot_row_percent)} then ((gs - 1) % ${hotKeyRows}) + 1 else ((gs - 1) % ${dimensionRows}) + 1 end`;
}

function benchmarkDateSeriesExpression(fixtureConfig) {
  const config = fixtureConfig.distributions.recent_heavy_time_series;
  return `case when ${benchmarkPercentCondition(config.recent_row_percent)} then current_date - ((gs % ${config.recent_days})::int) else current_date - ((gs % ${config.history_days})::int) end`;
}

function benchmarkTimestampSeriesExpression(fixtureConfig) {
  const config = fixtureConfig.distributions.recent_heavy_time_series;
  return `case when ${benchmarkPercentCondition(config.recent_row_percent)} then now() - ((gs % ${config.recent_days}) * interval '1 day') else now() - ((gs % ${config.history_days}) * interval '1 day') end`;
}

function benchmarkPercentCondition(percent) {
  if (percent % 10 === 0) return `(gs % 10) < ${percent / 10}`;
  return `(gs % 100) < ${percent}`;
}

function benchmarkColumnDistribution(column, role, targetRows, fixtureConfig) {
  if (role === "enum_distribution") return { values: benchmarkEnumValues(column) };
  if (role === "foreign_key_reference" && column.references) {
    const referencedKeySpace = benchmarkReferenceKeySpace(targetRows, fixtureConfig);
    return {
      strategy: "cross_table_ratio_reference",
      referenced_table: column.references.table,
      referenced_column: column.references.column,
      referenced_key_space: referencedKeySpace,
      child_rows_per_referenced_key: Math.ceil(targetRows / referencedKeySpace),
      review_required: true,
    };
  }
  if (role === "dimension_reference" && isHotspotDimensionColumn(column)) {
    const config = fixtureConfig.distributions.hotspot_dimension;
    return {
      strategy: "hotspot_dimension",
      hot_key_percent: config.hot_key_percent,
      hot_row_percent: config.hot_row_percent,
    };
  }
  if (role === "time_series") {
    const config = fixtureConfig.distributions.recent_heavy_time_series;
    return {
      strategy: "recent_heavy_time_series",
      recent_days: config.recent_days,
      recent_row_percent: config.recent_row_percent,
      history_days: config.history_days,
    };
  }
  return null;
}

function isHotspotDimensionColumn(column) {
  const name = String(column?.name ?? "").toLowerCase();
  return name !== "id" && /(?:^|_)(tenant|user|customer|account|merchant|store|device|session|org|organization)_?id$/.test(name);
}

function benchmarkEnumValues(column) {
  if (column && typeof column === "object" && Array.isArray(column.enumValues) && column.enumValues.length > 0) return column.enumValues;
  const normalized = String(column?.name ?? column).toLowerCase();
  if (normalized === "status" || normalized === "state") return ["active", "pending", "archived", "cancelled"];
  if (normalized === "level" || normalized === "tier") return ["low", "medium", "high", "critical"];
  if (normalized === "category" || normalized === "type") return ["primary", "secondary", "seasonal", "legacy"];
  if (normalized === "segment") return ["consumer", "business", "enterprise", "trial"];
  return ["value_a", "value_b", "value_c", "value_d"];
}

function benchmarkEnumExpression(column) {
  const values = benchmarkEnumValues(column);
  return [
    `case (gs % ${values.length})`,
    ...values.map((value, index) => `  when ${index} then ${sqlStringLiteral(value)}`),
    `  else ${sqlStringLiteral(values[0])}`,
    "end",
  ].join(" ");
}

function quoteSqlIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function sqlStringLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function buildBenchmarkPlan(args) {
  const environment = normalizeBenchmarkEnvironment(args.environment);
  const targetRows = parsePositiveInteger(args.targetRows || "1000000", "--target-rows");
  const [schemaSql, originalSql, optimizedSql, fixtureConfigInput] = await Promise.all([
    readRequiredTextFile(args.schemaFile, "schema"),
    readRequiredTextFile(args.originalQueryFile, "original-query"),
    readRequiredTextFile(args.optimizedQueryFile, "optimized-query"),
    loadOptionalBenchmarkFixtureConfig(args.fixtureConfigFile),
  ]);
  const fixturePlan = buildBenchmarkFixturePlan(schemaSql, targetRows, fixtureConfigInput.config);

  return {
    version: "sql-performance-validation-spec-v1",
    created_at: new Date().toISOString(),
    environment,
    target_rows: targetRows,
    inputs: {
      schema_file: args.schemaFile,
      original_query_file: args.originalQueryFile,
      optimized_query_file: args.optimizedQueryFile,
      schema_sha256: sha256(schemaSql),
      original_query_sha256: sha256(originalSql),
      optimized_query_sha256: sha256(optimizedSql),
      ...(args.fixtureConfigFile ? { fixture_config_file: args.fixtureConfigFile, fixture_config_sha256: sha256(fixtureConfigInput.raw) } : {}),
    },
    execution_boundary: {
      web_executes_sql: false,
      local_companion_plan_only: true,
      database_connection_required_for_this_command: false,
      allowed_execution_environments: ["sandbox", "staging"],
      production_readonly_note:
        "production_readonly can only be used for later read-only evidence capture. This command never runs SQL.",
    },
    fixture_plan: fixturePlan.plan,
    scripts: {
      schema_import: `psql "$BENCHMARK_DATABASE_URL" --set ON_ERROR_STOP=1 --file ${shellQuoted(args.schemaFile)}`,
      data_generation: fixturePlan.dataGeneration,
      before_query: `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) -- original query from ${args.originalQueryFile}`,
      after_query: `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) -- optimized query from ${args.optimizedQueryFile}`,
      artifact_output: "postgresaudit-sql-benchmark-artifact.json",
    },
    run_policy: {
      warmup_runs: 2,
      measured_runs: 5,
      statement_timeout: "30s",
      compare:
        "Use median execution_time_ms and buffer/temp block movement. Mark inconclusive when variance is high or evidence is incomplete.",
    },
    metrics: [
      "planning_time_ms",
      "execution_time_ms",
      "shared_hit_blocks",
      "shared_read_blocks",
      "temp_read_blocks",
      "temp_written_blocks",
      "rows_returned",
      "scan_types",
      "join_types",
    ],
    artifact_contract: {
      version: "sql-performance-validation-artifact-v1",
      required_sections: ["before", "after", "summary", "environment", "redaction"],
      verdicts: ["passed", "failed", "inconclusive"],
    },
  };
}

function validateBenchmarkSpecShape(spec) {
  if (!isRecord(spec)) {
    throw new Error("Benchmark spec must be a JSON object");
  }
  if (spec.version !== "sql-performance-validation-spec-v1") {
    throw new Error("Benchmark spec version must be sql-performance-validation-spec-v1");
  }
  normalizeBenchmarkEnvironment(spec.environment);
  parsePositiveInteger(spec.target_rows, "spec.target_rows");
  if (!isRecord(spec.inputs)) {
    throw new Error("Benchmark spec is missing inputs");
  }
  if (!isRecord(spec.execution_boundary) || spec.execution_boundary.web_executes_sql !== false) {
    throw new Error("Benchmark spec must declare that the web app does not execute SQL");
  }
  if (!isRecord(spec.scripts)) {
    throw new Error("Benchmark spec is missing scripts");
  }
  for (const scriptName of ["schema_import", "data_generation", "before_query", "after_query"]) {
    if (!isString(spec.scripts[scriptName])) {
      throw new Error(`Benchmark spec is missing scripts.${scriptName}`);
    }
  }
}

function createBenchmarkClient(args) {
  return new Client({
    connectionString: args.url,
    application_name: "postgresaudit-benchmark-run",
  });
}

async function buildBenchmarkPrepareArtifact(args, clientFactory = createBenchmarkClient) {
  const spec = await loadJsonFile(args.benchmarkSpecFile, "spec");
  validateBenchmarkSpecShape(spec);
  const targetRows = parsePositiveInteger(spec.target_rows, "spec.target_rows");
  const environment = normalizeBenchmarkEnvironment(spec.environment);
  const context = {
    environment,
    targetRows,
    specSha256: sha256(JSON.stringify(spec)),
  };

  if (args.dryRun) {
    return buildDryRunBenchmarkPrepareArtifact(spec, context);
  }

  return buildLiveBenchmarkPrepareArtifact(args, spec, context, clientFactory);
}

function summarizeBenchmarkFixturePlan(fixturePlan) {
  const plan = fixturePlan && typeof fixturePlan === "object" ? fixturePlan : {};
  const tables = Array.isArray(plan.tables) ? plan.tables : [];
  const distributionStrategies = new Set();
  const columnRoleCounts = {};

  for (const table of tables) {
    const columns = Array.isArray(table?.columns) ? table.columns : [];
    for (const column of columns) {
      const role = typeof column?.role === "string" ? column.role : "";
      if (role) columnRoleCounts[role] = (columnRoleCounts[role] || 0) + 1;
      const strategy = typeof column?.distribution?.strategy === "string" ? column.distribution.strategy : "";
      if (strategy) distributionStrategies.add(strategy);
    }
  }

  return {
    mode: typeof plan.mode === "string" ? plan.mode : "unknown",
    target_rows: Number.isInteger(Number(plan.target_rows)) && Number(plan.target_rows) > 0 ? Number(plan.target_rows) : undefined,
    table_count: tables.length,
    distribution_strategies: Array.from(distributionStrategies).sort(),
    column_role_counts: columnRoleCounts,
  };
}

function buildDryRunBenchmarkPrepareArtifact(spec, context) {
  return {
    version: "sql-performance-fixture-prep-artifact-v1",
    created_at: new Date().toISOString(),
    dry_run: true,
    source_spec: {
      version: spec.version,
      environment: context.environment,
      target_rows: context.targetRows,
      spec_sha256: context.specSha256,
      schema_sha256: spec.inputs.schema_sha256,
    },
    execution_boundary: {
      web_executes_sql: false,
      local_companion_writes_database: false,
      database_connection_required_for_this_command: false,
      dry_run_only: true,
      production_execution_allowed: false,
    },
    environment: {
      requested: context.environment,
      target_rows: context.targetRows,
      database_url_required: false,
    },
    fixture_plan_summary: summarizeBenchmarkFixturePlan(spec.fixture_plan),
    steps: [
      {
        id: "schema_import",
        status: "planned",
        command: spec.scripts.schema_import,
      },
      {
        id: "data_generation",
        status: "planned",
        sql_sha256: sha256(spec.scripts.data_generation),
        target_rows: context.targetRows,
      },
      {
        id: "fixture_ready",
        status: "planned",
      },
    ],
    summary: {
      verdict: "planned",
      reason: "dry_run_only_no_sql_executed",
      evidence_complete: false,
      next_step:
        "Run benchmark-prepare only against an approved sandbox or staging database before benchmark-run.",
    },
    redaction: {
      sql_text_included: false,
      stored_content: "file paths, hashes, and preparation metadata only",
      review_required_before_upload: true,
    },
  };
}

async function buildLiveBenchmarkPrepareArtifact(args, spec, context, clientFactory = createBenchmarkClient) {
  if (!args.benchmarkConfirmed) {
    throw new Error(
      "Safety error: benchmark-prepare without --dry-run writes schema/data and requires --i-understand-benchmark-runs-sql",
    );
  }
  if (!["sandbox", "staging"].includes(context.environment)) {
    throw new Error("benchmark-prepare live execution is allowed only for sandbox or staging specs.");
  }
  if (!args.url) {
    throw new Error("Missing --url or BENCHMARK_DATABASE_URL for benchmark-prepare live execution");
  }

  const schemaFile = args.schemaFile || spec.inputs.schema_file;
  const schemaSql = await readRequiredTextFile(schemaFile, "schema");
  const dataGenerationSql = String(spec.scripts.data_generation || "").trim();
  if (!dataGenerationSql) {
    throw new Error("Benchmark spec is missing non-empty scripts.data_generation");
  }

  const statementTimeout = statementTimeoutLiteral(spec.run_policy?.statement_timeout ?? "30s");
  const client = clientFactory(args);

  await client.connect();
  try {
    await client.query(`set statement_timeout = '${statementTimeout}'`);
    await client.query("set lock_timeout = '5s'");
    await client.query("begin");
    await client.query(schemaSql);
    await client.query(dataGenerationSql);
    await client.query("commit");

    return {
      version: "sql-performance-fixture-prep-artifact-v1",
      created_at: new Date().toISOString(),
      dry_run: false,
      source_spec: {
        version: spec.version,
        environment: context.environment,
        target_rows: context.targetRows,
        spec_sha256: context.specSha256,
        schema_sha256: spec.inputs.schema_sha256,
      },
      execution_boundary: {
        web_executes_sql: false,
        local_companion_writes_database: true,
        database_connection_required_for_this_command: true,
        dry_run_only: false,
        production_execution_allowed: false,
      },
      environment: {
        requested: context.environment,
        target_rows: context.targetRows,
        database_url_required: true,
      },
      fixture_plan_summary: summarizeBenchmarkFixturePlan(spec.fixture_plan),
      steps: [
        {
          id: "schema_import",
          status: "executed",
          schema_file: schemaFile,
          schema_sha256: sha256(schemaSql),
        },
        {
          id: "data_generation",
          status: "executed",
          sql_sha256: sha256(dataGenerationSql),
          target_rows: context.targetRows,
        },
        {
          id: "fixture_ready",
          status: "completed",
        },
      ],
      summary: {
        verdict: "completed",
        reason: "sandbox_fixture_prepared",
        evidence_complete: true,
        next_step: "Run benchmark-run against this prepared sandbox/staging database.",
      },
      redaction: {
        sql_text_included: false,
        stored_content: "file paths, hashes, and execution statuses only",
        review_required_before_upload: true,
      },
    };
  } catch (error) {
    try {
      await client.query("rollback");
    } catch {
      // Preserve the original schema/data generation error.
    }
    throw error;
  } finally {
    await client.end();
  }
}

async function buildBenchmarkRunArtifact(args, clientFactory = createBenchmarkClient) {
  const spec = await loadJsonFile(args.benchmarkSpecFile, "spec");
  validateBenchmarkSpecShape(spec);
  const targetRows = parsePositiveInteger(spec.target_rows, "spec.target_rows");
  const environment = normalizeBenchmarkEnvironment(spec.environment);
  if (!args.dryRun) return buildMeasuredBenchmarkRunArtifact(args, spec, { environment, targetRows }, clientFactory);

  return {
    version: "sql-performance-validation-artifact-v1",
    created_at: new Date().toISOString(),
    dry_run: true,
    source_spec: {
      version: spec.version,
      environment,
      target_rows: targetRows,
      spec_sha256: sha256(JSON.stringify(spec)),
      schema_sha256: spec.inputs.schema_sha256,
      original_query_sha256: spec.inputs.original_query_sha256,
      optimized_query_sha256: spec.inputs.optimized_query_sha256,
    },
    execution_boundary: {
      web_executes_sql: false,
      local_companion_executed_sql: false,
      database_connection_required_for_this_command: false,
      dry_run_only: true,
      production_execution_allowed: false,
      note:
        "This dry-run artifact is upload-compatible planning evidence only. It contains no timing proof and must stay inconclusive until sandbox or staging evidence is captured.",
    },
    environment: {
      requested: environment,
      target_rows: targetRows,
      database_url_required: false,
    },
    fixture_plan_summary: summarizeBenchmarkFixturePlan(spec.fixture_plan),
    steps: [
      { id: "schema_import", status: "planned", command: spec.scripts.schema_import },
      { id: "data_generation", status: "planned", command: spec.scripts.data_generation },
      { id: "before_query", status: "planned", command: spec.scripts.before_query },
      { id: "after_query", status: "planned", command: spec.scripts.after_query },
      {
        id: "artifact_capture",
        status: "planned",
        command: spec.scripts.artifact_output ?? "postgresaudit-sql-benchmark-artifact.json",
      },
    ],
    before: {
      status: "not_executed",
      metrics: null,
      evidence: [],
    },
    after: {
      status: "not_executed",
      metrics: null,
      evidence: [],
    },
    summary: {
      verdict: "inconclusive",
      reason: "dry_run_only_no_sql_executed",
      evidence_complete: false,
      next_step:
        "Run the benchmark only in an approved sandbox or staging environment, then attach measured EXPLAIN ANALYZE output before claiming performance improvement.",
    },
    redaction: {
      sql_text_included: false,
      stored_content: "file paths and hashes only",
      review_required_before_upload: true,
    },
  };
}

async function buildMeasuredBenchmarkRunArtifact(args, spec, context, clientFactory = createBenchmarkClient) {
  if (!args.benchmarkConfirmed) {
    throw new Error("Safety error: benchmark-run without --dry-run runs SQL and requires --i-understand-benchmark-runs-sql");
  }
  if (!["sandbox", "staging"].includes(context.environment)) {
    throw new Error("benchmark-run live execution is allowed only for sandbox or staging specs.");
  }
  if (!args.url) {
    throw new Error("Missing --url or BENCHMARK_DATABASE_URL/DATABASE_URL for benchmark-run live execution");
  }

  const originalSql = validateExplainSql(await readRequiredTextFile(spec.inputs.original_query_file, "original-query"));
  const optimizedSql = validateExplainSql(await readRequiredTextFile(spec.inputs.optimized_query_file, "optimized-query"));
  const warmupRuns = nonNegativeInteger(spec.run_policy?.warmup_runs ?? 0, "spec.run_policy.warmup_runs");
  const measuredRuns = positiveIntegerInRange(spec.run_policy?.measured_runs ?? 5, "spec.run_policy.measured_runs", 1, 20);
  const statementTimeout = statementTimeoutLiteral(spec.run_policy?.statement_timeout ?? "30s");
  const client = clientFactory(args);

  await client.connect();
  try {
    await client.query(`set statement_timeout = '${statementTimeout}'`);
    await client.query("set lock_timeout = '2s'");
    await client.query("set default_transaction_read_only = on");

    const before = await runMeasuredExplainGroup(client, originalSql, { warmupRuns, measuredRuns });
    const after = await runMeasuredExplainGroup(client, optimizedSql, { warmupRuns, measuredRuns });
    const verdict = benchmarkVerdict(before.metrics, after.metrics);

    return {
      version: "sql-performance-validation-artifact-v1",
      created_at: new Date().toISOString(),
      dry_run: false,
      source_spec: {
        version: spec.version,
        environment: context.environment,
        target_rows: context.targetRows,
        spec_sha256: sha256(JSON.stringify(spec)),
        schema_sha256: spec.inputs.schema_sha256,
        original_query_sha256: spec.inputs.original_query_sha256,
        optimized_query_sha256: spec.inputs.optimized_query_sha256,
      },
      execution_boundary: {
        web_executes_sql: false,
        local_companion_executed_sql: true,
        database_connection_required_for_this_command: true,
        dry_run_only: false,
        production_execution_allowed: false,
        note:
          "Local Companion executed EXPLAIN ANALYZE only against an explicitly supplied sandbox/staging database URL. Review redaction before uploading.",
      },
      environment: {
        requested: context.environment,
        target_rows: context.targetRows,
        database_url_required: true,
      },
      fixture_plan_summary: summarizeBenchmarkFixturePlan(spec.fixture_plan),
      steps: [
        { id: "schema_import", status: "skipped", reason: "live runner measures an already prepared sandbox/staging database" },
        { id: "data_generation", status: "skipped", reason: "live runner does not synthesize data yet" },
        { id: "before_query", status: "executed", measured_runs: measuredRuns, warmup_runs: warmupRuns },
        { id: "after_query", status: "executed", measured_runs: measuredRuns, warmup_runs: warmupRuns },
        { id: "artifact_capture", status: "completed", command: spec.scripts.artifact_output ?? "postgresaudit-sql-benchmark-artifact.json" },
      ],
      before: {
        status: "executed",
        metrics: before.metrics,
        evidence: before.evidence,
      },
      after: {
        status: "executed",
        metrics: after.metrics,
        evidence: after.evidence,
      },
      summary: {
        verdict,
        reason: verdict === "passed" ? "p95_execution_time_improved" : verdict === "failed" ? "p95_execution_time_regressed" : "p95_execution_time_inconclusive",
        evidence_complete: true,
        p50_improvement_percent: improvementPercent(before.metrics.p50_ms, after.metrics.p50_ms),
        p95_improvement_percent: improvementPercent(before.metrics.p95_ms, after.metrics.p95_ms),
        next_step: "Upload this artifact to Validate only after reviewing redaction and confirming the database was sandbox/staging.",
      },
      redaction: {
        sql_text_included: false,
        stored_content: "query hashes, aggregate metrics, and redacted EXPLAIN plan summaries only",
        review_required_before_upload: true,
      },
    };
  } finally {
    await client.end();
  }
}

function nonNegativeInteger(value, label) {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`${label} must be a non-negative integer`);
  return parsed;
}

function positiveIntegerInRange(value, label, min, max) {
  const parsed = parsePositiveInteger(value, label);
  if (parsed < min || parsed > max) throw new Error(`${label} must be between ${min} and ${max}`);
  return parsed;
}

function statementTimeoutLiteral(value) {
  const text = String(value || "30s").trim();
  if (!/^\d+(?:ms|s|min)$/.test(text)) throw new Error("spec.run_policy.statement_timeout must use ms, s, or min");
  return text;
}

async function runMeasuredExplainGroup(client, querySql, policy) {
  const measured = [];
  for (let index = 0; index < policy.warmupRuns; index += 1) {
    await runExplainAnalyze(client, querySql);
  }
  for (let index = 0; index < policy.measuredRuns; index += 1) {
    measured.push(await runExplainAnalyze(client, querySql));
  }
  return summarizeMeasuredPlans(measured);
}

async function runExplainAnalyze(client, querySql) {
  const result = await client.query(`${buildExplainCommand(true)} ${querySql}`);
  const queryPlan = result.rows?.[0]?.["QUERY PLAN"];
  return Array.isArray(queryPlan) ? queryPlan[0] : queryPlan;
}

function summarizeMeasuredPlans(plans) {
  const executionTimes = plans.map((plan) => numberFromPlan(plan, "Execution Time")).filter((value) => value !== null);
  const planningTimes = plans.map((plan) => numberFromPlan(plan, "Planning Time")).filter((value) => value !== null);
  const nodeSummaries = plans.map((plan) => summarizePlanNode(plan?.Plan)).filter(Boolean);
  const scanTypes = Array.from(new Set(nodeSummaries.map((summary) => summary.scan_type).filter(Boolean)));
  const metrics = {
    min_ms: roundTwo(Math.min(...executionTimes)),
    max_ms: roundTwo(Math.max(...executionTimes)),
    p50_ms: roundTwo(percentile(executionTimes, 0.5)),
    p95_ms: roundTwo(percentile(executionTimes, 0.95)),
    planning_time_ms: roundTwo(percentile(planningTimes, 0.5)),
    rows: Math.max(0, ...nodeSummaries.map((summary) => summary.rows ?? 0)),
    buffers_hit: sum(nodeSummaries.map((summary) => summary.buffers_hit ?? 0)),
    buffers_read: sum(nodeSummaries.map((summary) => summary.buffers_read ?? 0)),
    temp_written_mb: roundTwo(sum(nodeSummaries.map((summary) => summary.temp_written_blocks ?? 0)) * 8 / 1024),
    scan_type: scanTypes.join(", ") || "unknown",
  };
  return {
    metrics,
    evidence: plans.map((plan, index) => ({
      run: index + 1,
      execution_time_ms: roundTwo(numberFromPlan(plan, "Execution Time") ?? 0),
      planning_time_ms: roundTwo(numberFromPlan(plan, "Planning Time") ?? 0),
      plan_summary: summarizePlanNode(plan?.Plan),
    })),
  };
}

function summarizePlanNode(node) {
  if (!isRecord(node)) return null;
  const childSummaries = Array.isArray(node.Plans) ? node.Plans.map(summarizePlanNode).filter(Boolean) : [];
  return {
    node_type: node["Node Type"] ?? "unknown",
    scan_type: firstScanType([node["Node Type"], ...childSummaries.map((item) => item.scan_type)]),
    rows: numberOrZero(node["Actual Rows"]),
    buffers_hit: numberOrZero(node["Shared Hit Blocks"]) + sum(childSummaries.map((item) => item.buffers_hit ?? 0)),
    buffers_read: numberOrZero(node["Shared Read Blocks"]) + sum(childSummaries.map((item) => item.buffers_read ?? 0)),
    temp_written_blocks: numberOrZero(node["Temp Written Blocks"]) + sum(childSummaries.map((item) => item.temp_written_blocks ?? 0)),
  };
}

function firstScanType(values) {
  return values.map((value) => String(value ?? "").toLowerCase()).find((value) => value.includes("scan"))?.replaceAll(" ", "_");
}

function numberFromPlan(plan, key) {
  const value = plan?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function numberOrZero(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function percentile(values, ratio) {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((left, right) => left - right);
  if (sorted.length === 1) return sorted[0];
  const position = (sorted.length - 1) * ratio;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function improvementPercent(before, after) {
  if (!before || !after || before <= 0) return 0;
  return roundTwo(((before - after) / before) * 100);
}

function benchmarkVerdict(before, after) {
  const improvement = improvementPercent(before.p95_ms, after.p95_ms);
  if (improvement >= 5) return "passed";
  if (improvement <= -5) return "failed";
  return "inconclusive";
}

function roundTwo(value) {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
}

function sum(values) {
  return values.reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0);
}

function buildCoverageNotes(audit) {
  const notes = [];
  const pgStatStatements = pgStatStatementsStatus(audit);

  if (pgStatStatements === "unavailable") {
    notes.push("pg_stat_statements unavailable; query evidence is missing.");
  } else if (pgStatStatements === "unknown") {
    notes.push("pg_stat_statements availability unknown; verify query evidence coverage.");
  }

  if (audit.queries.length === 0) {
    notes.push("No query evidence collected.");
  }
  if (audit.tables.length === 0) {
    notes.push("No table evidence collected.");
  }
  if (audit.indexes.length === 0) {
    notes.push("No index evidence collected.");
  }
  if (audit.findings.length === 0) {
    notes.push("No findings generated; review raw evidence before assuming no issues.");
  }
  const catalog = catalogCounts(audit);
  if (
    catalog &&
    catalog.columnsCount === 0 &&
    catalog.constraintsCount === 0 &&
    catalog.foreignKeysCount === 0 &&
    catalog.relationStatsCount === 0 &&
    catalog.indexDefinitionsCount === 0 &&
    catalog.columnStatisticsCount === 0
  ) {
    notes.push("Catalog snapshot is present but empty; schema evidence coverage is missing.");
  }

  return notes.length > 0 ? notes : ["No major coverage gaps detected."];
}

function auditSummary(audit) {
  const catalog = catalogCounts(audit);
  return {
    databaseName: databaseName(audit),
    collectorVersion: collectorVersion(audit),
    tablesCount: count(audit.tables),
    indexesCount: count(audit.indexes),
    queriesCount: count(audit.queries),
    findingsCount: count(audit.findings),
    pgStatStatements: pgStatStatementsStatus(audit),
    catalog,
    coverageNotes: buildCoverageNotes(audit),
  };
}

function formatValidateOutput(audit) {
  const summary = auditSummary(audit);
  return [
    "Validation OK",
    `Database: ${summary.databaseName}`,
    `Collector version: ${summary.collectorVersion}`,
    `Tables: ${summary.tablesCount}`,
    `Indexes: ${summary.indexesCount}`,
    `Queries: ${summary.queriesCount}`,
    `Findings: ${summary.findingsCount}`,
    `pg_stat_statements: ${summary.pgStatStatements}`,
    ...(summary.catalog
      ? [
          `Catalog columns: ${summary.catalog.columnsCount}`,
          `Catalog constraints: ${summary.catalog.constraintsCount}`,
          `Catalog foreign keys: ${summary.catalog.foreignKeysCount}`,
          `Catalog relation stats: ${summary.catalog.relationStatsCount}`,
          `Catalog index definitions: ${summary.catalog.indexDefinitionsCount}`,
          `Catalog column statistics: ${summary.catalog.columnStatisticsCount}`,
        ]
      : []),
    "Coverage notes:",
    ...summary.coverageNotes.map((note) => `- ${note}`),
  ].join("\n");
}

function severityRank(finding) {
  if (finding?.severity === "critical") return 0;
  if (finding?.severity === "high") return 1;
  if (finding?.severity === "medium") return 2;
  if (finding?.severity === "low") return 3;
  return 4;
}

function markdownList(items, emptyText) {
  if (items.length === 0) return `- ${emptyText}`;
  return items.map((item) => `- ${item}`).join("\n");
}

function formatFinding(finding) {
  const severity = finding.severity ?? "unknown";
  const category = finding.category ?? "unknown";
  const object = finding.object ?? "unknown";
  const evidence = finding.evidence ?? "No evidence text.";
  const recommendation = finding.recommendation ?? "Review with database owner.";
  return `- **${severity}** ${category} on \`${object}\`: ${evidence} Recommendation: ${recommendation}`;
}

function formatExplainRequest(query, index) {
  const sql = String(query.query ?? "").trim() || "unknown query";
  const calls = number(query.calls);
  const meanMs = Math.round(number(query.mean_exec_time_ms));
  const totalMs = Math.round(number(query.total_exec_time_ms));
  return [
    `${index + 1}. Run \`EXPLAIN (ANALYZE, BUFFERS)\` with representative parameters.`,
    `   - Calls: ${calls}; mean: ${meanMs}ms; total: ${totalMs}ms`,
    "   - Query:",
    "```sql",
    sql,
    "```",
  ].join("\n");
}

function formatHandoffMarkdown(audit) {
  const summary = auditSummary(audit);
  const topFindings = [...audit.findings].sort((left, right) => severityRank(left) - severityRank(right)).slice(0, 10);
  const explainQueries = [...audit.queries]
    .sort((left, right) => number(right.total_exec_time_ms) - number(left.total_exec_time_ms))
    .slice(0, 5);

  return [
    "# PostgresAudit Local Handoff",
    "",
    "## Safety Boundary",
    "",
    "- This handoff does not include production credentials.",
    "- This handoff does not execute production changes.",
    "- This handoff is not uploaded automatically; upload audit.json only if policy allows.",
    "- Do not run DDL, DML, VACUUM, REINDEX, or ALTER SYSTEM from this file without owner approval.",
    "- Treat all recommendations as evidence for review, not automatic remediation.",
    "",
    "## Database Summary",
    "",
    `- Database: ${summary.databaseName}`,
    `- Collector version: ${summary.collectorVersion}`,
    `- Tables: ${summary.tablesCount}`,
    `- Indexes: ${summary.indexesCount}`,
    `- Queries: ${summary.queriesCount}`,
    `- Findings: ${summary.findingsCount}`,
    `- pg_stat_statements: ${summary.pgStatStatements}`,
    ...(summary.catalog
      ? [
          `- Catalog columns: ${summary.catalog.columnsCount}`,
          `- Catalog constraints: ${summary.catalog.constraintsCount}`,
          `- Catalog foreign keys: ${summary.catalog.foreignKeysCount}`,
          `- Catalog relation stats: ${summary.catalog.relationStatsCount}`,
          `- Catalog index definitions: ${summary.catalog.indexDefinitionsCount}`,
          `- Catalog column statistics: ${summary.catalog.columnStatisticsCount}`,
        ]
      : []),
    "",
    "## Coverage Notes",
    "",
    markdownList(summary.coverageNotes, "No coverage notes."),
    "",
    "## Top Findings",
    "",
    topFindings.length > 0 ? topFindings.map(formatFinding).join("\n") : "- No findings generated.",
    "",
    "## EXPLAIN Requests",
    "",
    explainQueries.length > 0
      ? explainQueries.map(formatExplainRequest).join("\n\n")
      : "- No query evidence available. Enable pg_stat_statements or provide representative slow queries.",
    "",
    "## Upload Next Steps",
    "",
    "- Review this handoff with the database owner and application owner.",
    "- Upload the validated audit JSON to the project workspace if policy allows.",
    "- Keep credentials out of uploads and tickets.",
    "- Attach approved EXPLAIN outputs as separate evidence before changing indexes or settings.",
    "",
  ].join("\n");
}

function number(value) {
  if (value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function nullableNumber(value) {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function stringArray(value) {
  return Array.isArray(value) ? value.filter((item) => item !== null && item !== undefined).map(String) : [];
}

function iso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

async function hasPgStatStatements(client) {
  const result = await client.query(`
    select exists (
      select 1
      from pg_extension
      where extname = 'pg_stat_statements'
    ) as available
  `);
  return Boolean(result.rows[0]?.available);
}

async function collectOverview(client, pgStatStatementsAvailable) {
  const versionResult = await client.query("select version() as version");
  const databaseResult = await client.query("select current_database() as database_name, pg_database_size(current_database()) as database_size_bytes");
  const connectionResult = await client.query("select count(*) filter (where state = 'active') as active_connections from pg_stat_activity");
  const settingsResult = await client.query(`
      select name, setting, unit
      from pg_settings
      where name in (
        'shared_buffers',
        'work_mem',
        'maintenance_work_mem',
        'effective_cache_size',
        'max_connections',
        'track_io_timing',
        'autovacuum',
        'autovacuum_vacuum_scale_factor',
        'autovacuum_analyze_scale_factor'
      )
      order by name
    `);

  const settings = {};
  for (const row of settingsResult.rows) {
    settings[row.name] = row.unit ? `${row.setting}${row.unit}` : String(row.setting);
  }

  return {
    version: versionResult.rows[0]?.version ?? "unknown",
    database_name: databaseResult.rows[0]?.database_name ?? "unknown",
    database_size_bytes: number(databaseResult.rows[0]?.database_size_bytes),
    stats: {
      active_connections: nullableNumber(connectionResult.rows[0]?.active_connections),
      pg_stat_statements_available: pgStatStatementsAvailable,
    },
    settings,
  };
}

async function collectTables(client) {
  const result = await client.query(`
    select
      schemaname as schema,
      relname as table,
      pg_total_relation_size(relid) as total_size_bytes,
      pg_relation_size(relid) as table_size_bytes,
      pg_indexes_size(relid) as index_size_bytes,
      n_live_tup as estimated_live_rows,
      n_dead_tup as estimated_dead_rows,
      case when n_live_tup + n_dead_tup > 0
        then n_dead_tup::float / (n_live_tup + n_dead_tup)
        else null
      end as dead_row_ratio,
      seq_scan,
      seq_tup_read,
      idx_scan,
      n_tup_ins,
      n_tup_upd,
      n_tup_del,
      last_vacuum,
      last_autovacuum,
      last_analyze,
      last_autoanalyze
    from pg_stat_user_tables
    order by pg_total_relation_size(relid) desc
    limit 200
  `);

  return result.rows.map((row) => ({
    schema: row.schema,
    table: row.table,
    total_size_bytes: number(row.total_size_bytes),
    table_size_bytes: number(row.table_size_bytes),
    index_size_bytes: number(row.index_size_bytes),
    estimated_live_rows: number(row.estimated_live_rows),
    estimated_dead_rows: number(row.estimated_dead_rows),
    dead_row_ratio: nullableNumber(row.dead_row_ratio),
    seq_scan: number(row.seq_scan),
    seq_tup_read: number(row.seq_tup_read),
    idx_scan: number(row.idx_scan),
    n_tup_ins: number(row.n_tup_ins),
    n_tup_upd: number(row.n_tup_upd),
    n_tup_del: number(row.n_tup_del),
    last_vacuum: iso(row.last_vacuum),
    last_autovacuum: iso(row.last_autovacuum),
    last_analyze: iso(row.last_analyze),
    last_autoanalyze: iso(row.last_autoanalyze),
  }));
}

async function collectIndexes(client) {
  const result = await client.query(`
    select
      schemaname as schema,
      relname as table,
      indexrelname as index,
      pg_relation_size(s.indexrelid) as index_size_bytes,
      idx_scan,
      i.indisunique as is_unique,
      i.indisprimary as is_primary,
      i.indisvalid as is_valid,
      pg_get_indexdef(s.indexrelid) as definition
    from pg_stat_user_indexes s
    join pg_index i on i.indexrelid = s.indexrelid
    order by pg_relation_size(s.indexrelid) desc
    limit 300
  `);

  return result.rows.map((row) => ({
    schema: row.schema,
    table: row.table,
    index: row.index,
    index_size_bytes: number(row.index_size_bytes),
    idx_scan: number(row.idx_scan),
    is_unique: Boolean(row.is_unique),
    is_primary: Boolean(row.is_primary),
    is_valid: Boolean(row.is_valid),
    definition: row.definition,
  }));
}

async function collectQueries(client) {
  const result = await client.query(`
    select
      regexp_replace(query, '\\s+', ' ', 'g') as query,
      calls,
      total_exec_time,
      mean_exec_time,
      rows,
      shared_blks_hit,
      shared_blks_read,
      temp_blks_read,
      temp_blks_written
    from pg_stat_statements
    where query not ilike '%pg_stat_statements%'
    order by total_exec_time desc
    limit 30
  `);

  return result.rows.map((row) => ({
    query: row.query,
    calls: number(row.calls),
    total_exec_time_ms: number(row.total_exec_time),
    mean_exec_time_ms: number(row.mean_exec_time),
    rows: number(row.rows),
    shared_blks_hit: number(row.shared_blks_hit),
    shared_blks_read: number(row.shared_blks_read),
    temp_blks_read: number(row.temp_blks_read),
    temp_blks_written: number(row.temp_blks_written),
  }));
}

function emptyCatalog() {
  return {
    columns: [],
    constraints: [],
    foreign_keys: [],
    relation_stats: [],
    index_definitions: [],
    column_statistics: [],
  };
}

async function collectCatalog(client) {
  try {
    const columnsResult = await client.query(`
        select
          table_schema as schema,
          table_name as table,
          column_name as column,
          ordinal_position,
          data_type,
          is_nullable,
          column_default,
          character_maximum_length,
          numeric_precision,
          numeric_scale
        from information_schema.columns
        where table_schema not in ('pg_catalog', 'information_schema')
        order by table_schema, table_name, ordinal_position
        limit 2000
      `);
    const constraintsResult = await client.query(`
        select
          n.nspname as schema,
          cls.relname as table,
          c.conname as constraint_name,
          case c.contype
            when 'p' then 'PRIMARY KEY'
            when 'u' then 'UNIQUE'
            when 'c' then 'CHECK'
            when 'x' then 'EXCLUDE'
            else c.contype::text
          end as constraint_type,
          array_remove(array_agg(a.attname order by cols.ordinality), null) as columns
        from pg_constraint c
        join pg_class cls on cls.oid = c.conrelid
        join pg_namespace n on n.oid = cls.relnamespace
        left join lateral unnest(c.conkey) with ordinality as cols(attnum, ordinality) on true
        left join pg_attribute a on a.attrelid = c.conrelid and a.attnum = cols.attnum
        where n.nspname not in ('pg_catalog', 'information_schema')
          and c.contype in ('p', 'u', 'c', 'x')
        group by n.nspname, cls.relname, c.conname, c.contype
        order by n.nspname, cls.relname, c.conname
        limit 1000
      `);
    const foreignKeysResult = await client.query(`
        select
          n.nspname as schema,
          cls.relname as table,
          c.conname as constraint_name,
          array_remove(array_agg(a.attname order by cols.ordinality), null) as columns,
          rn.nspname as referenced_schema,
          rcls.relname as referenced_table,
          array_remove(array_agg(ra.attname order by cols.ordinality), null) as referenced_columns,
          c.confupdtype as update_rule,
          c.confdeltype as delete_rule
        from pg_constraint c
        join pg_class cls on cls.oid = c.conrelid
        join pg_namespace n on n.oid = cls.relnamespace
        join pg_class rcls on rcls.oid = c.confrelid
        join pg_namespace rn on rn.oid = rcls.relnamespace
        join lateral unnest(c.conkey) with ordinality as cols(attnum, ordinality) on true
        join lateral unnest(c.confkey) with ordinality as refcols(attnum, ordinality) on refcols.ordinality = cols.ordinality
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = cols.attnum
        join pg_attribute ra on ra.attrelid = c.confrelid and ra.attnum = refcols.attnum
        where n.nspname not in ('pg_catalog', 'information_schema')
          and rn.nspname not in ('pg_catalog', 'information_schema')
          and c.contype = 'f'
        group by n.nspname, cls.relname, c.conname, rn.nspname, rcls.relname, c.confupdtype, c.confdeltype
        order by n.nspname, cls.relname, c.conname
        limit 1000
      `);
    const relationStatsResult = await client.query(`
        select
          n.nspname as schema,
          cls.relname as table,
          cls.relkind,
          cls.reltuples,
          cls.relpages,
          cls.relpersistence,
          cls.relispartition
        from pg_class cls
        join pg_namespace n on n.oid = cls.relnamespace
        where n.nspname not in ('pg_catalog', 'information_schema')
          and cls.relkind in ('r', 'p', 'm', 'v', 'f')
        order by n.nspname, cls.relname
        limit 2000
      `);
    const indexDefinitionsResult = await client.query(`
        select
          n.nspname as schema,
          tbl.relname as table,
          idx.relname as index,
          am.amname as access_method,
          coalesce(
            array_remove(
              array_agg(
                coalesce(a.attname, pg_get_indexdef(idx.oid, key_pos.pos + 1, false))
                order by key_pos.pos
              ) filter (where key_pos.pos < i.indnkeyatts),
              null
            ),
            array[]::text[]
          ) as columns,
          coalesce(
            array_remove(
              array_agg(
                coalesce(a.attname, pg_get_indexdef(idx.oid, key_pos.pos + 1, false))
                order by key_pos.pos
              ) filter (where key_pos.pos >= i.indnkeyatts),
              null
            ),
            array[]::text[]
          ) as include_columns,
          coalesce(
            array_remove(
              array_agg(opc.opcname order by key_pos.pos) filter (where key_pos.pos < i.indnkeyatts),
              null
            ),
            array[]::text[]
          ) as opclasses,
          i.indisunique as is_unique,
          i.indisprimary as is_primary,
          i.indisvalid as is_valid,
          i.indisready as is_ready,
          (i.indpred is not null) as is_partial,
          pg_get_expr(i.indpred, i.indrelid) as predicate,
          pg_get_indexdef(idx.oid) as definition
        from pg_index i
        join pg_class idx on idx.oid = i.indexrelid
        join pg_class tbl on tbl.oid = i.indrelid
        join pg_namespace n on n.oid = tbl.relnamespace
        join pg_am am on am.oid = idx.relam
        left join lateral generate_series(0, i.indnatts - 1) as key_pos(pos) on true
        left join pg_attribute a on a.attrelid = tbl.oid and a.attnum = i.indkey[key_pos.pos]
        left join pg_opclass opc on opc.oid = i.indclass[key_pos.pos]
        where n.nspname not in ('pg_catalog', 'information_schema')
        group by
          n.nspname,
          tbl.relname,
          idx.relname,
          idx.oid,
          am.amname,
          i.indnkeyatts,
          i.indisunique,
          i.indisprimary,
          i.indisvalid,
          i.indisready,
          i.indpred,
          i.indrelid
        order by n.nspname, tbl.relname, idx.relname
        limit 1000
      `);
    const columnStatisticsResult = await client.query(`
        select
          schemaname as schema,
          tablename as table,
          attname as column,
          inherited,
          null_frac,
          avg_width,
          n_distinct,
          correlation,
          coalesce(cardinality(most_common_freqs), 0) as most_common_freqs_count,
          coalesce(cardinality(histogram_bounds), 0) as histogram_bounds_count
        from pg_stats
        where schemaname not in ('pg_catalog', 'information_schema')
        order by schemaname, tablename, attname
        limit 2000
      `);

    const ruleName = (rule) =>
      ({
        a: "NO ACTION",
        r: "RESTRICT",
        c: "CASCADE",
        n: "SET NULL",
        d: "SET DEFAULT",
      })[rule] ?? String(rule ?? "unknown");

    return {
      columns: columnsResult.rows.map((row) => ({
        schema: row.schema,
        table: row.table,
        column: row.column,
        ordinal_position: number(row.ordinal_position),
        data_type: row.data_type,
        is_nullable: row.is_nullable === "YES",
        column_default: row.column_default ?? null,
        character_maximum_length: nullableNumber(row.character_maximum_length),
        numeric_precision: nullableNumber(row.numeric_precision),
        numeric_scale: nullableNumber(row.numeric_scale),
      })),
      constraints: constraintsResult.rows.map((row) => ({
        schema: row.schema,
        table: row.table,
        constraint_name: row.constraint_name,
        constraint_type: row.constraint_type,
        columns: stringArray(row.columns),
      })),
      foreign_keys: foreignKeysResult.rows.map((row) => ({
        schema: row.schema,
        table: row.table,
        constraint_name: row.constraint_name,
        columns: stringArray(row.columns),
        referenced_schema: row.referenced_schema,
        referenced_table: row.referenced_table,
        referenced_columns: stringArray(row.referenced_columns),
        update_rule: ruleName(row.update_rule),
        delete_rule: ruleName(row.delete_rule),
      })),
      relation_stats: relationStatsResult.rows.map((row) => ({
        schema: row.schema,
        table: row.table,
        relkind: row.relkind,
        reltuples: number(row.reltuples),
        relpages: number(row.relpages),
        relpersistence: row.relpersistence,
        relispartition: Boolean(row.relispartition),
      })),
      index_definitions: indexDefinitionsResult.rows.map((row) => ({
        schema: row.schema,
        table: row.table,
        index: row.index,
        access_method: row.access_method,
        columns: stringArray(row.columns),
        include_columns: stringArray(row.include_columns),
        opclasses: stringArray(row.opclasses),
        is_unique: Boolean(row.is_unique),
        is_primary: Boolean(row.is_primary),
        is_valid: Boolean(row.is_valid),
        is_ready: Boolean(row.is_ready),
        is_partial: Boolean(row.is_partial),
        predicate: row.predicate ?? null,
        definition: row.definition ?? null,
      })),
      column_statistics: columnStatisticsResult.rows.map((row) => ({
        schema: row.schema,
        table: row.table,
        column: row.column,
        inherited: Boolean(row.inherited),
        null_frac: nullableNumber(row.null_frac),
        avg_width: nullableNumber(row.avg_width),
        n_distinct: nullableNumber(row.n_distinct),
        correlation: nullableNumber(row.correlation),
        most_common_freqs_count: number(row.most_common_freqs_count),
        histogram_bounds_count: number(row.histogram_bounds_count),
      })),
    };
  } catch {
    return emptyCatalog();
  }
}

function buildFindings(tables, indexes, queries) {
  const findings = [];

  for (const table of tables) {
    const scans = table.seq_scan + table.idx_scan;
    const seqShare = scans > 0 ? table.seq_scan / scans : 0;
    if (table.total_size_bytes > 100 * 1024 * 1024 && seqShare > 0.8 && table.seq_scan > 100) {
      findings.push({
        severity: "high",
        category: "table_scan",
        object: `${table.schema}.${table.table}`,
        evidence: `${Math.round(seqShare * 100)}% sequential scans across ${scans} scans; table size ${table.total_size_bytes} bytes.`,
        recommendation: "Review frequent filters and ORDER BY clauses for this table. Consider targeted composite indexes after EXPLAIN validation.",
      });
    }
    if (table.dead_row_ratio !== null && table.dead_row_ratio > 0.2 && table.estimated_dead_rows > 10000) {
      findings.push({
        severity: "medium",
        category: "table_bloat_signal",
        object: `${table.schema}.${table.table}`,
        evidence: `${Math.round(table.dead_row_ratio * 100)}% estimated dead rows (${table.estimated_dead_rows}).`,
        recommendation: "Check autovacuum cadence and update/delete workload. Run manual VACUUM only after operational review.",
      });
    }
  }

  for (const index of indexes) {
    if (!index.is_primary && !index.is_unique && index.idx_scan === 0 && index.index_size_bytes > 50 * 1024 * 1024) {
      findings.push({
        severity: "medium",
        category: "unused_index",
        object: `${index.schema}.${index.index}`,
        evidence: `Index size ${index.index_size_bytes} bytes and idx_scan=0.`,
        recommendation: "Treat as a removal candidate only after checking observation window, constraints, and replica workloads.",
      });
    }
  }

  for (const query of queries) {
    if (query.temp_blks_written > 0 || query.mean_exec_time_ms > 1000) {
      findings.push({
        severity: query.mean_exec_time_ms > 1000 ? "high" : "medium",
        category: "expensive_query",
        object: query.query.slice(0, 140),
        evidence: `mean_exec_time=${Math.round(query.mean_exec_time_ms)}ms, calls=${query.calls}, temp_blks_written=${query.temp_blks_written}.`,
        recommendation: "Run EXPLAIN (ANALYZE, BUFFERS) for this normalized query using representative parameters.",
      });
    }
  }

  return findings.slice(0, 30);
}

async function collect(args) {
  if (!args.url) {
    throw new Error("Missing --url or DATABASE_URL");
  }

  const client = new Client({
    connectionString: args.url,
    application_name: "postgresaudit-collector",
  });

  await client.connect();
  try {
    await client.query("set statement_timeout = '15s'");
    await client.query("set lock_timeout = '2s'");
    await client.query("set default_transaction_read_only = on");

    const pgStatStatementsAvailable = await hasPgStatStatements(client);
    const database = await collectOverview(client, pgStatStatementsAvailable);
    const tables = await collectTables(client);
    const indexes = await collectIndexes(client);
    const catalog = await collectCatalog(client);
    const queries = args.includeQueries && pgStatStatementsAvailable ? await collectQueries(client) : [];

    return {
      meta: {
        generated_at: new Date().toISOString(),
        collector_version: COLLECTOR_VERSION,
        source: "postgresaudit-cli",
      },
      database,
      tables,
      indexes,
      catalog,
      queries,
      findings: buildFindings(tables, indexes, queries),
    };
  } finally {
    await client.end();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || process.argv.length <= 2) {
    printHelp();
    return;
  }

  if (args.command === "validate") {
    const audit = await loadAuditFile(args.file);
    console.log(formatValidateOutput(audit));
    return;
  }

  if (args.command === "handoff") {
    const audit = await loadAuditFile(args.file);
    const markdown = formatHandoffMarkdown(audit);
    if (args.out) {
      await writeFile(args.out, markdown);
      console.error(`Wrote ${args.out}`);
    } else {
      console.log(markdown);
    }
    return;
  }

  if (args.command === "explain") {
    const output = await explain(args);
    const json = JSON.stringify(output, null, args.pretty ? 2 : 0);
    if (args.out) {
      await writeFile(args.out, `${json}\n`);
      console.error(`Wrote ${args.out}`);
    } else {
      console.log(json);
    }
    return;
  }

  if (args.command === "benchmark-plan") {
    const output = await buildBenchmarkPlan(args);
    const json = JSON.stringify(output, null, args.pretty ? 2 : 0);
    if (args.out) {
      await writeFile(args.out, `${json}\n`);
      console.error(`Wrote benchmark spec to ${args.out}`);
    } else {
      console.log(json);
    }
    return;
  }

  if (args.command === "benchmark-prepare") {
    const output = await buildBenchmarkPrepareArtifact(args);
    const json = JSON.stringify(output, null, args.pretty ? 2 : 0);
    if (args.out) {
      await writeFile(args.out, `${json}\n`);
      console.error(`Wrote benchmark fixture preparation artifact to ${args.out}`);
    } else {
      console.log(json);
    }
    return;
  }

  if (args.command === "benchmark-run") {
    const output = await buildBenchmarkRunArtifact(args);
    const json = JSON.stringify(output, null, args.pretty ? 2 : 0);
    if (args.out) {
      await writeFile(args.out, `${json}\n`);
      console.error(`Wrote benchmark artifact to ${args.out}`);
    } else {
      console.log(json);
    }
    return;
  }

  if (args.command === "es") {
    const output =
      args.esSubcommand === "render-template"
        ? await esRenderTemplate(args)
        : args.esSubcommand === "mapping"
          ? await esMapping(args)
          : await esProfile(args);
    const json = JSON.stringify(output, null, args.pretty ? 2 : 0);
    if (args.out) {
      await writeFile(args.out, `${json}\n`);
      console.error(`Wrote ${args.out}`);
    } else {
      console.log(json);
    }
    return;
  }

  if (args.command === "collect") {
    const output = await collect(args);
    const json = JSON.stringify(output, null, args.pretty ? 2 : 0);
    if (args.out) {
      await writeFile(args.out, `${json}\n`);
      console.error(`Wrote ${args.out}`);
    } else {
      console.log(json);
    }
  }
}

export {
  buildBenchmarkPlan,
  buildBenchmarkPrepareArtifact,
  buildBenchmarkRunArtifact,
  buildExplainCommand,
  buildExplainOutput,
  explain,
  validateExplainSql,
};

const isDirectRun = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;

if (isDirectRun) {
  main().catch((error) => {
    console.error(redactCredentials(error instanceof Error ? error.message : error));
    process.exit(1);
  });
}
