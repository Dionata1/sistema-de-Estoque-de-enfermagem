/**
 * CEET Estoque de Enfermagem - Helpers de acesso ao PostgreSQL (Drizzle)
 * Etapa 1: Fundação PostgreSQL.
 *
 * Esta camada NÃO está conectada às rotas /api/v1/* ainda.
 * Reúne helpers genéricos e organizados para a futura migração da persistência:
 *   - select
 *   - insert
 *   - update / upsert
 *   - delete
 *   - transações
 *   - audit logs
 *   - utilitários (next id, contagem, health check)
 *
 * Colunas = nomes do contrato da API (camelCase), então os mesmos objetos
 * usados hoje em `db.` (em memória) poderão ser usados como rows nas queries.
 */

import { eq, sql } from "drizzle-orm";
import { getTableName } from "drizzle-orm";
import type { AnyPgColumn, AnyPgTable } from "drizzle-orm/pg-core";
import { db } from "./index";
import * as schema from "./schema";
import type { AuditLog } from "../src/types";

export type Row = Record<string, unknown>;

function idColumn(table: AnyPgTable): AnyPgColumn {
  return (table as any).id as AnyPgColumn;
}

// ---------------------------------------------------------------------------
// HEALTH CHECK
// ---------------------------------------------------------------------------

export async function isDbAvailable(): Promise<boolean> {
  if (!process.env.DATABASE_URL) return false;
  try {
    await db.execute(sql`SELECT 1`);
    return true;
  } catch (err) {
    console.error(
      "[CEET-DB] Falha ao verificar disponibilidade do PostgreSQL:",
      err,
    );
    return false;
  }
}

// ---------------------------------------------------------------------------
// SELECT
// ---------------------------------------------------------------------------

export async function selectAll<T = Row>(table: AnyPgTable): Promise<T[]> {
  return (await db.select().from(table)) as T[];
}

export async function selectById<T = Row>(
  table: AnyPgTable,
  id: number | string,
): Promise<T | null> {
  const rows = await db
    .select()
    .from(table)
    .where(eq(idColumn(table), id));
  return (rows[0] as T) ?? null;
}

export async function countRows(table: AnyPgTable): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(table);
  return rows[0]?.count ?? 0;
}

/**
 * Próximo número da SEQUÊNCIA de uma tabela (criadas na migration 0004).
 *
 * A função existia para reproduzir o `max(id)+1` do servidor em memória. Esse
 * cálculo não é seguro: entre a consulta e o INSERT, outro computador pode
 * gravar, e os dois recebem o mesmo ID. Como a coluna `id` agora tem
 * `DEFAULT nextval(...)`, o número correto é simplesmente o próximo da sequência
 * — e, melhor ainda, quem o consome deveria usar `insertRow()` e deixar o banco
 * devolver o id em `RETURNING`.
 */
export async function getNextId(table: AnyPgTable): Promise<number> {
  const tableName = getTableName(table);
  const rows = await db.execute(
    sql`SELECT nextval(pg_get_serial_sequence(${tableName}, 'id'))::bigint AS next_id`,
  );
  return Number((rows as unknown as { next_id: number }[])[0]?.next_id ?? 0);
}

// ---------------------------------------------------------------------------
// INSERT
// ---------------------------------------------------------------------------

export async function insertRow<T = Row>(
  table: AnyPgTable,
  row: Row,
): Promise<T> {
  const rows = await db
    .insert(table)
    .values(row as any)
    .returning();
  return rows[0] as T;
}

export async function insertMany(
  table: AnyPgTable,
  rows: Row[],
): Promise<void> {
  await db.insert(table).values(rows as any);
}

// ---------------------------------------------------------------------------
// UPDATE / UPSERT
// ---------------------------------------------------------------------------

export async function updateRow(
  table: AnyPgTable,
  id: number | string,
  patch: Row,
): Promise<void> {
  await db
    .update(table)
    .set(patch as any)
    .where(eq(idColumn(table), id));
}

/**
 * INSERT ... ON CONFLICT (id) DO UPDATE SET ... (id preservado).
 * Mesma estratégia do SISPAT (onConflictDoUpdate) para sincronização idempotente.
 */
export async function upsertRow<T = Row>(
  table: AnyPgTable,
  row: Row,
): Promise<T> {
  const idCol = idColumn(table);
  const rows = await db
    .insert(table)
    .values(row as any)
    .onConflictDoUpdate({
      target: idCol,
      set: row as any,
    })
    .returning();
  return rows[0] as T;
}

// ---------------------------------------------------------------------------
// DELETE
// ---------------------------------------------------------------------------

export async function deleteRow(
  table: AnyPgTable,
  id: number | string,
): Promise<void> {
  await db.delete(table).where(eq(idColumn(table), id));
}

// ---------------------------------------------------------------------------
// TRANSAÇÕES
// ---------------------------------------------------------------------------

/**
 * Executa um callback dentro de uma transação PostgreSQL.
 * Uso previsto (Etapa 3): entrada/saída/inventário com saldo FIFO atômico.
 */
export async function withTransaction<T>(
  fn: (tx: any) => Promise<T>,
): Promise<T> {
  return db.transaction(fn);
}

// ---------------------------------------------------------------------------
// AUDIT LOGS
// ---------------------------------------------------------------------------

export async function insertAuditLog(log: AuditLog): Promise<void> {
  await db.insert(schema.auditLogs).values({
    id: log.id,
    user_id: log.user_id,
    user_name: log.user_name,
    user_role: log.user_role,
    ip: log.ip,
    action: log.action,
    entity: log.entity,
    entity_id:
      log.entity_id === undefined || log.entity_id === null
        ? null
        : String(log.entity_id),
    details: log.details,
    result: log.result,
    created_at: log.created_at,
  } as Row as any);
}

export async function selectAuditLogs<T = Row>(limit = 500): Promise<T[]> {
  return (await db.select().from(schema.auditLogs).limit(limit)) as T[];
}
