import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

type CliResult = {
  status: number;
  stdout: string;
  stderr: string;
};

const cliPath = path.join(process.cwd(), "bin/postgresaudit.mjs");

function runCli(args: string[]): Promise<CliResult> {
  return new Promise((resolve) => {
    execFile(process.execPath, [cliPath, ...args], { env: { ...process.env, DATABASE_URL: "" } }, (error, stdout, stderr) => {
      const status = typeof error === "object" && error && "code" in error && typeof error.code === "number" ? error.code : 0;
      resolve({ status, stdout, stderr });
    });
  });
}

function validAuditJson() {
  return {
    meta: {
      generated_at: "2026-05-09T00:00:00.000Z",
      collector_version: "9.9.9-test",
      source: "postgresaudit-cli",
    },
    database: {
      version: "PostgreSQL 16.2",
      database_name: "local_cli_test",
      database_size_bytes: 123456789,
      stats: {
        active_connections: 3,
        pg_stat_statements_available: true,
      },
      settings: {
        max_connections: "100",
      },
    },
    tables: [
      {
        schema: "public",
        table: "orders",
        total_size_bytes: 209715200,
        table_size_bytes: 104857600,
        index_size_bytes: 104857600,
        estimated_live_rows: 100000,
        estimated_dead_rows: 25000,
        dead_row_ratio: 0.2,
        seq_scan: 500,
        seq_tup_read: 1000000,
        idx_scan: 50,
      },
    ],
    indexes: [
      {
        schema: "public",
        table: "orders",
        index: "orders_customer_id_idx",
        index_size_bytes: 104857600,
        idx_scan: 0,
        is_unique: false,
        is_primary: false,
        is_valid: true,
        definition: "CREATE INDEX orders_customer_id_idx ON public.orders (customer_id)",
      },
    ],
    catalog: {
      columns: [
        {
          schema: "public",
          table: "orders",
          column: "customer_id",
          ordinal_position: 3,
          data_type: "uuid",
          is_nullable: false,
          column_default: null,
          character_maximum_length: null,
          numeric_precision: null,
          numeric_scale: null,
        },
        {
          schema: "public",
          table: "customers",
          column: "id",
          ordinal_position: 1,
          data_type: "uuid",
          is_nullable: false,
          column_default: null,
          character_maximum_length: null,
          numeric_precision: null,
          numeric_scale: null,
        },
      ],
      constraints: [
        {
          schema: "public",
          table: "orders",
          constraint_name: "orders_pkey",
          constraint_type: "PRIMARY KEY",
          columns: ["id"],
        },
      ],
      foreign_keys: [
        {
          schema: "public",
          table: "orders",
          constraint_name: "orders_customer_id_fkey",
          columns: ["customer_id"],
          referenced_schema: "public",
          referenced_table: "customers",
          referenced_columns: ["id"],
          update_rule: "NO ACTION",
          delete_rule: "NO ACTION",
        },
      ],
      relation_stats: [
        {
          schema: "public",
          table: "orders",
          relkind: "r",
          reltuples: 100000,
          relpages: 1280,
          relpersistence: "p",
          relispartition: false,
        },
      ],
      index_definitions: [
        {
          schema: "public",
          table: "orders",
          index: "orders_customer_id_idx",
          access_method: "btree",
          columns: ["customer_id"],
          include_columns: [],
          opclasses: ["uuid_ops"],
          is_unique: false,
          is_primary: false,
          is_valid: true,
          is_ready: true,
          is_partial: false,
          predicate: null,
          definition: "CREATE INDEX orders_customer_id_idx ON public.orders USING btree (customer_id)",
        },
      ],
      column_statistics: [
        {
          schema: "public",
          table: "orders",
          column: "customer_id",
          inherited: false,
          null_frac: 0,
          avg_width: 16,
          n_distinct: -0.8,
          correlation: null,
          most_common_freqs_count: 10,
          histogram_bounds_count: 101,
        },
      ],
    },
    queries: [
      {
        query: "select * from orders where customer_id = $1 order by created_at desc",
        calls: 1200,
        total_exec_time_ms: 240000,
        mean_exec_time_ms: 1200,
        rows: 1200,
        shared_blks_hit: 2000,
        shared_blks_read: 500,
        temp_blks_read: 0,
        temp_blks_written: 64,
      },
    ],
    findings: [
      {
        severity: "high",
        category: "expensive_query",
        object: "select * from orders where customer_id = $1 order by created_at desc",
        evidence: "mean_exec_time=1200ms, calls=1200, temp_blks_written=64.",
        recommendation: "Run EXPLAIN (ANALYZE, BUFFERS) using representative parameters.",
      },
    ],
  };
}

async function withAuditFiles<T>(
  fn: (files: { validFile: string; invalidFile: string; invalidCatalogFile: string; invalidEvidencePackFile: string }) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "postgresaudit-cli-"));
  const validFile = path.join(dir, "valid.json");
  const invalidFile = path.join(dir, "invalid.json");
  const invalidCatalogFile = path.join(dir, "invalid-catalog.json");
  const invalidEvidencePackFile = path.join(dir, "invalid-evidence-pack.json");

  try {
    const invalidEvidencePack = validAuditJson();
    invalidEvidencePack.catalog.column_statistics[0] = {
      ...invalidEvidencePack.catalog.column_statistics[0],
      null_frac: "0",
    } as never;

    await writeFile(validFile, `${JSON.stringify(validAuditJson(), null, 2)}\n`, "utf8");
    await writeFile(invalidFile, `${JSON.stringify({ meta: { collector_version: "broken" }, tables: "not-an-array" })}\n`, "utf8");
    await writeFile(invalidCatalogFile, `${JSON.stringify({ ...validAuditJson(), catalog: { columns: "not-an-array" } }, null, 2)}\n`, "utf8");
    await writeFile(invalidEvidencePackFile, `${JSON.stringify(invalidEvidencePack, null, 2)}\n`, "utf8");
    return await fn({ validFile, invalidFile, invalidCatalogFile, invalidEvidencePackFile });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function assertCount(output: string, label: string, count: number) {
  assert.match(output, new RegExp(`${label}\\D{0,40}${count}|${count}\\D{0,40}${label}`, "i"));
}

class FakeExplainClient {
  readonly operations: string[] = [];

  constructor(
    private readonly rows: Array<Record<string, unknown>>,
    private readonly explainError: Error | null = null,
  ) {}

  async connect() {
    this.operations.push("connect");
  }

  async query(sql: string) {
    this.operations.push(`query:${sql}`);
    if (sql.startsWith("EXPLAIN") && this.explainError) {
      throw this.explainError;
    }
    return { rows: sql.startsWith("EXPLAIN") ? this.rows : [] };
  }

  async end() {
    this.operations.push("end");
  }
}

test("postgresaudit help lists collect validate and handoff commands", async () => {
  const result = await runCli(["--help"]);

  assert.equal(result.status, 0);
  assert.match(result.stdout, /collect/i);
  assert.match(result.stdout, /validate/i);
  assert.match(result.stdout, /handoff/i);
  assert.match(result.stdout, /explain/i);
  assert.match(result.stdout, /benchmark-plan/i);
  assert.match(result.stdout, /benchmark-run/i);
  assert.match(result.stdout, /benchmark-prepare/i);
  assert.match(result.stdout, /--query-file/i);
  assert.match(result.stdout, /--original-query/i);
  assert.match(result.stdout, /--optimized-query/i);
  assert.match(result.stdout, /--target-rows/i);
  assert.match(result.stdout, /--spec/i);
  assert.match(result.stdout, /--dry-run/i);
  assert.match(result.stdout, /safe|safety|安全|read.only|analyze runs query/i);
});

async function withQueryFile<T>(sql: string, fn: (queryFile: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "postgresaudit-explain-"));
  const queryFile = path.join(dir, "query.sql");

  try {
    await writeFile(queryFile, sql, "utf8");
    return await fn(queryFile);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("postgresaudit explain exits 1 when --analyze lacks explicit confirmation", async () => {
  await withQueryFile("select * from orders where id = $1;\n", async (queryFile) => {
    const result = await runCli(["explain", "--url", "postgres://user:secret@localhost/db", "--query-file", queryFile, "--analyze"]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /analyze.*runs.*query|i-understand-analyze-runs-query|safety/i);
    assert.doesNotMatch(result.stderr + result.stdout, /secret/);
  });
});

async function withBenchmarkFiles<T>(
  fn: (files: { schemaFile: string; originalFile: string; optimizedFile: string; outFile: string }) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "postgresaudit-benchmark-"));
  const schemaFile = path.join(dir, "schema.sql");
  const originalFile = path.join(dir, "original.sql");
  const optimizedFile = path.join(dir, "optimized.sql");
  const outFile = path.join(dir, "benchmark.json");

  try {
    await writeFile(schemaFile, "create table orders (id bigint primary key, customer_id bigint, created_at timestamptz, total numeric);\n", "utf8");
    await writeFile(originalFile, "select * from orders where customer_id = $1 order by created_at desc limit 50;\n", "utf8");
    await writeFile(optimizedFile, "select id, created_at, total from orders where customer_id = $1 order by created_at desc limit 50;\n", "utf8");
    return await fn({ schemaFile, originalFile, optimizedFile, outFile });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("postgresaudit benchmark-plan emits a safe dry-run spec to stdout", async () => {
  await withBenchmarkFiles(async ({ schemaFile, originalFile, optimizedFile }) => {
    const result = await runCli([
      "benchmark-plan",
      "--schema",
      schemaFile,
      "--original-query",
      originalFile,
      "--optimized-query",
      optimizedFile,
      "--target-rows",
      "10000000",
      "--environment",
      "sandbox",
    ]);

    assert.equal(result.status, 0);
    const spec = JSON.parse(result.stdout) as {
      version: string;
      environment: string;
      target_rows: number;
      execution_boundary: { web_executes_sql: boolean; local_companion_plan_only: boolean };
      scripts: Record<string, string>;
      fixture_plan: {
        tables: Array<{
          name: string;
          target_rows: number;
          columns: Array<{ name: string; role: string }>;
        }>;
      };
      metrics: string[];
    };
    assert.equal(spec.version, "sql-performance-validation-spec-v1");
    assert.equal(spec.environment, "sandbox");
    assert.equal(spec.target_rows, 10000000);
    assert.equal(spec.execution_boundary.web_executes_sql, false);
    assert.equal(spec.execution_boundary.local_companion_plan_only, true);
    assert.match(spec.scripts.schema_import, /schema\.sql|psql/i);
    assert.match(spec.scripts.data_generation, /10000000|generate_series/i);
    assert.match(spec.scripts.data_generation, /insert into "?orders"?/i);
    assert.doesNotMatch(spec.scripts.data_generation, /benchmark_seed/i);
    assert.match(spec.scripts.before_query, /original/i);
    assert.match(spec.scripts.after_query, /optimized/i);
    assert.equal(spec.fixture_plan.tables[0].name, "orders");
    assert.equal(spec.fixture_plan.tables[0].target_rows, 10000000);
    assert.deepEqual(
      spec.fixture_plan.tables[0].columns.map((column: { name: string; role: string }) => [column.name, column.role]),
      [
        ["id", "sequential_id"],
        ["customer_id", "dimension_reference"],
        ["created_at", "time_series"],
        ["total", "numeric_distribution"],
      ],
    );
    assert.deepEqual(spec.metrics.slice(0, 4), ["planning_time_ms", "execution_time_ms", "shared_hit_blocks", "shared_read_blocks"]);
  });
});

test("postgresaudit benchmark-plan orders foreign-key fixtures and tags enum distributions", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "postgresaudit-benchmark-fk-"));
  const schemaFile = path.join(dir, "schema.sql");
  const originalFile = path.join(dir, "original.sql");
  const optimizedFile = path.join(dir, "optimized.sql");

  try {
    await writeFile(
      schemaFile,
      [
        "create table order_items (",
        "  id bigint primary key,",
        "  order_id bigint,",
        "  sku text,",
        "  quantity integer,",
        "  constraint order_items_order_id_fkey foreign key (order_id) references orders(id)",
        ");",
        "create table orders (",
        "  id bigint primary key,",
        "  customer_id bigint references customers(id),",
        "  status text,",
        "  created_at timestamptz,",
        "  total numeric",
        ");",
        "create table customers (",
        "  id bigint primary key,",
        "  segment text",
        ");",
      ].join("\n"),
      "utf8",
    );
    await writeFile(originalFile, "select * from orders where customer_id = $1 and status = $2 order by created_at desc;\n", "utf8");
    await writeFile(optimizedFile, "select id, created_at, total from orders where customer_id = $1 and status = $2 order by created_at desc;\n", "utf8");

    const result = await runCli([
      "benchmark-plan",
      "--schema",
      schemaFile,
      "--original-query",
      originalFile,
      "--optimized-query",
      optimizedFile,
      "--target-rows",
      "10000",
      "--environment",
      "sandbox",
    ]);

    assert.equal(result.status, 0);
    const spec = JSON.parse(result.stdout) as {
      scripts: Record<string, string>;
      fixture_plan: {
        tables: Array<{
          name: string;
          insertion_order: number;
          columns: Array<{ name: string; role: string; references?: { table: string; column: string }; distribution?: { values: string[] } }>;
        }>;
      };
    };
    assert.deepEqual(spec.fixture_plan.tables.map((table) => table.name), ["customers", "orders", "order_items"]);
    assert.deepEqual(spec.fixture_plan.tables.map((table) => table.insertion_order), [1, 2, 3]);
    const orders = spec.fixture_plan.tables.find((table) => table.name === "orders");
    const items = spec.fixture_plan.tables.find((table) => table.name === "order_items");
    assert.deepEqual(orders?.columns.find((column) => column.name === "customer_id"), {
      name: "customer_id",
      type: "bigint",
      role: "foreign_key_reference",
      references: { table: "customers", column: "id" },
      distribution: {
        strategy: "cross_table_ratio_reference",
        referenced_table: "customers",
        referenced_column: "id",
        referenced_key_space: 100,
        child_rows_per_referenced_key: 100,
        review_required: true,
      },
    });
    assert.deepEqual(orders?.columns.find((column) => column.name === "status")?.role, "enum_distribution");
    assert.deepEqual(orders?.columns.find((column) => column.name === "status")?.distribution?.values, ["active", "pending", "archived", "cancelled"]);
    assert.deepEqual(items?.columns.find((column) => column.name === "order_id")?.references, { table: "orders", column: "id" });
    assert.ok(spec.scripts.data_generation.indexOf('insert into "customers"') < spec.scripts.data_generation.indexOf('insert into "orders"'));
    assert.ok(spec.scripts.data_generation.indexOf('insert into "orders"') < spec.scripts.data_generation.indexOf('insert into "order_items"'));
    assert.match(spec.scripts.data_generation, /case \(gs % 4\)/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("postgresaudit benchmark-plan exposes cross-table ratio hints for foreign key fixture data", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "postgresaudit-benchmark-cross-table-ratio-"));
  const schemaFile = path.join(dir, "schema.sql");
  const originalFile = path.join(dir, "original.sql");
  const optimizedFile = path.join(dir, "optimized.sql");

  try {
    await writeFile(
      schemaFile,
      [
        "create table customers (",
        "  id bigint primary key,",
        "  segment text",
        ");",
        "create table orders (",
        "  id bigint primary key,",
        "  customer_id bigint references customers(id),",
        "  status text",
        ");",
        "create table order_items (",
        "  id bigint primary key,",
        "  order_id bigint references orders(id),",
        "  sku text",
        ");",
      ].join("\n"),
      "utf8",
    );
    await writeFile(originalFile, "select * from orders where customer_id = $1;\n", "utf8");
    await writeFile(optimizedFile, "select * from orders where customer_id = $1;\n", "utf8");

    const result = await runCli([
      "benchmark-plan",
      "--schema",
      schemaFile,
      "--original-query",
      originalFile,
      "--optimized-query",
      optimizedFile,
      "--target-rows",
      "10000",
      "--environment",
      "sandbox",
    ]);

    assert.equal(result.status, 0);
    const spec = JSON.parse(result.stdout) as {
      scripts: Record<string, string>;
      fixture_plan: {
        tables: Array<{
          name: string;
          columns: Array<{ name: string; role: string; distribution?: Record<string, unknown> }>;
        }>;
      };
    };
    const orders = spec.fixture_plan.tables.find((table) => table.name === "orders");
    const items = spec.fixture_plan.tables.find((table) => table.name === "order_items");
    assert.deepEqual(orders?.columns.find((column) => column.name === "customer_id")?.distribution, {
      strategy: "cross_table_ratio_reference",
      referenced_table: "customers",
      referenced_column: "id",
      referenced_key_space: 100,
      child_rows_per_referenced_key: 100,
      review_required: true,
    });
    assert.deepEqual(items?.columns.find((column) => column.name === "order_id")?.distribution, {
      strategy: "cross_table_ratio_reference",
      referenced_table: "orders",
      referenced_column: "id",
      referenced_key_space: 100,
      child_rows_per_referenced_key: 100,
      review_required: true,
    });
    assert.match(spec.scripts.data_generation, /Cross-table ratio hints for orders/i);
    assert.match(spec.scripts.data_generation, /customer_id -> customers\.id uses 100 referenced keys/i);
    assert.match(spec.scripts.data_generation, /order_id -> orders\.id uses 100 referenced keys/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("postgresaudit benchmark-plan exposes composite foreign key groups", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "postgresaudit-benchmark-composite-fk-"));
  const schemaFile = path.join(dir, "schema.sql");
  const originalFile = path.join(dir, "original.sql");
  const optimizedFile = path.join(dir, "optimized.sql");

  try {
    await writeFile(
      schemaFile,
      [
        "create table customers (",
        "  region_id bigint,",
        "  customer_id bigint,",
        "  segment text,",
        "  primary key (region_id, customer_id)",
        ");",
        "create table invoices (",
        "  id bigint primary key,",
        "  region_id bigint,",
        "  customer_id bigint,",
        "  invoice_date date,",
        "  amount numeric,",
        "  constraint invoices_customer_fk foreign key (region_id, customer_id) references customers(region_id, customer_id)",
        ");",
      ].join("\n"),
      "utf8",
    );
    await writeFile(originalFile, "select * from invoices where region_id = $1 and customer_id = $2;\n", "utf8");
    await writeFile(optimizedFile, "select id, amount from invoices where region_id = $1 and customer_id = $2;\n", "utf8");

    const result = await runCli([
      "benchmark-plan",
      "--schema",
      schemaFile,
      "--original-query",
      originalFile,
      "--optimized-query",
      optimizedFile,
      "--target-rows",
      "5000",
      "--environment",
      "sandbox",
    ]);

    assert.equal(result.status, 0);
    const spec = JSON.parse(result.stdout) as {
      fixture_plan: {
        tables: Array<{
          name: string;
          foreign_keys?: Array<{
            columns: string[];
            referenced_table: string;
            referenced_columns: string[];
            composite: boolean;
            column_pairs: Array<{ column: string; referenced_column: string }>;
          }>;
          columns: Array<{ name: string; role: string; references?: { table: string; column: string } }>;
        }>;
      };
    };
    assert.deepEqual(spec.fixture_plan.tables.map((table) => table.name), ["customers", "invoices"]);
    const invoices = spec.fixture_plan.tables.find((table) => table.name === "invoices");
    assert.deepEqual(invoices?.foreign_keys, [
      {
        columns: ["region_id", "customer_id"],
        referenced_table: "customers",
        referenced_columns: ["region_id", "customer_id"],
        composite: true,
        column_pairs: [
          { column: "region_id", referenced_column: "region_id" },
          { column: "customer_id", referenced_column: "customer_id" },
        ],
      },
    ]);
    assert.deepEqual(invoices?.columns.find((column) => column.name === "region_id")?.references, { table: "customers", column: "region_id" });
    assert.deepEqual(invoices?.columns.find((column) => column.name === "customer_id")?.references, { table: "customers", column: "customer_id" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("postgresaudit benchmark-plan derives enum distributions from check constraints", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "postgresaudit-benchmark-check-enum-"));
  const schemaFile = path.join(dir, "schema.sql");
  const originalFile = path.join(dir, "original.sql");
  const optimizedFile = path.join(dir, "optimized.sql");

  try {
    await writeFile(
      schemaFile,
      [
        "create table orders (",
        "  id bigint primary key,",
        "  status text check (status in ('paid', 'shipped', 'cancelled')),",
        "  fulfillment_state text,",
        "  constraint orders_fulfillment_state_check check (fulfillment_state in ('queued', 'packed', 'sent'))",
        ");",
      ].join("\n"),
      "utf8",
    );
    await writeFile(originalFile, "select * from orders where status = $1;\n", "utf8");
    await writeFile(optimizedFile, "select id from orders where status = $1;\n", "utf8");

    const result = await runCli([
      "benchmark-plan",
      "--schema",
      schemaFile,
      "--original-query",
      originalFile,
      "--optimized-query",
      optimizedFile,
      "--target-rows",
      "1000",
      "--environment",
      "sandbox",
    ]);

    assert.equal(result.status, 0);
    const spec = JSON.parse(result.stdout) as {
      scripts: Record<string, string>;
      fixture_plan: {
        tables: Array<{
          columns: Array<{ name: string; role: string; distribution?: { values: string[] } }>;
        }>;
      };
    };
    const orders = spec.fixture_plan.tables.find((table) => table.columns.some((column) => column.name === "status"));
    assert.deepEqual(orders?.columns.find((column) => column.name === "status")?.distribution?.values, ["paid", "shipped", "cancelled"]);
    assert.deepEqual(orders?.columns.find((column) => column.name === "fulfillment_state")?.distribution?.values, ["queued", "packed", "sent"]);
    assert.match(spec.scripts.data_generation, /'paid'/);
    assert.match(spec.scripts.data_generation, /'queued'/);
    assert.doesNotMatch(spec.scripts.data_generation, /'active'/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("postgresaudit benchmark-plan exposes complex check constraints for fixture review", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "postgresaudit-benchmark-complex-check-"));
  const schemaFile = path.join(dir, "schema.sql");
  const originalFile = path.join(dir, "original.sql");
  const optimizedFile = path.join(dir, "optimized.sql");

  try {
    await writeFile(
      schemaFile,
      [
        "create table order_lines (",
        "  id bigint primary key,",
        "  quantity integer check (quantity > 0),",
        "  unit_price numeric check (unit_price >= 0),",
        "  discount_price numeric,",
        "  constraint discount_not_above_unit check (discount_price <= unit_price),",
        "  constraint positive_quantity_price check (quantity > 0 and unit_price >= 0)",
        ");",
      ].join("\n"),
      "utf8",
    );
    await writeFile(originalFile, "select * from order_lines where quantity > $1;\n", "utf8");
    await writeFile(optimizedFile, "select id from order_lines where quantity > $1;\n", "utf8");

    const result = await runCli([
      "benchmark-plan",
      "--schema",
      schemaFile,
      "--original-query",
      originalFile,
      "--optimized-query",
      optimizedFile,
      "--target-rows",
      "1000",
      "--environment",
      "sandbox",
    ]);

    assert.equal(result.status, 0);
    const spec = JSON.parse(result.stdout) as {
      scripts: Record<string, string>;
      fixture_plan: {
        tables: Array<{
          name: string;
          check_constraints?: Array<{
            name: string;
            expression: string;
            columns: string[];
            kind: string;
            fixture_generation: { status: string; review_required: boolean };
          }>;
        }>;
      };
    };
    const table = spec.fixture_plan.tables.find((item) => item.name === "order_lines");
    assert.deepEqual(
      table?.check_constraints?.map((check) => ({
        name: check.name,
        columns: check.columns,
        kind: check.kind,
        reviewRequired: check.fixture_generation.review_required,
      })),
      [
        { name: "quantity_check", columns: ["quantity"], kind: "complex_check", reviewRequired: true },
        { name: "unit_price_check", columns: ["unit_price"], kind: "complex_check", reviewRequired: true },
        { name: "discount_not_above_unit", columns: ["unit_price", "discount_price"], kind: "complex_check", reviewRequired: true },
        { name: "positive_quantity_price", columns: ["quantity", "unit_price"], kind: "complex_check", reviewRequired: true },
      ],
    );
    assert.match(spec.scripts.data_generation, /CHECK constraints detected for order_lines/i);
    assert.match(spec.scripts.data_generation, /discount_not_above_unit/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("postgresaudit benchmark-plan tags hotspot dimensions and recent-heavy time-series distributions", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "postgresaudit-benchmark-skew-"));
  const schemaFile = path.join(dir, "schema.sql");
  const originalFile = path.join(dir, "original.sql");
  const optimizedFile = path.join(dir, "optimized.sql");

  try {
    await writeFile(
      schemaFile,
      [
        "create table events (",
        "  id bigint primary key,",
        "  tenant_id bigint,",
        "  user_id bigint,",
        "  created_at timestamptz,",
        "  amount numeric,",
        "  status text",
        ");",
      ].join("\n"),
      "utf8",
    );
    await writeFile(originalFile, "select * from events where tenant_id = $1 and created_at >= now() - interval '30 days';\n", "utf8");
    await writeFile(optimizedFile, "select id, amount from events where tenant_id = $1 and created_at >= now() - interval '30 days';\n", "utf8");

    const result = await runCli([
      "benchmark-plan",
      "--schema",
      schemaFile,
      "--original-query",
      originalFile,
      "--optimized-query",
      optimizedFile,
      "--target-rows",
      "10000000",
      "--environment",
      "sandbox",
    ]);

    assert.equal(result.status, 0);
    const spec = JSON.parse(result.stdout) as {
      scripts: Record<string, string>;
      fixture_plan: {
        tables: Array<{
          columns: Array<{ name: string; role: string; distribution?: Record<string, unknown> }>;
        }>;
      };
    };
    const events = spec.fixture_plan.tables.find((table) => table.columns.some((column) => column.name === "tenant_id"));
    assert.deepEqual(events?.columns.find((column) => column.name === "tenant_id")?.distribution, {
      strategy: "hotspot_dimension",
      hot_key_percent: 5,
      hot_row_percent: 80,
    });
    assert.deepEqual(events?.columns.find((column) => column.name === "created_at")?.distribution, {
      strategy: "recent_heavy_time_series",
      recent_days: 30,
      recent_row_percent: 70,
      history_days: 365,
    });
    assert.match(spec.scripts.data_generation, /case when \(gs % 10\) < 8/i);
    assert.match(spec.scripts.data_generation, /gs % 30/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("postgresaudit benchmark-plan applies fixture distribution config to plan metadata and SQL", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "postgresaudit-benchmark-fixture-config-"));
  const schemaFile = path.join(dir, "schema.sql");
  const originalFile = path.join(dir, "original.sql");
  const optimizedFile = path.join(dir, "optimized.sql");
  const fixtureConfigFile = path.join(dir, "fixture-config.json");

  try {
    await writeFile(
      schemaFile,
      [
        "create table customers (",
        "  id bigint primary key,",
        "  segment text",
        ");",
        "create table events (",
        "  id bigint primary key,",
        "  tenant_id bigint,",
        "  customer_id bigint references customers(id),",
        "  created_at timestamp,",
        "  amount numeric",
        ");",
      ].join("\n"),
      "utf8",
    );
    await writeFile(originalFile, "select * from events where tenant_id = $1 and created_at > now() - interval '7 days';\n", "utf8");
    await writeFile(optimizedFile, "select id, amount from events where tenant_id = $1 and created_at > now() - interval '7 days';\n", "utf8");
    await writeFile(
      fixtureConfigFile,
      JSON.stringify({
        version: "postgresaudit-fixture-config-v1",
        distributions: {
          hotspot_dimension: { hot_key_percent: 10, hot_row_percent: 90 },
          recent_heavy_time_series: { recent_days: 14, recent_row_percent: 85, history_days: 730 },
          cross_table_ratio_reference: { referenced_key_space: 250 },
        },
      }),
      "utf8",
    );

    const result = await runCli([
      "benchmark-plan",
      "--schema",
      schemaFile,
      "--original-query",
      originalFile,
      "--optimized-query",
      optimizedFile,
      "--target-rows",
      "10000",
      "--environment",
      "sandbox",
      "--fixture-config",
      fixtureConfigFile,
    ]);

    assert.equal(result.status, 0);
    const spec = JSON.parse(result.stdout) as {
      inputs: { fixture_config_file?: string; fixture_config_sha256?: string };
      scripts: Record<string, string>;
      fixture_plan: {
        tables: Array<{
          name: string;
          columns: Array<{ name: string; distribution?: Record<string, unknown> }>;
        }>;
      };
    };
    const events = spec.fixture_plan.tables.find((table) => table.name === "events");
    assert.equal(spec.inputs.fixture_config_file, fixtureConfigFile);
    assert.equal(typeof spec.inputs.fixture_config_sha256, "string");
    assert.deepEqual(events?.columns.find((column) => column.name === "tenant_id")?.distribution, {
      strategy: "hotspot_dimension",
      hot_key_percent: 10,
      hot_row_percent: 90,
    });
    assert.deepEqual(events?.columns.find((column) => column.name === "created_at")?.distribution, {
      strategy: "recent_heavy_time_series",
      recent_days: 14,
      recent_row_percent: 85,
      history_days: 730,
    });
    assert.deepEqual(events?.columns.find((column) => column.name === "customer_id")?.distribution, {
      strategy: "cross_table_ratio_reference",
      referenced_table: "customers",
      referenced_column: "id",
      referenced_key_space: 250,
      child_rows_per_referenced_key: 40,
      review_required: true,
    });
    assert.match(spec.scripts.data_generation, /case when \(gs % 10\) < 9/i);
    assert.match(spec.scripts.data_generation, /case when \(gs % 100\) < 85/i);
    assert.match(spec.scripts.data_generation, /gs % 14/i);
    assert.match(spec.scripts.data_generation, /gs % 730/i);
    assert.match(spec.scripts.data_generation, /customer_id -> customers\.id uses 250 referenced keys/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("postgresaudit benchmark-plan rejects unsafe fixture distribution config", async () => {
  await withBenchmarkFiles(async ({ schemaFile, originalFile, optimizedFile }) => {
    const fixtureConfigFile = path.join(path.dirname(schemaFile), "bad-fixture-config.json");
    await writeFile(
      fixtureConfigFile,
      JSON.stringify({
        version: "postgresaudit-fixture-config-v1",
        distributions: {
          hotspot_dimension: { hot_key_percent: 0, hot_row_percent: 101 },
        },
      }),
      "utf8",
    );

    const result = await runCli([
      "benchmark-plan",
      "--schema",
      schemaFile,
      "--original-query",
      originalFile,
      "--optimized-query",
      optimizedFile,
      "--fixture-config",
      fixtureConfigFile,
    ]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /fixture config/i);
  });
});

test("postgresaudit benchmark-plan writes a safe dry-run spec to --out", async () => {
  await withBenchmarkFiles(async ({ schemaFile, originalFile, optimizedFile, outFile }) => {
    const result = await runCli([
      "benchmark-plan",
      "--schema",
      schemaFile,
      "--original-query",
      originalFile,
      "--optimized-query",
      optimizedFile,
      "--target-rows",
      "250000",
      "--environment",
      "staging",
      "--out",
      outFile,
    ]);

    assert.equal(result.status, 0);
    assert.match(result.stderr, /Wrote .*benchmark/i);
    const spec = JSON.parse(await readFile(outFile, "utf8")) as { environment: string; target_rows: number };
    assert.equal(spec.environment, "staging");
    assert.equal(spec.target_rows, 250000);
  });
});

test("postgresaudit benchmark-plan rejects production benchmark execution plans", async () => {
  await withBenchmarkFiles(async ({ schemaFile, originalFile, optimizedFile }) => {
    const result = await runCli([
      "benchmark-plan",
      "--schema",
      schemaFile,
      "--original-query",
      originalFile,
      "--optimized-query",
      optimizedFile,
      "--environment",
      "production",
    ]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /production benchmark is not supported/i);
  });
});

async function writeBenchmarkSpec(files: { schemaFile: string; originalFile: string; optimizedFile: string; outFile: string }, targetRows = "10000000", environment = "sandbox") {
  const result = await runCli([
    "benchmark-plan",
    "--schema",
    files.schemaFile,
    "--original-query",
    files.originalFile,
    "--optimized-query",
    files.optimizedFile,
    "--target-rows",
    targetRows,
    "--environment",
    environment,
    "--out",
    files.outFile,
  ]);

  assert.equal(result.status, 0);
}

test("postgresaudit benchmark-run dry-run emits upload-compatible artifact without executing SQL", async () => {
  await withBenchmarkFiles(async (files) => {
    await writeBenchmarkSpec(files);
    const result = await runCli(["benchmark-run", "--spec", files.outFile, "--dry-run"]);

    assert.equal(result.status, 0);
    const artifact = JSON.parse(result.stdout) as {
      version: string;
      dry_run: boolean;
      source_spec: { version: string; target_rows: number };
      execution_boundary: {
        web_executes_sql: boolean;
        local_companion_executed_sql: boolean;
        dry_run_only: boolean;
      };
      before: { status: string };
      after: { status: string };
      summary: { verdict: string; reason: string };
      steps: Array<{ id: string; status: string }>;
      redaction: { sql_text_included: boolean };
      fixture_plan_summary: {
        table_count: number;
        distribution_strategies: string[];
      };
    };

    assert.equal(artifact.version, "sql-performance-validation-artifact-v1");
    assert.equal(artifact.dry_run, true);
    assert.equal(artifact.source_spec.version, "sql-performance-validation-spec-v1");
    assert.equal(artifact.source_spec.target_rows, 10000000);
    assert.equal(artifact.execution_boundary.web_executes_sql, false);
    assert.equal(artifact.execution_boundary.local_companion_executed_sql, false);
    assert.equal(artifact.execution_boundary.dry_run_only, true);
    assert.equal(artifact.before.status, "not_executed");
    assert.equal(artifact.after.status, "not_executed");
    assert.equal(artifact.summary.verdict, "inconclusive");
    assert.equal(artifact.summary.reason, "dry_run_only_no_sql_executed");
    assert.equal(artifact.redaction.sql_text_included, false);
    assert.equal(artifact.fixture_plan_summary.table_count, 1);
    assert.deepEqual(artifact.fixture_plan_summary.distribution_strategies, ["hotspot_dimension", "recent_heavy_time_series"]);
    assert.deepEqual(
      artifact.steps.map((step) => `${step.id}:${step.status}`),
      ["schema_import:planned", "data_generation:planned", "before_query:planned", "after_query:planned", "artifact_capture:planned"],
    );
  });
});

test("postgresaudit benchmark-run dry-run writes artifact to --out", async () => {
  await withBenchmarkFiles(async (files) => {
    await writeBenchmarkSpec(files, "250000");
    const artifactFile = path.join(path.dirname(files.outFile), "artifact.json");
    const result = await runCli(["benchmark-run", "--spec", files.outFile, "--dry-run", "--out", artifactFile]);

    assert.equal(result.status, 0);
    assert.match(result.stderr, /Wrote .*benchmark artifact/i);
    const artifact = JSON.parse(await readFile(artifactFile, "utf8")) as { version: string; source_spec: { target_rows: number } };
    assert.equal(artifact.version, "sql-performance-validation-artifact-v1");
    assert.equal(artifact.source_spec.target_rows, 250000);
  });
});

test("postgresaudit benchmark-run requires explicit confirmation before live sandbox execution", async () => {
  await withBenchmarkFiles(async (files) => {
    await writeBenchmarkSpec(files);
    const result = await runCli(["benchmark-run", "--spec", files.outFile]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /i-understand-benchmark-runs-sql/i);
  });
});

test("postgresaudit benchmark-run live mode requires a benchmark database url", async () => {
  await withBenchmarkFiles(async (files) => {
    await writeBenchmarkSpec(files);
    const cli = await import(`${pathToFileURL(cliPath).href}?benchmark-run-url-${Date.now()}`) as {
      buildBenchmarkRunArtifact: (args: Record<string, unknown>, clientFactory: () => FakeBenchmarkClient) => Promise<unknown>;
    };

    await assert.rejects(
      () => cli.buildBenchmarkRunArtifact({
        benchmarkSpecFile: files.outFile,
        dryRun: false,
        benchmarkConfirmed: true,
      }, () => new FakeBenchmarkClient([100])),
      /Missing --url|BENCHMARK_DATABASE_URL/i,
    );
  });
});

test("postgresaudit benchmark-run live mode rejects production_readonly specs", async () => {
  await withBenchmarkFiles(async (files) => {
    await writeBenchmarkSpec(files, "1000", "production_readonly");
    const cli = await import(`${pathToFileURL(cliPath).href}?benchmark-run-env-${Date.now()}`) as {
      buildBenchmarkRunArtifact: (args: Record<string, unknown>, clientFactory: () => FakeBenchmarkClient) => Promise<unknown>;
    };

    await assert.rejects(
      () => cli.buildBenchmarkRunArtifact({
        benchmarkSpecFile: files.outFile,
        dryRun: false,
        benchmarkConfirmed: true,
        url: "postgres://readonly:secret@localhost/prod",
      }, () => new FakeBenchmarkClient([100])),
      /sandbox or staging/i,
    );
  });
});

test("postgresaudit benchmark-run can execute measured sandbox evidence with an injected client", async () => {
  await withBenchmarkFiles(async (files) => {
    await writeBenchmarkSpec(files, "1000");
    const rawSpec = JSON.parse(await readFile(files.outFile, "utf8"));
    rawSpec.run_policy = { warmup_runs: 0, measured_runs: 2, statement_timeout: "10s" };
    await writeFile(files.outFile, JSON.stringify(rawSpec));
    const cli = await import(`${pathToFileURL(cliPath).href}?benchmark-run-${Date.now()}`) as {
      buildBenchmarkRunArtifact: (args: Record<string, unknown>, clientFactory: () => FakeBenchmarkClient) => Promise<{
        dry_run: boolean;
        execution_boundary: { local_companion_executed_sql: boolean; dry_run_only: boolean; production_execution_allowed: boolean };
        before: { status: string; metrics: { p50_ms: number; p95_ms: number; scan_type: string } };
        after: { status: string; metrics: { p50_ms: number; p95_ms: number; scan_type: string } };
        summary: { verdict: string; reason: string; evidence_complete: boolean };
        steps: Array<{ id: string; status: string }>;
        fixture_plan_summary: {
          table_count: number;
          distribution_strategies: string[];
        };
      }>;
    };
    const fakeClient = new FakeBenchmarkClient([1200, 1000, 310, 300]);

    const artifact = await cli.buildBenchmarkRunArtifact({
      benchmarkSpecFile: files.outFile,
      dryRun: false,
      benchmarkConfirmed: true,
      url: "postgres://sandbox:secret@localhost/bench",
    }, () => fakeClient);

    assert.equal(artifact.dry_run, false);
    assert.equal(artifact.execution_boundary.local_companion_executed_sql, true);
    assert.equal(artifact.execution_boundary.dry_run_only, false);
    assert.equal(artifact.execution_boundary.production_execution_allowed, false);
    assert.equal(artifact.before.status, "executed");
    assert.equal(artifact.after.status, "executed");
    assert.equal(artifact.before.metrics.p50_ms, 1100);
    assert.equal(artifact.after.metrics.p95_ms, 309.5);
    assert.equal(artifact.summary.verdict, "passed");
    assert.equal(artifact.summary.evidence_complete, true);
    assert.equal(artifact.fixture_plan_summary.table_count, 1);
    assert.deepEqual(artifact.fixture_plan_summary.distribution_strategies, ["hotspot_dimension", "recent_heavy_time_series"]);
    assert.deepEqual(
      artifact.steps.map((step) => `${step.id}:${step.status}`),
      ["schema_import:skipped", "data_generation:skipped", "before_query:executed", "after_query:executed", "artifact_capture:completed"],
    );
    assert.equal(fakeClient.queries.some((query) => /EXPLAIN \(ANALYZE, BUFFERS, FORMAT JSON\)/i.test(query)), true);
  });
});

test("postgresaudit benchmark-prepare dry-run emits a fixture preparation artifact without executing SQL", async () => {
  await withBenchmarkFiles(async (files) => {
    await writeBenchmarkSpec(files, "10000000");
    const result = await runCli(["benchmark-prepare", "--spec", files.outFile, "--dry-run"]);

    assert.equal(result.status, 0);
    const artifact = JSON.parse(result.stdout) as {
      version: string;
      dry_run: boolean;
      source_spec: { target_rows: number };
      execution_boundary: {
        web_executes_sql: boolean;
        local_companion_writes_database: boolean;
        database_connection_required_for_this_command: boolean;
      };
      steps: Array<{ id: string; status: string }>;
      summary: { verdict: string; reason: string };
      fixture_plan_summary: {
        target_rows: number;
        table_count: number;
        distribution_strategies: string[];
        column_role_counts: Record<string, number>;
      };
    };

    assert.equal(artifact.version, "sql-performance-fixture-prep-artifact-v1");
    assert.equal(artifact.dry_run, true);
    assert.equal(artifact.source_spec.target_rows, 10000000);
    assert.equal(artifact.execution_boundary.web_executes_sql, false);
    assert.equal(artifact.execution_boundary.local_companion_writes_database, false);
    assert.equal(artifact.execution_boundary.database_connection_required_for_this_command, false);
    assert.deepEqual(
      artifact.steps.map((step) => `${step.id}:${step.status}`),
      ["schema_import:planned", "data_generation:planned", "fixture_ready:planned"],
    );
    assert.equal(artifact.summary.verdict, "planned");
    assert.equal(artifact.summary.reason, "dry_run_only_no_sql_executed");
    assert.equal(artifact.fixture_plan_summary.target_rows, 10000000);
    assert.equal(artifact.fixture_plan_summary.table_count, 1);
    assert.deepEqual(artifact.fixture_plan_summary.distribution_strategies, ["hotspot_dimension", "recent_heavy_time_series"]);
    assert.equal(artifact.fixture_plan_summary.column_role_counts.dimension_reference, 1);
    assert.equal(artifact.fixture_plan_summary.column_role_counts.time_series, 1);
  });
});

test("postgresaudit benchmark-prepare requires explicit confirmation before live fixture preparation", async () => {
  await withBenchmarkFiles(async (files) => {
    await writeBenchmarkSpec(files);
    const result = await runCli(["benchmark-prepare", "--spec", files.outFile, "--url", "postgres://sandbox:secret@localhost/bench"]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /i-understand-benchmark-runs-sql/i);
    assert.doesNotMatch(result.stderr + result.stdout, /secret/);
  });
});

test("postgresaudit benchmark-prepare live mode rejects production_readonly specs", async () => {
  await withBenchmarkFiles(async (files) => {
    await writeBenchmarkSpec(files, "1000", "production_readonly");
    const cli = await import(`${pathToFileURL(cliPath).href}?benchmark-prepare-env-${Date.now()}`) as {
      buildBenchmarkPrepareArtifact: (args: Record<string, unknown>, clientFactory: () => FakeBenchmarkClient) => Promise<unknown>;
    };

    await assert.rejects(
      () => cli.buildBenchmarkPrepareArtifact({
        benchmarkSpecFile: files.outFile,
        dryRun: false,
        benchmarkConfirmed: true,
        url: "postgres://sandbox:secret@localhost/bench",
      }, () => new FakeBenchmarkClient([])),
      /sandbox or staging/i,
    );
  });
});

test("postgresaudit benchmark-prepare can import schema and generate sandbox fixture data with an injected client", async () => {
  await withBenchmarkFiles(async (files) => {
    await writeBenchmarkSpec(files, "1000");
    const cli = await import(`${pathToFileURL(cliPath).href}?benchmark-prepare-${Date.now()}`) as {
      buildBenchmarkPrepareArtifact: (args: Record<string, unknown>, clientFactory: () => FakeBenchmarkClient) => Promise<{
        dry_run: boolean;
        execution_boundary: { local_companion_writes_database: boolean; production_execution_allowed: boolean };
        steps: Array<{ id: string; status: string }>;
        summary: { verdict: string; reason: string };
      }>;
    };
    const fakeClient = new FakeBenchmarkClient([]);

    const artifact = await cli.buildBenchmarkPrepareArtifact({
      benchmarkSpecFile: files.outFile,
      dryRun: false,
      benchmarkConfirmed: true,
      url: "postgres://sandbox:secret@localhost/bench",
    }, () => fakeClient);

    assert.equal(artifact.dry_run, false);
    assert.equal(artifact.execution_boundary.local_companion_writes_database, true);
    assert.equal(artifact.execution_boundary.production_execution_allowed, false);
    assert.deepEqual(
      artifact.steps.map((step) => `${step.id}:${step.status}`),
      ["schema_import:executed", "data_generation:executed", "fixture_ready:completed"],
    );
    assert.equal(artifact.summary.verdict, "completed");
    assert.equal(artifact.summary.reason, "sandbox_fixture_prepared");
    assert.equal(fakeClient.queries.some((query) => /create table orders/i.test(query)), true);
    assert.equal(fakeClient.queries.some((query) => /insert into "?orders"?/i.test(query)), true);
    assert.deepEqual(fakeClient.queries.filter((query) => /^(begin|commit)$/i.test(query)), ["begin", "commit"]);
  });
});

class FakeBenchmarkClient {
  queries: string[] = [];
  private readonly executionTimes: number[];
  private explainCalls = 0;

  constructor(executionTimes: number[]) {
    this.executionTimes = executionTimes;
  }

  async connect() {}

  async end() {}

  async query(sql: string) {
    this.queries.push(sql);
    if (!/EXPLAIN/i.test(sql)) return { rows: [] };
    const executionTime = this.executionTimes[this.explainCalls++] ?? 500;
    const nodeType = executionTime > 500 ? "Seq Scan" : "Index Scan";
    return {
      rows: [{
        "QUERY PLAN": [{
          "Planning Time": 2,
          "Execution Time": executionTime,
          Plan: {
            "Node Type": nodeType,
            "Actual Rows": 42,
            "Shared Hit Blocks": 10,
            "Shared Read Blocks": nodeType === "Seq Scan" ? 6 : 1,
            "Temp Written Blocks": 0,
          },
        }],
      }],
    };
  }
}

test("postgresaudit explain exits 1 when query file is missing", async () => {
  const result = await runCli(["explain", "--url", "postgres://user:secret@localhost/db"]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /query-file/i);
  assert.doesNotMatch(result.stderr + result.stdout, /secret/);
});

test("postgresaudit explain rejects mutation queries before connecting", async () => {
  await withQueryFile("update users set admin = true where id = 1;\n", async (queryFile) => {
    const result = await runCli(["explain", "--url", "postgres://user:secret@localhost/db", "--query-file", queryFile]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /only.*select|mutation|ddl|safe/i);
    assert.doesNotMatch(result.stderr + result.stdout, /secret/);
  });
});

test("postgresaudit explain rejects multiple statements before connecting", async () => {
  await withQueryFile("/* lead comment */\nselect 1; select 2;\n", async (queryFile) => {
    const result = await runCli(["explain", "--url", "postgres://user:secret@localhost/db", "--query-file", queryFile]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /single|multiple|statement/i);
    assert.doesNotMatch(result.stderr + result.stdout, /secret/);
  });
});

test("postgresaudit explain output helper emits upload-compatible content and safety metadata", async () => {
  const cliModule = (await import(pathToFileURL(cliPath).href)) as {
    buildExplainOutput: (input: {
      querySql: string;
      planRows: Array<Record<string, unknown>>;
      analyze: boolean;
    }) => {
      meta: { command: string; collector_version: string };
      query_sha256: string;
      safety: { analyze: boolean; read_only: boolean; upload_content_path: string };
      content: string;
      plan_rows: Array<Record<string, unknown>>;
    };
  };

  const plan = [{ Plan: { "Node Type": "Seq Scan", "Relation Name": "orders" } }];
  const output = cliModule.buildExplainOutput({
    querySql: "select * from orders",
    planRows: [{ "QUERY PLAN": plan }],
    analyze: false,
  });

  assert.equal(output.meta.command, "explain");
  assert.equal(output.meta.collector_version, "0.1.0");
  assert.match(output.query_sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(output.safety, { analyze: false, read_only: true, upload_content_path: "content" });
  assert.equal(output.content, JSON.stringify(plan));
  assert.deepEqual(output.plan_rows, [{ "QUERY PLAN": plan }]);
});

test("postgresaudit explain output helper redacts sensitive plan literals before writing files", async () => {
  const cliModule = (await import(pathToFileURL(cliPath).href)) as {
    buildExplainOutput: (input: {
      querySql: string;
      planRows: Array<Record<string, unknown>>;
      analyze: boolean;
    }) => { content: string; plan_rows: Array<Record<string, unknown>> };
  };

  const output = cliModule.buildExplainOutput({
    querySql: "select * from users where email = 'owner@example.com'",
    planRows: [
      {
        "QUERY PLAN": [
          {
            Plan: {
              "Node Type": "Seq Scan",
              Filter: "(email = 'owner@example.com'::text AND password = 'secret-password'::text)",
              password: "secret-password",
              client_secret: "abc123def456ghi789jkl012mno345pq",
            },
          },
        ],
      },
    ],
    analyze: false,
  });

  const serialized = JSON.stringify(output);
  assert.doesNotMatch(serialized, /owner@example\.com|secret-password/);
  assert.match(serialized, /\[REDACTED_EMAIL\]|\[REDACTED_PASSWORD\]/);
});

test("postgresaudit explain output helper redacts quoted secret identifiers inside plan filters", async () => {
  const cliModule = (await import(pathToFileURL(cliPath).href)) as {
    buildExplainOutput: (input: {
      querySql: string;
      planRows: Array<Record<string, unknown>>;
      analyze: boolean;
    }) => { content: string; plan_rows: Array<Record<string, unknown>> };
  };

  const output = cliModule.buildExplainOutput({
    querySql: "select * from users where password = 'secret-password'",
    planRows: [
      {
        "QUERY PLAN": [
          {
            Plan: {
              "Node Type": "Seq Scan",
              Filter: "(\"password\" = 'secret-password'::text AND client_secret = 'abc123def456ghi789jkl012mno345pq'::text)",
            },
          },
        ],
      },
    ],
    analyze: false,
  });

  const serialized = JSON.stringify(output);
  assert.doesNotMatch(serialized, /secret-password|abc123def456ghi789jkl012mno345pq/);
  assert.match(serialized, /\[REDACTED_PASSWORD\]/);
  assert.match(serialized, /\[REDACTED_SECRET\]/);
});

test("postgresaudit explain runs the safe DB query sequence with an injectable client", async () => {
  await withQueryFile("/* inspected query */\nselect * from orders where id = 1;\n", async (queryFile) => {
    const cliModule = (await import(pathToFileURL(cliPath).href)) as {
      explain: (
        args: { url: string; queryFile: string; analyze: boolean; analyzeConfirmed: boolean },
        clientFactory: () => FakeExplainClient,
      ) => Promise<{
        meta: { command: string };
        safety: { analyze: boolean; read_only: boolean; upload_content_path: string };
        content: string;
        query_sha256: string;
      }>;
    };
    const client = new FakeExplainClient([{ "QUERY PLAN": [{ Plan: { "Node Type": "Seq Scan" } }] }]);

    const output = await cliModule.explain(
      { url: "postgres://user:secret@localhost/db", queryFile, analyze: false, analyzeConfirmed: false },
      () => client,
    );

    assert.deepEqual(client.operations, [
      "connect",
      "query:set statement_timeout = '15s'",
      "query:set lock_timeout = '2s'",
      "query:set default_transaction_read_only = on",
      "query:EXPLAIN (FORMAT JSON, BUFFERS) /* inspected query */\nselect * from orders where id = 1",
      "end",
    ]);
    assert.equal(output.meta.command, "explain");
    assert.deepEqual(output.safety, { analyze: false, read_only: true, upload_content_path: "content" });
    assert.equal(output.content, JSON.stringify([{ Plan: { "Node Type": "Seq Scan" } }]));
    assert.match(output.query_sha256, /^[a-f0-9]{64}$/);
  });
});

test("postgresaudit explain closes the DB client when EXPLAIN fails", async () => {
  await withQueryFile("select * from orders;\n", async (queryFile) => {
    const cliModule = (await import(pathToFileURL(cliPath).href)) as {
      explain: (
        args: { url: string; queryFile: string; analyze: boolean; analyzeConfirmed: boolean },
        clientFactory: () => FakeExplainClient,
      ) => Promise<unknown>;
    };
    const client = new FakeExplainClient([], new Error("planner failed"));

    await assert.rejects(
      () =>
        cliModule.explain(
          { url: "postgres://user:secret@localhost/db", queryFile, analyze: false, analyzeConfirmed: false },
          () => client,
        ),
      /planner failed/,
    );

    assert.equal(client.operations.at(-1), "end");
  });
});

test("postgresaudit validate summarizes valid audit json without a database connection", async () => {
  await withAuditFiles(async ({ validFile }) => {
    const result = await runCli(["validate", "--file", validFile]);

    assert.equal(result.status, 0);
    assert.match(result.stdout, /local_cli_test/);
    assert.match(result.stdout, /collector[_ ]version/i);
    assert.match(result.stdout, /9\.9\.9-test/);
    assertCount(result.stdout, "tables?", 1);
    assertCount(result.stdout, "indexes?", 1);
    assertCount(result.stdout, "queries?", 1);
    assertCount(result.stdout, "findings?", 1);
    assertCount(result.stdout, "columns?", 2);
    assertCount(result.stdout, "constraints?", 1);
    assertCount(result.stdout, "foreign keys?", 1);
    assertCount(result.stdout, "relation stats?", 1);
    assertCount(result.stdout, "index definitions?", 1);
    assertCount(result.stdout, "column statistics?", 1);
    assert.match(result.stdout, /pg_stat_statements/i);
    assert.match(result.stdout, /coverage/i);
  });
});

test("postgresaudit validate exits 1 for invalid collector json", async () => {
  await withAuditFiles(async ({ invalidFile }) => {
    const result = await runCli(["validate", "--file", invalidFile]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /invalid|collector/i);
  });
});

test("postgresaudit validate exits 1 for invalid catalog json", async () => {
  await withAuditFiles(async ({ invalidCatalogFile }) => {
    const result = await runCli(["validate", "--file", invalidCatalogFile]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /catalog/i);
  });
});

test("postgresaudit validate exits 1 for invalid evidence pack v2 rows", async () => {
  await withAuditFiles(async ({ invalidEvidencePackFile }) => {
    const result = await runCli(["validate", "--file", invalidEvidencePackFile]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /column_statistics/i);
  });
});

test("postgresaudit handoff writes markdown handoff to stdout", async () => {
  await withAuditFiles(async ({ validFile }) => {
    const result = await runCli(["handoff", "--file", validFile]);

    assert.equal(result.status, 0);
    assert.match(result.stdout, /^# .+/m);
    assert.match(result.stdout, /safety boundary|safety boundaries|安全边界/i);
    assert.match(result.stdout, /production credentials|生产凭据/i);
    assert.match(result.stdout, /does not execute|no production writes|不执行生产变更/i);
    assert.match(result.stdout, /top findings|主要发现/i);
    assert.match(result.stdout, /EXPLAIN/i);
    assert.match(result.stdout, /catalog/i);
    assertCount(result.stdout, "columns?", 2);
    assertCount(result.stdout, "constraints?", 1);
    assertCount(result.stdout, "foreign keys?", 1);
    assertCount(result.stdout, "relation stats?", 1);
    assertCount(result.stdout, "index definitions?", 1);
    assertCount(result.stdout, "column statistics?", 1);
    assert.match(result.stdout, /upload next steps|upload|上传下一步/i);
  });
});

test("postgresaudit handoff writes markdown handoff to --out", async () => {
  await withAuditFiles(async ({ validFile }) => {
    const outFile = path.join(path.dirname(validFile), "handoff.md");
    const result = await runCli(["handoff", "--file", validFile, "--out", outFile]);

    assert.equal(result.status, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Wrote/);

    const markdown = await readFile(outFile, "utf8");
    assert.match(markdown, /^# .+/m);
    assert.match(markdown, /not uploaded automatically|upload stays manual|手动上传/i);
    assert.match(markdown, /EXPLAIN/i);
  });
});
