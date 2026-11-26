/**
 * CEET Estoque de Enfermagem - Conexão PostgreSQL (Neon)
 * Etapa 1: Fundação PostgreSQL.
 *
 * - Usa DATABASE_URL (variável de ambiente - NUNCA commitar secrets).
 * - SSL habilitado por padrão (Neon exige TLS). Para Postgres local sem SSL,
 *   definir DATABASE_SSL=false.
 * - Pool com limites reduzidos para ambiente serverless/Vercel (Neon pooler).
 * - `db` é um Proxy lazy: só conecta no primeiro uso (mesmo padrão do SISPAT),
 *   evitando conexões em cold start desnecessárias.
 */

import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

export * as schema from "./schema";

const DEFAULT_MAX_CONNECTIONS = 10;
const IDLE_TIMEOUT_MS = 30_000;
const CONNECTION_TIMEOUT_MS = 10_000;

type CEETDatabase = NodePgDatabase<typeof schema>;

let pool: pg.Pool | null = null;
let dbInstance: CEETDatabase | null = null;

const TRANSIENT_PG_CODES = new Set([
  "08000",
  "08003",
  "08006",
  "08001",
  "08004",
  "57P01",
  "57P02",
  "57P03",
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ETIMEDOUT",
  "EHOSTUNREACH",
]);

// Erros de socket/negvigência do Postgres: a conexão do pool foi encerrada pelo
// servidor (o pooler do Neon recicla conexões ociosas). Não são falhas de lógica
// e valem uma nova tentativa.
const RETRYABLE_PG_MESSAGES = [
  "Connection terminated unexpectedly",
  "server closed the connection unexpectedly",
  "Connection ended",
  "terminating connection",
  "the database system is starting up",
  "Connection reset by peer",
];

function isTransientConnectionError(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  if (!e) return false;
  if (e.code && TRANSIENT_PG_CODES.has(e.code)) return true;
  const message = typeof e.message === "string" ? e.message : "";
  return RETRYABLE_PG_MESSAGES.some((m) => message.includes(m));
}

// INT8 (bigint) do PostgreSQL é lido por padrão como string. O contrato da API
// e o cache em memória do server.ts usam números (ids). Todos os ids do sistema
// são bigint de tamanho seguro (máx ~1.8e12), então convertemos para Number.
pg.types.setTypeParser(pg.types.builtins.INT8, (val) => Number(val));

export function getPool(): pg.Pool {
  if (pool) return pool;

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_URL não configurada. Defina a connection string do Neon no ambiente (Vercel) ou em um arquivo .env local.",
    );
  }

  pool = new pg.Pool({
    connectionString,
    // Neon recomenda um Pool pequeno para o modo serverless/pooled connection string.
    max: Number(process.env.DATABASE_POOL_MAX ?? DEFAULT_MAX_CONNECTIONS),
    idleTimeoutMillis: IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    ssl:
      process.env.DATABASE_SSL === "false"
        ? false
        : { rejectUnauthorized: false },
  });

  // Evitar crash do processo em erros de conexão ociosa (ex.: Neon pooler).
  pool.on("error", (err) => {
    console.error("[CEET-DB] Erro inesperado no pool PostgreSQL:", err);
  });

  return pool;
}

export function getDb(): CEETDatabase {
  if (!dbInstance) {
    dbInstance = drizzle(getPool(), { schema });
  }
  return dbInstance;
}

/**
 * Proxy lazy que expõe select/insert/update/delete/transaction,
 * inicializando o pool apenas no primeiro acesso.
 */
export const db = new Proxy(
  {},
  {
    get(_target, prop, receiver) {
      return Reflect.get(getDb(), prop, receiver);
    },
  },
) as CEETDatabase;

export async function closePool(): Promise<void> {
  if (!pool) return;
  await pool.end();
  pool = null;
  dbInstance = null;
}

const RETRY_DELAY_MS = 120;

/**
 * Uma única repetição quando a conexão do pool morre no meio da viagem.
 * Erros de sintaxe, constraint ou timeout de query não são repetidos.
 */
export async function queryWithRetry<R extends pg.QueryResult = pg.QueryResult>(
  text: string,
  values?: unknown[],
): Promise<R> {
  const active = getPool();
  try {
    return (await active.query<R>(text, values as unknown[])) as R;
  } catch (error) {
    if (!isTransientConnectionError(error)) throw error;
    console.warn("[CEET-DB] Conexão transitória perdida, repetindo a query...");
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    return (await getPool().query<R>(text, values as unknown[])) as R;
  }
}
