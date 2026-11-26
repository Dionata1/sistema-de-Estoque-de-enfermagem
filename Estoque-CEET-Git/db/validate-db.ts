import "dotenv/config";
import pg from "pg";

const c = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
await c.connect();

const t = await c.query(
  "select table_name from information_schema.tables where table_schema='public' order by 1",
);
console.log("tables(" + t.rowCount + "):");
console.log(t.rows.map((r) => r.table_name).join(", "));

const pk = await c.query(
  "select tc.table_name, kcu.column_name from information_schema.table_constraints tc join information_schema.key_column_usage kcu on tc.constraint_name=kcu.constraint_name where tc.constraint_type='PRIMARY KEY' and tc.table_schema='public' order by 1",
);
console.log("PKs:", pk.rowCount);

const fk = await c.query(
  "select count(*)::int n from information_schema.table_constraints where constraint_type='FOREIGN KEY' and table_schema='public'",
);
console.log("FKs:", fk.rows[0].n);

const jb = await c.query(
  "select table_name, column_name from information_schema.columns where data_type='jsonb' and table_schema='public' order by 1",
);
console.log("JSONB cols:", jb.rowCount);
jb.rows.forEach((r) => console.log(" ", r.table_name + "." + r.column_name));

const idx = await c.query(
  "select indexname from pg_indexes where schemaname='public' order by 1",
);
console.log("indexes(" + idx.rowCount + "):");
idx.rows.forEach((r) => console.log(" ", r.indexname));

try {
  const m = await c.query(
    "select id, hash, created_at from drizzle.__drizzle_migrations order by id",
  );
  console.log("migrations registered:", m.rowCount);
  m.rows.forEach((r) => console.log(" ", r.id, r.created_at));
} catch (e) {
  console.log("migrations table error:", (e as Error).message);
}

await c.end();
