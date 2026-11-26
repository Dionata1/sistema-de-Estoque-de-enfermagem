/**
 * CEET Estoque de Enfermagem - Auditoria SOMENTE LEITURA de unicidade.
 *
 * Uso: npx tsx scripts/audit-uniqueness.mts
 *
 * Este script NUNCA escreve, NUNCA altera e NUNCA deleta. Ele apenas:
 *  1. lista todos os índices UNIQUE já existentes no banco;
 *  2. para cada tabela candidata, conta as linhas e agrupa as duplicatas reais
 *     pela MESMA chave de normalização que o índice UNIQUE usará;
 *  3. mostra as colunas que referenciam a tabela (para saber o custo de uma
 *     consolidação);
 *  4. aponta linhas em branco (valores que ficariam nulos).
 *
 * Serve de base para decidir, com evidência, o que pode receber índice UNIQUE
 * e o que precisa de tratamento manual antes.
 */

import 'dotenv/config';
import { getPool, closePool } from '../db/index';

interface Candidate {
  table: string;
  label: string;
  /** Expressão SQL do índice UNIQUE candidato. */
  keyExpr: string;
  /** SQL do GROUP BY equivalente (sem o SELECT). */
  groupBy: string;
}

const CANDIDATES: Candidate[] = [
  { table: 'users', label: 'Usuários (e-mail)', keyExpr: 'LOWER(BTRIM("email"))', groupBy: 'LOWER(BTRIM("email"))' },
  { table: 'categories', label: 'Categorias (nome)', keyExpr: 'LOWER(BTRIM("name"))', groupBy: 'LOWER(BTRIM("name"))' },
  { table: 'manufacturers', label: 'Fabricantes (nome)', keyExpr: 'LOWER(BTRIM("name"))', groupBy: 'LOWER(BTRIM("name"))' },
  { table: 'suppliers', label: 'Fornecedores (razão social)', keyExpr: 'LOWER(BTRIM("corporate_name"))', groupBy: 'LOWER(BTRIM("corporate_name"))' },
  { table: 'suppliers', label: 'Fornecedores (CNPJ)', keyExpr: "COALESCE(NULLIF(REGEXP_REPLACE(\"cnpj\", '[^0-9]', '', 'g'), ''), NULL)", groupBy: "COALESCE(NULLIF(REGEXP_REPLACE(\"cnpj\", '[^0-9]', '', 'g'), ''), NULL)" },
  { table: 'units', label: 'Unidades (nome)', keyExpr: 'LOWER(BTRIM("name"))', groupBy: 'LOWER(BTRIM("name"))' },
  { table: 'units', label: 'Unidades (abreviatura)', keyExpr: 'LOWER(BTRIM("abbreviation"))', groupBy: 'LOWER(BTRIM("abbreviation"))' },
  { table: 'products', label: 'Produtos (código)', keyExpr: 'LOWER(BTRIM("code"))', groupBy: 'LOWER(BTRIM("code"))' },
  { table: 'products', label: 'Produtos (código de barras)', keyExpr: "COALESCE(NULLIF(REGEXP_REPLACE(COALESCE(\"barcode\", ''), '[^0-9]', '', 'g'), ''), NULL)", groupBy: "COALESCE(NULLIF(REGEXP_REPLACE(COALESCE(\"barcode\", ''), '[^0-9]', '', 'g'), ''), NULL)" },
  { table: 'locations', label: 'Localizações (nome)', keyExpr: 'LOWER(BTRIM("name"))', groupBy: 'LOWER(BTRIM("name"))' },
  { table: 'students', label: 'Estudantes (matrícula)', keyExpr: 'LOWER(BTRIM("registration_number"))', groupBy: 'LOWER(BTRIM("registration_number"))' },
  { table: 'class_groups', label: 'Turmas (nome+ano+turno)', keyExpr: 'LOWER(BTRIM("name")) || \'|\' || "year" || \'|\' || "shift"', groupBy: 'LOWER(BTRIM("name")) || \'|\' || "year" || \'|\' || "shift"' },
  { table: 'batches', label: 'Lotes (produto+lote+local)', keyExpr: '"product_id" || \'|\' || LOWER(BTRIM("batch_number")) || \'|\' || COALESCE("location_id", 0)', groupBy: '"product_id" || \'|\' || LOWER(BTRIM("batch_number")) || \'|\' || COALESCE("location_id", 0)' },
  { table: 'patrimonies', label: 'Patrimônio (código)', keyExpr: 'LOWER(BTRIM("patrimony_code"))', groupBy: 'LOWER(BTRIM("patrimony_code"))' },
  { table: 'patrimonies', label: 'Patrimônio (nº de série)', keyExpr: "COALESCE(NULLIF(LOWER(BTRIM(COALESCE(\"serial_number\", ''))), ''), NULL)", groupBy: "COALESCE(NULLIF(LOWER(BTRIM(COALESCE(\"serial_number\", ''))), ''), NULL)" },
  { table: 'loans', label: 'Empréstimos (código)', keyExpr: 'LOWER(BTRIM("loan_code"))', groupBy: 'LOWER(BTRIM("loan_code"))' },
  { table: 'occurrences', label: 'Ocorrências (código)', keyExpr: 'LOWER(BTRIM("occurrence_code"))', groupBy: 'LOWER(BTRIM("occurrence_code"))' },
  { table: 'support_tickets', label: 'Chamados (número)', keyExpr: 'LOWER(BTRIM("ticket_number"))', groupBy: 'LOWER(BTRIM("ticket_number"))' },
  { table: 'lessons', label: 'Aulas (turma+título+data+hora)', keyExpr: '"class_id" || \'|\' || LOWER(BTRIM("title")) || \'|\' || "date" || \'|\' || "start_time"', groupBy: '"class_id" || \'|\' || LOWER(BTRIM("title")) || \'|\' || "date" || \'|\' || "start_time"' },
];

const pool = getPool();

async function listUniqueIndexes() {
  const r = await pool.query(`
    SELECT t.relname AS table_name, i.relname AS index_name, pg_get_indexdef(x.indexrelid) AS def
    FROM pg_index x
    JOIN pg_class i ON i.oid = x.indexrelid
    JOIN pg_class t ON t.oid = x.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public' AND x.indisunique
    ORDER BY t.relname, i.relname
  `);
  console.log('\n================ ÍNDICES UNIQUE JÁ EXISTENTES ================');
  if (r.rows.length === 0) {
    console.log('(nenhum)');
    return;
  }
  const byTable = new Map<string, string[]>();
  for (const row of r.rows) {
    const def: string = row.def;
    if (/ USING btree \(.*(pkey|_pk)/.test(def) || /"id"\)$/.test(def)) continue; // PK / PK composta
    const list = byTable.get(row.table_name) ?? [];
    list.push(`${row.index_name} :: ${def}`);
    byTable.set(row.table_name, list);
  }
  if (byTable.size === 0) {
    console.log('(somente chaves primárias)');
    return;
  }
  for (const [table, defs] of byTable) {
    console.log(`\n[${table}]`);
    defs.forEach((d) => console.log(`  - ${d}`));
  }
}

async function auditCandidate(c: Candidate) {
  const total = await pool.query(`SELECT COUNT(*)::int AS n FROM "${c.table}"`);
  const count = total.rows[0]?.n ?? 0;

  const dups = await pool.query(`
    SELECT ${c.groupBy} AS k, COUNT(*)::int AS n,
           ARRAY_AGG("id" ORDER BY "id") AS ids
    FROM "${c.table}"
    WHERE ${c.groupBy} IS NOT NULL
    GROUP BY ${c.groupBy}
    HAVING COUNT(*) > 1
    ORDER BY COUNT(*) DESC, k
    LIMIT 50
  `);

  const blanks = await pool.query(`
    SELECT COUNT(*)::int AS n FROM "${c.table}" WHERE ${c.groupBy} IS NULL
  `);
  const blankCount = blanks.rows[0]?.n ?? 0;

  const status = dups.rows.length === 0 ? 'OK' : 'DUPLICADAS';
  console.log(
    `\n[${status}] ${c.label}  (${c.table} :: ${c.keyExpr})`
  );
  console.log(`   linhas: ${count} | grupos duplicados: ${dups.rows.length} | linhas com chave nula/vazia: ${blankCount}`);
  for (const d of dups.rows) {
    console.log(`   x${d.n}  chave=${JSON.stringify(d.k)}  ids=${JSON.stringify(d.ids)}`);
  }
}

async function referencesFor(table: string) {
  const r = await pool.query(`
    SELECT
      child.relname  AS child_table,
      att.attname   AS child_column,
      con.conname   AS constraint_name
    FROM pg_constraint con
    JOIN pg_class child     ON child.oid = con.conrelid
    JOIN pg_class parent    ON parent.oid = con.confrelid
    JOIN pg_namespace ns    ON ns.oid = child.relnamespace
    JOIN unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
    JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum
    WHERE con.contype = 'f'
      AND parent.relname = $1
      AND ns.nspname = 'public'
    ORDER BY child.relname, att.attname
  `, [table]);
  if (r.rows.length === 0) {
    console.log(`  (nenhuma FK referencia ${table})`);
    return;
  }
  for (const row of r.rows) {
    console.log(`  ${table}.id <- ${row.child_table}.${row.child_column}  (${row.constraint_name})`);
  }
}

async function main() {
  await listUniqueIndexes();

  console.log('\n================ CANDIDATOS A CHAVE NATURAL ================');
  for (const c of CANDIDATES) {
    await auditCandidate(c);
  }

  console.log('\n================ REFERÊNCIAS (FK) POR TABELA ================');
  const tables = [...new Set(CANDIDATES.map((c) => c.table))];
  for (const t of tables) {
    console.log(`\n[${t}]`);
    await referencesFor(t);
  }

  console.log('\n================ CONTAGENS GERAIS ================');
  const all = await pool.query(`
    SELECT relname AS table_name, n_live_tup::bigint AS approx
    FROM pg_stat_user_tables ORDER BY relname
  `);
  for (const row of all.rows) {
    console.log(`  ${row.table_name.padEnd(24)} ~${row.approx}`);
  }
}

main()
  .then(async () => {
    await closePool();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error('Falha na auditoria:', err);
    await closePool();
    process.exit(1);
  });
