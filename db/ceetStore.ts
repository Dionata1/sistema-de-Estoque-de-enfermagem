/**
 * CEET Estoque de Enfermagem - Camada de persistência PostgreSQL (Neon)
 * Etapa 4/5/6.
 *
 * Responsável por manter o PostgreSQL como FONTE CENTRAL dos dados de negócio.
 * O server.ts mantém um cache em memória (db) para resposta rápida, mas toda
 * escrita relevante passa por aqui e toda leitura é refrescada a partir do
 * banco (refresh a cada request em /api/v1/*).
 *
 * Estratégias:
 * - UPSERT por PK (idempotente, preserva IDs).
 * - Transações com row lock (SELECT ... FOR UPDATE) para operações de estoque
 *   (entrada/saída/inventário/consumo de aula) impedindo perda de atualização
 *   quando múltiplos computadores operam simultaneamente.
 * - Alocação de IDs pelas SEQUÊNCIAS do PostgreSQL (coluna `id` com DEFAULT
 *   nextval, migration 0004): o banco entrega o próximo número dentro da própria
 *   transação, então nenhum cadastro se perde quando dois computadores gravam ao
 *   mesmo tempo. Não há mais max(id)+1 na aplicação.
 * - Unicidade das chaves naturais garantida pelo BANCO (índices UNIQUE em
 *   db/schema.ts, migration 0004): insertUniqueRow deixa o PostgreSQL decidir, de
 *   forma atômica, mesmo com requisições simultâneas.
 * - NUNCA regrava tabelas inteiras: salva apenas o que mudou.
 */

import pg from "pg";
import {
  allocateBatches,
  integerQuantity,
  normalizeBatch,
  domainError,
  businessDay,
  assertDate,
} from "../shared/stockRules";
import { getPool, queryWithRetry } from "./index";
import type {
  AuditLog,
  Settings,
  Product,
  Batch,
  StockMovement,
  StockEntry,
  StockOutput,
  Inventory,
} from "../src/types";

const pool = getPool();

// ---------------------------------------------------------------------------
// Helpers de serialização
// ---------------------------------------------------------------------------

/** Remove undefined e serializa objetos/arrays (JSONB) para strings JSON. */
function serializeRow(row: Record<string, unknown>): [string[], unknown[]] {
  const cols: string[] = [];
  const vals: unknown[] = [];
  for (const k of Object.keys(row)) {
    const v = row[k];
    if (v === undefined) continue; // usa default/null do banco
    if (v === null) {
      cols.push(k);
      vals.push(null);
      continue;
    }
    if (typeof v === "object" && !(v instanceof Date)) {
      cols.push(k);
      vals.push(JSON.stringify(v));
      continue;
    }
    cols.push(k);
    vals.push(v instanceof Date ? v.toISOString() : v);
  }
  return [cols, vals];
}

function qid(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}

// ---------------------------------------------------------------------------
// Upserts / deletes genéricos
// ---------------------------------------------------------------------------

export async function upsertRows(
  table: string,
  rows: object[],
  db: Queryable = pool,
): Promise<number> {
  if (!rows.length) return 0;
  let done = 0;
  for (const row of rows) {
    const [cols, vals] = serializeRow(row as Record<string, unknown>);
    if (!cols.length) continue;
    const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");
    const setClause = cols
      .map((c) => `${qid(c)} = EXCLUDED.${qid(c)}`)
      .join(", ");
    await db.query(
      `INSERT INTO ${qid(table)} (${cols.map(qid).join(", ")})
       VALUES (${placeholders})
       ON CONFLICT (id) DO UPDATE SET ${setClause}`,
      vals,
    );
    done++;
  }
  return done;
}

export async function deleteRows(
  table: string,
  ids: (number | string)[],
  db: Queryable = pool,
): Promise<void> {
  if (!ids.length) return;
  const chunk = 500;
  for (let i = 0; i < ids.length; i += chunk) {
    const part = ids.slice(i, i + chunk);
    const ph = part.map((_, j) => `$${j + 1}`).join(", ");
    await db.query(`DELETE FROM ${qid(table)} WHERE id IN (${ph})`, part);
  }
}

export async function deleteAllRows(table: string): Promise<void> {
  await pool.query(`DELETE FROM ${qid(table)}`);
}

/**
 * Insere uma linha NOVA deixando o ID ser atribuído pela SEQUÊNCIA do banco
 * (coluna `id` com DEFAULT nextval, criada na migration 0004).
 *
 * Não há mais `max(id)+1` na aplicação: a sequência entrega o próximo número
 * dentro da própria transação, então dois computadores criando linhas ao mesmo
 * tempo nunca recebem o mesmo ID (era a origem da perda de cadastro em modo
 * multi-computador). O `id` informado no `row` é de propósito DESCARTADO: sem
 * ele, quem importa um backup com IDs próprios deixaria a sequência atrás e a
 * aplicação passaria a reusar números já gravados.
 */
export async function insertNewRow(
  table: string,
  row: Record<string, unknown>,
  db: Queryable = pool,
): Promise<Record<string, unknown> | null> {
  const { id: _discardedId, ...rest } = row;
  const [cols, vals] = serializeRow(rest);
  if (!cols.length) return null;
  const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");
  const r = await db.query(
    `INSERT INTO ${qid(table)} (${cols.map(qid).join(", ")})
     VALUES (${placeholders})
     RETURNING *`,
    vals,
  );
  return (r.rows[0] as Record<string, unknown> | undefined) ?? null;
}

// ---------------------------------------------------------------------------
// Unicidade estrutural: o BANCO decide se a linha é duplicada
// ---------------------------------------------------------------------------

export type UniqueInsertResult =
  | { status: "inserted"; row: Record<string, unknown> }
  | { status: "duplicate"; existing: Record<string, unknown> | null }
  | { status: "error"; error: unknown };

/** Alias histórico: o resultado de um INSERT protegido por chave natural. */
export type InsertManufacturerResult = UniqueInsertResult;

/** Converte o erro do banco em status de duplicidade (SQLSTATE 23505). */
export function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string })?.code === "23505";
}

/**
 * Definição da chave natural de uma tabela, escrita com a MESMA expressão do
 * índice UNIQUE. É o que permite, depois de um `ON CONFLICT DO NOTHING`, dizer ao
 * chamador qual linha já ocupava aquela chave.
 */
export interface UniqueKey {
  /** Colunas e expressões do índice, na mesma ordem do `CREATE UNIQUE INDEX`. */
  columns: string;
  /** Fragmento SQL usando $1..$n, na mesma ordem de `columns`. */
  predicate: string;
  /** Valores da chave, na mesma ordem de `columns`. */
  values: unknown[];
}

/**
 * INSERT de uma linha protegida por índice UNIQUE, com ID gerado pela sequência.
 *
 * A decisão de duplicidade NÃO é tomada no TypeScript: quem decide é o
 * PostgreSQL. `ON CONFLICT DO NOTHING RETURNING *` devolve 0 linhas quando a chave
 * natural já existe — de forma atômica, algo que um `if (existing)` na aplicação
 * não consegue garantir (duplo clique, duas requisições simultâneas ou dois
 * computadores). Só depois de saber que houve conflito é feita a busca para
 * devolver ao chamador a linha existente, para ele exibir uma mensagem útil.
 */
export async function insertUniqueRow(
  table: string,
  row: Record<string, unknown>,
  key: UniqueKey,
): Promise<UniqueInsertResult> {
  const { id: _discardedId, ...rest } = row;
  const [cols, vals] = serializeRow(rest);
  if (!cols.length)
    return { status: "error", error: new Error("Linha sem colunas.") };
  const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");

  try {
    const r = await pool.query(
      `INSERT INTO ${qid(table)} (${cols.map(qid).join(", ")})
       VALUES (${placeholders})
       ON CONFLICT DO NOTHING
       RETURNING *`,
      vals,
    );
    if (r.rows[0])
      return { status: "inserted", row: r.rows[0] as Record<string, unknown> };
    return { status: "duplicate", existing: await findByUniqueKey(table, key) };
  } catch (error) {
    // 23505 só ocorreria se o índice UNIQUE ainda não existisse no banco
    // (migration não aplicada); a busca abaixo ainda evita a duplicata.
    if (isUniqueViolation(error)) {
      const existing = await findByUniqueKey(table, key);
      if (existing) return { status: "duplicate", existing };
    }
    return { status: "error", error };
  }
}

/** Localiza a linha que já ocupa uma chave natural (mesma expressão do índice). */
export async function findByUniqueKey(
  table: string,
  key: UniqueKey,
): Promise<Record<string, unknown> | null> {
  const r = await pool.query(
    `SELECT * FROM ${qid(table)} WHERE (${key.predicate}) ORDER BY "id" LIMIT 1`,
    key.values,
  );
  return (r.rows[0] as Record<string, unknown> | undefined) ?? null;
}

/**
 * UPDATE de uma linha já existente, protegido pelo mesmo índice UNIQUE do
 * INSERT. Editar o campo para o valor de OUTRA linha também é duplicata — e é a
 * garantia que fecha a porta quando o cadastro nasce certo mas o usuário renomeia
 * depois para algo já usado.
 *
 * Devolve 'duplicate' (com a linha que ocupa a chave) em vez de estourar 23505,
 * para que a API possa responder 409 com uma mensagem em português.
 *
 * `keys` aceita TODAS as chaves naturais da tabela, não apenas a principal.
 * Isso importa porque o índice UNIQUE é quem rejeita a escrita: se outra sessão
 * ocupar a chave secundária (ex.: o código de barras) entre a checagem e o
 * UPDATE, o erro 23505 não diz qual índice foi violado. Procurando a linha
 * existente em todas as chaves, a corrida ainda vira 409 em vez de 500.
 */
export async function updateUniqueRow(
  table: string,
  id: number,
  row: Record<string, unknown>,
  keys: UniqueKey | UniqueKey[] | null,
): Promise<UniqueInsertResult> {
  // O `id` é separado ANTES e reinserido por último, de propósito. Com
  // `{ ...row, id }` a chave `id` mantinha a posição que já tinha no objeto
  // recebido (as rotas montam a linha completa, `id` primeiro), e o
  // `WHERE "id" = $N` acabava apontando para o valor de OUTRA coluna —
  // o banco reclamava "could not determine data type of parameter $1" ou
  // "column active is of type boolean but expression is of type bigint",
  // e TODO PUT de entidade com chave natural respondia 500.
  const { id: _discardedId, ...rest } = row;
  const [dataCols, dataVals] = serializeRow(rest);
  if (!dataCols.length)
    return { status: "error", error: new Error("Linha sem colunas.") };

  // `id` é sempre o último parâmetro ($N), usado só no WHERE.
  const cols = [...dataCols, "id"];
  const vals = [...dataVals, id];
  const idParam = `$${cols.length}`;
  const setClause = dataCols.map((c, i) => `${qid(c)} = $${i + 1}`).join(", ");

  try {
    const r = await pool.query(
      `UPDATE ${qid(table)} SET ${setClause} WHERE "id" = ${idParam}
       RETURNING *`,
      vals,
    );
    if (r.rows[0])
      return { status: "inserted", row: r.rows[0] as Record<string, unknown> };
    return {
      status: "error",
      error: new Error(`Registro ${id} não encontrado em ${table}.`),
    };
  } catch (error) {
    if (isUniqueViolation(error)) {
      for (const key of toKeyList(keys)) {
        const existing = await findByUniqueKey(table, key);
        if (existing && Number(existing.id) !== Number(id)) {
          return { status: "duplicate", existing };
        }
      }
      // 23505 sem linha conflitante encontrada: o `id` nunca entra no SET (é
      // sempre o do caminho), então o índice violado só pode ser uma chave natural.
      return { status: "duplicate", existing: null };
    }
    return { status: "error", error };
  }
}

/** Normaliza o parâmetro de chaves (uma ou várias) em lista utilizável. */
function toKeyList(keys: UniqueKey | UniqueKey[] | null): UniqueKey[] {
  if (!keys) return [];
  return Array.isArray(keys) ? keys.filter(Boolean) : [keys];
}

// ---------------------------------------------------------------------------
// Normalizações de chave natural (espelham os índices UNIQUE do schema)
// ---------------------------------------------------------------------------

/** Nomes e códigos livres: ignoram maiúsculas/minúsculas e espaços nas pontas. */
export function normalizeTextKey(value: string): string {
  return String(value).trim().toLowerCase();
}

/**
 * CNPJ normalizado aos dígitos, exatamente como o índice
 * `suppliers_cnpj_digits_uidx` / `products_barcode_digits_uidx` fazem no banco.
 * Devolve string vazia quando não há nenhum dígito (ex.: "S/N") — nesse caso o
 * registro fica de fora do índice parcial e não bloqueia os demais.
 */
export function normalizeDigitsKey(value: string | null | undefined): string {
  return String(value ?? "").replace(/[^0-9]/g, "");
}

/**
 * Monta a chave de um campo textual normalizado (lower + btrim).
 *
 * O valor também é normalizado aqui. O predicado compara `lower(btrim(coluna))`
 * com `$1`, então `$1` precisa estar em minúsculas e sem espaços nas pontas: se
 * o valor chegasse cru, a comparação `lower(btrim(coluna)) = 'Baxter'` nunca
 * encontraria a linha cujo nome é 'Baxter' e a checagem de duplicidade passaria
 * batida silenciosamente — o registro só seria barrado depois, pelo índice, já
 * como erro interno em vez de mensagem amigável.
 */
export function textKey(
  column: string,
  value: string | null | undefined,
): UniqueKey {
  const q = qid(column);
  return {
    columns: `lower(btrim(${q}))`,
    predicate: `lower(btrim(${q})) = $1`,
    values: [normalizeTextKey(String(value ?? ""))],
  };
}

/** Monta a chave de um campo textual opcional normalizado, ignorando vazio. */
export function optionalTextKey(
  column: string,
  value: string | null | undefined,
): UniqueKey | null {
  const digits = normalizeDigitsKey(value);
  if (!digits) return null;
  const q = qid(column);
  const expr = `NULLIF(regexp_replace(${q}, '[^0-9]', '', 'g'), '')`;
  return { columns: expr, predicate: `${expr} = $1`, values: [digits] };
}

/**
 * Chave de um campo textual opcional: só é considerada quando o valor informado
 * tem conteúdo. Usada nos índices PARCIAIS (ex.: products.barcode), em que a
 * ausência do dado precisa deixar o registro de fora da restrição.
 */
export function partialTextKey(
  column: string,
  value: string | null | undefined,
): UniqueKey | null {
  const norm = normalizeTextKey(String(value ?? ""));
  if (!norm) return null;
  const q = qid(column);
  return {
    columns: `lower(btrim(${q}))`,
    predicate: `lower(btrim(${q})) = $1`,
    values: [norm],
  };
}

/**
 * Chave composta de uma linha, a partir das expressões que o índice UNIQUE
 * avalia. `expressions` e `values` devem ter o mesmo comprimento e a mesma
 * ordem das colunas do índice; os valores já vêm normalizados.
 */
export function compositeKey(
  expressions: string[],
  values: unknown[],
): UniqueKey {
  return {
    columns: expressions.join(", "),
    predicate: expressions.map((e, i) => `(${e}) = $${i + 1}`).join(" AND "),
    values,
  };
}

/** Predicados de `normText` (lower + btrim) para uso em chaves compostas. */
export const NORM_TEXT = (column: string) => `lower(btrim(${qid(column)}))`;

/** Predicados de `normOptional` (COALESCE + lower + btrim) para colunas opcionais. */
export const NORM_OPTIONAL = (column: string) =>
  `COALESCE(lower(btrim(${qid(column)})), '')`;

/** Predicado de um campo numérico, usado em chaves compostas. */
export const RAW = (column: string) => qid(column);

// ---------------------------------------------------------------------------
// Chaves naturais por entidade
// ---------------------------------------------------------------------------
// Cada item declara a chave natural que o índice UNIQUE do schema garante.
// Há uma correspondência de 1 para 1 entre estas chaves e os índices criados na
// migration 0004: se a expressão aqui divergir da do índice, a detecção de
// duplicata na API deixa de bater com o que o banco de fato recusa.

export type EntityKeyName =
  | "category"
  | "supplierCorporateName"
  | "supplierCnpj"
  | "unitName"
  | "unitAbbreviation"
  | "productCode"
  | "productBarcode"
  | "location"
  | "student"
  | "classGroup"
  | "batch"
  | "patrimonyCode"
  | "patrimonySerial"
  | "loanCode"
  | "occurrenceCode"
  | "ticketNumber"
  | "userEmail"
  | "manufacturerName";

/**
 * Monta a chave natural de uma entidade a partir dos dados do cadastro.
 *
 * Quando a chave é PARCIAL e o dado está ausente (ex.: produto sem código de
 * barras), devolve `null`: nesse caso não existe chave a comparar e o INSERT
 * segue normal — o índice parcial também não restringe esse registro.
 */
export function keyFor(
  name: EntityKeyName,
  data: Record<string, unknown>,
): UniqueKey | null {
  const str = (v: unknown) => String(v ?? "");

  switch (name) {
    case "category":
      return textKey("name", str(data.name));
    case "manufacturerName":
      return textKey("name", str(data.name));
    case "userEmail":
      return textKey("email", str(data.email));
    case "supplierCorporateName":
      return textKey("corporate_name", str(data.corporate_name));
    case "supplierCnpj":
      return optionalTextKey("cnpj", str(data.cnpj));
    case "unitName":
      return textKey("name", str(data.name));
    case "unitAbbreviation":
      return textKey("abbreviation", str(data.abbreviation));
    case "productCode":
      return textKey("code", str(data.code));
    case "productBarcode":
      return optionalTextKey("barcode", str(data.barcode));
    case "location":
      // COALESCE nas colunas opcionais: sem isso, duas "Sala 01" sem bloco e
      // sem sala não colidiriam (NULL é considerado distinto de NULL no Postgres).
      return compositeKey(
        [
          NORM_OPTIONAL("name"),
          NORM_OPTIONAL("building"),
          NORM_OPTIONAL("room"),
        ],
        [
          normalizeTextKey(str(data.name)),
          normalizeTextKey(str(data.building)),
          normalizeTextKey(str(data.room)),
        ],
      );
    case "student":
      return textKey("registration_number", str(data.registration_number));
    case "classGroup":
      return compositeKey(
        [NORM_TEXT("name"), RAW("year"), NORM_TEXT("shift")],
        [
          normalizeTextKey(str(data.name)),
          Number(data.year),
          normalizeTextKey(str(data.shift)),
        ],
      );
    case "batch":
      return compositeKey(
        [
          RAW("product_id"),
          NORM_TEXT("batch_number"),
          `COALESCE(${qid("location_id")}, 0)`,
        ],
        [
          Number(data.product_id),
          normalizeTextKey(str(data.batch_number)),
          Number(data.location_id) || 0,
        ],
      );
    case "patrimonyCode":
      return textKey("patrimony_code", str(data.patrimony_code));
    case "patrimonySerial":
      return partialTextKey("serial_number", str(data.serial_number));
    case "loanCode":
      return textKey("loan_code", str(data.loan_code));
    case "occurrenceCode":
      return textKey("occurrence_code", str(data.occurrence_code));
    case "ticketNumber":
      return textKey("ticket_number", str(data.ticket_number));
    default: {
      const exhaustive: never = name;
      throw new Error(`Chave natural desconhecida: ${String(exhaustive)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Números de documento (empréstimo, ocorrência, chamado)
// ---------------------------------------------------------------------------

/**
 * Reserva o próximo número de documento numa SEQUÊNCIA do PostgreSQL.
 *
 * Antes o número era inventado pela aplicação ('EMP-' + Date.now() no
 * navegador, 'SUP-' + ano + (linhas + 1) no servidor). Com a coluna agora
 * UNIQUE, uma colisão deixava de ser um bug silencioso e passava a RECUSAR um
 * cadastro legítimo com "já existe". A sequência entrega o próximo número sem
 * colisão, sem `max()+1` e sem depender do relógio do cliente.
 *
 * @param sequence nome da sequence criada na migration 0005
 * @param prefix   prefixo do documento ('EMP-', 'OCR-', 'SUP-')
 * @param width    dígitos zeros à esquerda
 * @param middle   texto fixo no meio do número (o ano, no caso do chamado)
 */
export async function nextDocumentNumber(
  sequence: string,
  prefix: string,
  width = 6,
  middle = "",
): Promise<string> {
  const r = await pool.query(`SELECT nextval($1) AS n`, [sequence]);
  const n = String(r.rows[0].n).padStart(width, "0");
  return middle ? `${prefix}${middle}-${n}` : `${prefix}${n}`;
}

// ---------------------------------------------------------------------------
// Fabricantes: unicidade do nome normalizado (garantia no BANCO)
// ---------------------------------------------------------------------------

/** Chave de comparação de nomes: ignora espaços nas pontas e maiúsculas/minúsculas. */
export function normalizeManufacturerName(name: string): string {
  return normalizeTextKey(name);
}

export interface ManufacturerInput {
  name: string;
  cnpj?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  country?: string | null;
  active?: boolean;
}

/** Localiza um fabricante pelo nome normalizado (mesma chave do índice UNIQUE). */
export async function findManufacturerByName(
  name: string,
): Promise<Record<string, unknown> | null> {
  return findByUniqueKey("manufacturers", textKey("name", name));
}

/**
 * INSERT de fabricante protegido pelo índice UNIQUE `manufacturers_name_lower_btrim_uidx`.
 *
 * A decisão de duplicidade é do PostgreSQL (ver `insertUniqueRow`); aqui só se
 * traduz o payload do formulário para as colunas da tabela.
 */
export async function insertManufacturerUnique(
  input: ManufacturerInput,
): Promise<InsertManufacturerResult> {
  return insertUniqueRow(
    "manufacturers",
    {
      name: String(input.name).trim(),
      cnpj: input.cnpj ?? null,
      phone: input.phone ?? null,
      email: input.email ?? null,
      address: input.address ?? null,
      country: input.country ?? "Brasil",
      active: input.active ?? true,
    },
    textKey("name", String(input.name)),
  );
}

// ---------------------------------------------------------------------------
// Load completo (cache + fonte no boot)
// ---------------------------------------------------------------------------
// Load completo (cache + fonte no boot)
// ---------------------------------------------------------------------------

export const LOAD_TABLES = [
  "users",
  "categories",
  "manufacturers",
  "suppliers",
  "units",
  "products",
  "batches",
  "movements",
  "audit_logs",
  "entries",
  "outputs",
  "inventories",
  "patrimonies",
  "maintenances",
  "locations",
  "students",
  "class_groups",
  "lessons",
  "loans",
  "occurrences",
  "support_tickets",
  "support_messages",
  "remote_access_requests",
] as const;

export interface LoadedDatabase {
  [k: string]: any;
}

export async function loadAll(): Promise<LoadedDatabase> {
  // As tabelas são lidas EM PARALELO, e não em sequência.
  //
  // O middleware de /api/v1 chama loadAll() antes de CADA requisição (o cache em
  // memória precisa refletir o Neon). Fazendo 25 idas e vindas uma atrás da outra,
  // cada endpoint levava ~4,5 s (25 × latência de ida ao Neon) e uma tela que
  // dispara 9 leituras em Promise.all passava de 12 s para aparecer. Em paralelo
  // o custo é o de UMA ida ao Neon, e o conteúdo do cache é idêntico.
  const [tables, settings] = await Promise.all([
    Promise.all(
      LOAD_TABLES.map(async (table) => {
        const r = await queryWithRetry(
          `SELECT * FROM ${qid(table)} ORDER BY id`,
        );
        return [table, r.rows] as const;
      }),
    ),
    queryWithRetry(`SELECT * FROM ${qid("settings")} WHERE id = 1`),
  ]);

  const out: LoadedDatabase = {};
  for (const [table, rows] of tables) out[table] = rows;
  out.settings = (settings.rows[0] as unknown as Settings) ?? null;
  return out;
}

// ---------------------------------------------------------------------------
// Audit logs (Etapa 5): INSERT direto, sem regravar tabelas
// ---------------------------------------------------------------------------

export async function insertAuditLogDirect(log: AuditLog): Promise<AuditLog> {
  const finalLog: AuditLog = {
    ...log,
    id: log.id ?? 0,
    created_at: log.created_at ?? new Date().toISOString(),
    entity_id:
      log.entity_id === undefined || log.entity_id === null
        ? undefined
        : String(log.entity_id),
  };
  // ID atribuído pela sequência do banco: nunca sobrescreve um log concorrente
  // (o ON CONFLICT DO NOTHING das demais gravações não se aplica a este INSERT).
  const inserted = await insertNewRow(
    "audit_logs",
    finalLog as unknown as Record<string, unknown>,
  );
  if (inserted) return inserted as unknown as AuditLog;
  throw new Error(
    "Não foi possível registrar o log de auditoria no PostgreSQL.",
  );
}

// ---------------------------------------------------------------------------
// Settings (Etapa 8)
// ---------------------------------------------------------------------------

export async function saveSettings(
  settings: Settings,
  db: Queryable = pool,
): Promise<void> {
  const row: Record<string, unknown> = { id: 1, ...(settings as any) };
  await upsertRows("settings", [row], db);
}

// ---------------------------------------------------------------------------
// Segurança de login — Fase 5 Grupo 1 (lockout)
// ---------------------------------------------------------------------------

/**
 * Incremento ATÔMICO do contador de falhas (UPDATE ... RETURNING).
 *
 * O caminho anterior (`user.failed_attempts++` no cache + saveDatabase) perdia
 * incrementos quando duas tentativas erravam ao mesmo tempo (leitura-modificação
 * -escrita concorrente), atrasando o bloqueio. Aqui o PostgreSQL decide.
 */
export async function registerFailedLoginAttempt(
  userId: number,
): Promise<number> {
  const r = await getPool().query(
    `UPDATE "users" SET failed_attempts = COALESCE(failed_attempts, 0) + 1 WHERE id = $1 RETURNING COALESCE(failed_attempts, 0) AS n`,
    [userId],
  );
  return Number(r.rows[0]?.n ?? 0);
}

// ---------------------------------------------------------------------------
// Revogação de JWT — Fase 5 Grupo 2 (logout real, multicomputador)
// ---------------------------------------------------------------------------

/**
 * Tokens revogados (logout). Tabela criada sob demanda (`IF NOT EXISTS`) para
 * não exigir migration manual: funciona no Neon, no banco de teste e em
 * ambientes novos sem passo extra de deploy. Linhas expiram em até 8h (TTL do
 * JWT) e são podadas a cada logout, então a tabela permanece minúscula.
 * Guarda-se apenas o SHA-256 do token, nunca o token (segredo bearer).
 */
let revokedTableEnsured = false;
let revokedTableMissing = false;
export async function ensureRevokedTokensTable(): Promise<boolean> {
  if (revokedTableEnsured) return true;
  if (revokedTableMissing) return false;
  try {
    await getPool().query(
      `CREATE TABLE IF NOT EXISTS "revoked_tokens" (
        "token_hash" text PRIMARY KEY,
        "user_id" bigint,
        "expires_at" text,
        "created_at" text NOT NULL
      )`,
    );
    await getPool().query(
      `CREATE INDEX IF NOT EXISTS "revoked_tokens_expires_idx" ON "revoked_tokens" ("expires_at")`,
    );
    revokedTableEnsured = true;
    return true;
  } catch (err) {
    revokedTableMissing = true;
    console.error(
      "[CEET-AUTH] Não foi possível preparar revoked_tokens; revogação indisponível:",
      err,
    );
    return false;
  }
}

export async function revokeToken(
  tokenHash: string,
  userId: number,
  expiresAtIso: string,
): Promise<void> {
  if (!(await ensureRevokedTokensTable())) return;
  await getPool().query(
    `INSERT INTO "revoked_tokens" ("token_hash", "user_id", "expires_at", "created_at")
     VALUES ($1, $2, $3, $4) ON CONFLICT ("token_hash") DO NOTHING`,
    [tokenHash, userId, expiresAtIso, new Date().toISOString()],
  );
  // Poda oportunista (sem cron): expirações passadas nunca mais serão consultadas.
  await getPool()
    .query(`DELETE FROM "revoked_tokens" WHERE "expires_at" < $1`, [
      new Date().toISOString(),
    ])
    .catch(() => undefined);
}

export async function isTokenRevoked(tokenHash: string): Promise<boolean> {
  if (!(await ensureRevokedTokensTable())) return false;
  const r = await getPool().query(
    `SELECT 1 FROM "revoked_tokens" WHERE "token_hash" = $1 LIMIT 1`,
    [tokenHash],
  );
  return (r.rows?.length ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Transações de estoque (Etapa 6)
// ---------------------------------------------------------------------------

type ClientLike = pg.PoolClient;

/** Executor de queries: pool (autocommit) ou cliente dentro de transação. */
export type Queryable = Pick<pg.Pool, "query">;

/**
 * Transação simples (BEGIN/COMMIT/ROLLBACK) sem advisory lock — Fase 5 Grupo 4.
 *
 * Diferente de `withTx` (que serializa escritores com lock global), aqui só há
 * atomicidade: escritas concorrentes em linhas distintas prosseguem em paralelo
 * e uma falha no meio desfaz tudo em vez de deixar o banco parcialmente gravado.
 */
export async function withTransaction<T>(
  fn: (db: Queryable) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function withTx<T>(fn: (client: ClientLike) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serializa alocação de IDs entre escritores concorrentes (max id + 1 seguro).
    await client.query("SELECT pg_advisory_xact_lock(742710)");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * INSERT dentro de uma transação, deixando a SEQUÊNCIA do banco atribuir o id
 * (sem max(id)+1) e devolvendo a linha completa já com o id definitivo.
 *
 * Com `update` = true e um `id` informado, faz UPDATE da linha existente em
 * vez de INSERT (usado para somar quantidade a um lote já cadastrado).
 */
async function txInsertReturning(
  client: ClientLike,
  table: string,
  row: Record<string, unknown>,
  update = false,
): Promise<Record<string, unknown>> {
  const { id: _discardedId, ...rest } = row;
  const [cols, vals] = serializeRow(rest);
  const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");

  if (update && _discardedId != null) {
    const setClause = cols.map((c, i) => `${qid(c)} = $${i + 1}`).join(", ");
    const r = await client.query(
      `UPDATE ${qid(table)} SET ${setClause} WHERE id = $${cols.length + 1} RETURNING *`,
      [...vals, _discardedId],
    );
    return r.rows[0] as Record<string, unknown>;
  }

  const r = await client.query(
    `INSERT INTO ${qid(table)} (${cols.map(qid).join(", ")})
     VALUES (${placeholders})
     RETURNING *`,
    vals,
  );
  return r.rows[0] as Record<string, unknown>;
}

/**
 * Número de lote automático para uma entrada de estoque.
 *
 * O antigo `L${Date.now()}` repetia quando dois lotes do MESMO produto entravam
 * no mesmo milissegundo — o que, com o índice UNIQUE (produto, lote), derrubaria
 * a transação e perderia a entrada. Aqui o carimbo de tempo vem do relógio do
 * banco e recebe um sufixo aleatório curto: cada entrada é um lote novo, como
 * deve ser quando o lote não foi informado.
 */
async function nextBatchNumber(client: ClientLike): Promise<string> {
  const r = await client.query(
    `SELECT to_char(now(), 'YYYYMMDDHH24MISSMS') AS stamp,
            lpad((floor(random() * 1679616))::int::text, 4, '0') AS suffix`,
  );
  return `L${r.rows[0].stamp}-${r.rows[0].suffix}`;
}

async function txUpsert(
  client: ClientLike,
  table: string,
  row: object,
): Promise<void> {
  const [cols, vals] = serializeRow(row as Record<string, unknown>);
  if (!cols.length) return;
  const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");
  const setClause = cols
    .map((c) => `${qid(c)} = EXCLUDED.${qid(c)}`)
    .join(", ");
  await client.query(
    `INSERT INTO ${qid(table)} (${cols.map(qid).join(", ")})
     VALUES (${placeholders})
     ON CONFLICT (id) DO UPDATE SET ${setClause}`,
    vals,
  );
}

export interface StockItemInput {
  product_id: number;
  quantity: number;
  batch_number?: string;
  manufacturing_date?: string;
  expiration_date?: string;
  location_id?: number | null;
  source_location_id?: number;
  unit_price?: number;
}
export interface EntryTxResult {
  entry: StockEntry;
  movements: StockMovement[];
  batches: Batch[];
  products: Product[];
}
export interface OutputTxResult {
  output: StockOutput;
  movements: StockMovement[];
  batches: Batch[];
  products: Product[];
}
export interface InventoryTxResult {
  inventory: Inventory;
  movements: StockMovement[];
  products: Product[];
  batches: Batch[];
}

async function productForUpdate(client: ClientLike, id: number) {
  const r = await client.query(
    "SELECT * FROM products WHERE id=$1 FOR UPDATE",
    [id],
  );
  if (!r.rows[0]) domainError("Produto não encontrado.", "PRODUCT_NOT_FOUND");
  return r.rows[0];
}

export async function registerEntryTx(
  input: {
    supplier_id: number;
    supplier_name?: string;
    invoice_number: string;
    observations?: string;
    user: { id: number; name: string };
    items: StockItemInput[];
  },
  transaction?: ClientLike,
): Promise<EntryTxResult> {
  const run = async (client: ClientLike) => {
    if (!input.items?.length) domainError("Adicione pelo menos um item.");
    const supplier = (
      await client.query(
        "SELECT * FROM suppliers WHERE id=$1 AND active=true",
        [input.supplier_id],
      )
    ).rows[0];
    if (!supplier)
      domainError(
        "Fornecedor não encontrado ou inativo.",
        "SUPPLIER_NOT_FOUND",
      );

    const now = new Date().toISOString();
    // Cria o documento primeiro para que cada movimentação fique vinculada a
    // uma entrada específica, mesmo quando duas notas têm o mesmo número.
    const entry = (await txInsertReturning(client, "entries", {
      supplier_id: input.supplier_id,
      supplier_name: supplier.trade_name || supplier.corporate_name,
      invoice_number: input.invoice_number || "S/N",
      user_id: input.user.id,
      user_name: input.user.name,
      received_at: now,
      observations: input.observations || "",
      items: [],
    })) as unknown as StockEntry;

    const movements: StockMovement[] = [];
    const batches: Batch[] = [];
    const products: Product[] = [];
    const savedItems: any[] = [];
    for (const item of [...input.items].sort(
      (a, b) => a.product_id - b.product_id,
    )) {
      const qty = integerQuantity(item.quantity);
      const prod = await productForUpdate(client, Number(item.product_id));
      if (!prod.active) domainError("Produto inativo.");
      const expiration = item.expiration_date
        ? assertDate(item.expiration_date, "Validade")
        : "";
      const manufacturing = item.manufacturing_date
        ? assertDate(item.manufacturing_date, "Fabricação")
        : "";
      if (expiration && manufacturing && expiration < manufacturing)
        domainError("A validade não pode ser anterior à fabricação.");
      if (expiration && expiration < businessDay() && !prod.simulation_only)
        domainError(
          "Entrada de lote vencido permitida apenas em material identificado para simulação.",
        );
      const locationId = item.location_id
        ? Number(item.location_id)
        : prod.location_id || null;
      if (
        locationId &&
        !(await client.query(
          "SELECT id FROM locations WHERE id=$1 AND active=true",
          [locationId],
        )).rows.length
      )
        domainError("Local de armazenamento inválido.");
      const price = item.unit_price == null ? null : Number(item.unit_price);
      if (price != null && (!Number.isFinite(price) || price < 0))
        domainError("Custo unitário inválido.");
      const batchNumber =
        normalizeBatch(item.batch_number) || (await nextBatchNumber(client));
      const found = (
        await client.query(
          "SELECT * FROM batches WHERE product_id=$1 AND lower(btrim(batch_number))=lower(btrim($2)) AND COALESCE(location_id,0)=COALESCE($3,0) FOR UPDATE",
          [prod.id, batchNumber, locationId],
        )
      ).rows[0];
      if (found && (found.expiration_date || "") !== expiration)
        domainError("O lote já existe com outra validade. Confira os dados.");
      const total = Number(found?.quantity || 0) + qty;
      const unitCost =
        price == null
          ? Number(found?.unit_cost || 0)
          : (Number(found?.quantity || 0) * Number(found?.unit_cost || 0) +
              qty * price) /
            total;
      const batch = (await txInsertReturning(
        client,
        "batches",
        {
          ...(found ? { id: found.id } : {}),
          product_id: prod.id,
          batch_number: batchNumber,
          quantity: total,
          manufacturing_date: found?.manufacturing_date || manufacturing,
          expiration_date: expiration,
          location_id: locationId,
          unit_cost: unitCost,
          created_at: found?.created_at || now,
        },
        !!found,
      )) as unknown as Batch;
      const after = Number(prod.current_stock) + qty;
      await client.query(
        "UPDATE products SET current_stock=$1,updated_at=$2 WHERE id=$3",
        [after, now, prod.id],
      );
      movements.push(
        (await txInsertReturning(client, "movements", {
          movement_type: "ENTRADA",
          product_id: prod.id,
          product_name: prod.name,
          product_code: prod.code,
          quantity: qty,
          balance_before: Number(prod.current_stock),
          balance_after: after,
          user_id: input.user.id,
          user_name: input.user.name,
          reason: `Entrada NF ${input.invoice_number || "S/N"}; local ${locationId || "não definido"}; custo unitário R$ ${unitCost.toFixed(4)}`,
          batch_number: batch.batch_number,
          batch_id: batch.id,
          source_entry_id: entry.id,
          created_at: now,
        })) as unknown as StockMovement,
      );
      batches.push(batch);
      products.push({ ...prod, current_stock: after, updated_at: now });
      savedItems.push({
        ...item,
        product_name: prod.name,
        product_code: prod.code,
        batch_number: batch.batch_number,
        batch_id: batch.id,
        manufacturing_date: batch.manufacturing_date || manufacturing,
        expiration_date: batch.expiration_date || expiration,
        location_id: locationId,
        unit_price: price,
        unit_cost: unitCost,
        quantity: qty,
      });
    }
    const updatedEntry = (
      await client.query("UPDATE entries SET items=$1 WHERE id=$2 RETURNING *", [
        JSON.stringify(savedItems),
        entry.id,
      ])
    ).rows[0] as StockEntry;
    return { entry: updatedEntry, movements, batches, products };
  };
  return transaction ? run(transaction) : withTx(run);
}

export interface UpdateEntryTxResult extends EntryTxResult {
  previousEntry: StockEntry;
}

/**
 * Corrige uma entrada sem apagar o histórico: mantém as movimentações originais
 * e registra AJUSTES vinculados ao documento. Reduções são limitadas ao saldo
 * ainda disponível no lote; troca de lote/produto é bloqueada quando há consumo
 * ou movimentação posterior, evitando reescrever rastreabilidade já utilizada.
 */
export async function updateEntryTx(
  id: number,
  input: {
    supplier_id: number;
    invoice_number: string;
    observations?: string;
    user: { id: number; name: string; role?: string; ip?: string };
    items: StockItemInput[];
  },
): Promise<UpdateEntryTxResult> {
  return withTx(async (client) => {
    if (!input.items?.length) domainError("Adicione pelo menos um item.");
    const entry = (
      await client.query("SELECT * FROM entries WHERE id=$1 FOR UPDATE", [id])
    ).rows[0] as StockEntry | undefined;
    if (!entry) domainError("Entrada não encontrada.", "NOT_FOUND", 404);
    const supplier = (
      await client.query(
        "SELECT * FROM suppliers WHERE id=$1 AND active=true",
        [input.supplier_id],
      )
    ).rows[0];
    if (!supplier)
      domainError("Fornecedor não encontrado ou inativo.", "SUPPLIER_NOT_FOUND");

    let oldMovements = (
      await client.query(
        "SELECT * FROM movements WHERE source_entry_id=$1 AND movement_type='ENTRADA' ORDER BY id FOR UPDATE",
        [id],
      )
    ).rows as any[];
    if (!oldMovements.length)
      domainError(
        "Esta entrada antiga não possui vínculo de rastreabilidade suficiente para edição segura. Consulte o histórico antes de corrigir manualmente.",
        "ENTRY_TRACE_MISSING",
        409,
      );
    if (oldMovements.some((m) => !m.batch_id))
      domainError(
        "Um ou mais lotes desta entrada não puderam ser identificados com segurança. A edição foi bloqueada para proteger o estoque.",
        "ENTRY_BATCH_TRACE_MISSING",
        409,
      );

    const normalized = input.items.map((item) => ({
      ...item,
      product_id: Number(item.product_id),
      quantity: integerQuantity(item.quantity),
      batch_number: normalizeBatch(item.batch_number),
      location_id: item.location_id ? Number(item.location_id) : null,
    }));
    const savedCurrentItems = Array.isArray(entry.items) ? entry.items : [];
    const productIds = [...new Set([
      ...oldMovements.map((m) => Number(m.product_id)),
      ...savedCurrentItems.map((item: any) => Number(item.product_id)),
      ...normalized.map((i) => i.product_id),
    ])].sort((a, b) => a - b);
    const productRows = new Map<number, any>();
    for (const productId of productIds)
      productRows.set(productId, await productForUpdate(client, productId));

    const oldByBatch = new Map<number, { quantity: number; product_id: number; batch_number: string }>();
    if (savedCurrentItems.length && savedCurrentItems.every((item: any) => Number(item.batch_id) > 0)) {
      for (const item of savedCurrentItems as any[]) {
        const key = Number(item.batch_id);
        const current = oldByBatch.get(key) || {
          quantity: 0,
          product_id: Number(item.product_id),
          batch_number: String(item.batch_number || ""),
        };
        current.quantity += Number(item.quantity);
        oldByBatch.set(key, current);
      }
    } else {
      // Entradas anteriores à coluna de rastreio são reconstruídas a partir
      // dos movimentos originais vinculados pela migração 0011.
      for (const movement of oldMovements) {
        const key = Number(movement.batch_id);
        const current = oldByBatch.get(key) || {
          quantity: 0,
          product_id: Number(movement.product_id),
          batch_number: String(movement.batch_number || ""),
        };
        current.quantity += Number(movement.quantity);
        oldByBatch.set(key, current);
      }
    }

    const newByKey = new Map<string, any>();
    for (const item of normalized) {
      const prod = productRows.get(item.product_id);
      if (!prod?.active) domainError("Produto não encontrado ou inativo.");
      const expiration = item.expiration_date
        ? assertDate(item.expiration_date, "Validade")
        : "";
      const manufacturing = item.manufacturing_date
        ? assertDate(item.manufacturing_date, "Fabricação")
        : "";
      if (expiration && manufacturing && expiration < manufacturing)
        domainError("A validade não pode ser anterior à fabricação.");
      if (expiration && expiration < businessDay() && !prod.simulation_only)
        domainError("Lote vencido não permitido para este material.");
      const locationId = item.location_id || prod.location_id || null;
      if (locationId && !(await client.query(
        "SELECT id FROM locations WHERE id=$1 AND active=true", [locationId],
      )).rows.length) domainError("Local de armazenamento inválido.");
      const price = item.unit_price == null ? null : Number(item.unit_price);
      if (price != null && (!Number.isFinite(price) || price < 0))
        domainError("Custo unitário inválido.");
      const batchNumber = item.batch_number || (await nextBatchNumber(client));
      const key = `${item.product_id}|${batchNumber.toLowerCase()}|${locationId || 0}`;
      const prior = newByKey.get(key);
      if (prior) {
        if (prior.expiration_date !== expiration || prior.manufacturing_date !== manufacturing)
          domainError("O mesmo lote foi informado com datas diferentes.");
        prior.quantity += item.quantity;
        if (price != null) prior.unit_price = price;
      } else {
        newByKey.set(key, {
          ...item,
          batch_number: batchNumber,
          manufacturing_date: manufacturing,
          expiration_date: expiration,
          location_id: locationId,
          unit_price: price,
          quantity: item.quantity,
        });
      }
    }

    const oldBatchIds = [...oldByBatch.keys()].sort((a, b) => a - b);
    const oldBatches = new Map<number, any>();
    for (const batchId of oldBatchIds) {
      const row = (await client.query(
        "SELECT * FROM batches WHERE id=$1 FOR UPDATE", [batchId],
      )).rows[0];
      if (!row) domainError("Lote vinculado à entrada não foi encontrado.");
      oldBatches.set(batchId, row);
    }

    const batchDeltas = new Map<number, number>();
    const touchedBatchIds = new Set<number>();
    const savedItems: any[] = [];
    const now = new Date().toISOString();
    for (const [key, next] of newByKey) {
      const [productText, batchText, locationText] = key.split("|");
      const productId = Number(productText);
      const locationId = Number(locationText) || null;
      const oldMatch = [...oldBatches.entries()].find(([, b]) =>
        Number(b.product_id) === productId &&
        String(b.batch_number).toLowerCase() === batchText &&
        Number(b.location_id || 0) === Number(locationId || 0),
      );
      let batch: any;
      if (oldMatch) {
        const [batchId, oldBatch] = oldMatch;
        const oldQty = oldByBatch.get(batchId)!.quantity;
        const delta = Number(next.quantity) - oldQty;
        if (delta < 0 && Number(oldBatch.quantity) < -delta)
          domainError(
            `Não é possível reduzir o lote ${oldBatch.batch_number}: o saldo disponível é ${oldBatch.quantity}, menor que a correção de ${-delta}.`,
            "ENTRY_STOCK_ALREADY_USED",
            409,
          );
        const otherReceipts = Number((await client.query(
          "SELECT COUNT(*)::int AS count FROM movements WHERE batch_id=$1 AND movement_type='ENTRADA' AND source_entry_id IS DISTINCT FROM $2",
          [batchId, id],
        )).rows[0]?.count || 0);
        if (
          (String(oldBatch.expiration_date || "") !== next.expiration_date ||
            String(oldBatch.manufacturing_date || "") !== next.manufacturing_date) &&
          (otherReceipts > 0 || Number(oldBatch.quantity) !== oldQty)
        )
          domainError(
            `As datas do lote ${oldBatch.batch_number} não podem ser alteradas porque ele também pertence a outras movimentações.`,
            "BATCH_SHARED",
            409,
          );
        const newQty = Number(oldBatch.quantity) + delta;
        batch = (await client.query(
          "UPDATE batches SET quantity=$1, manufacturing_date=$2, expiration_date=$3, unit_cost=$4 WHERE id=$5 RETURNING *",
          [newQty, next.manufacturing_date, next.expiration_date,
            next.unit_price == null ? Number(oldBatch.unit_cost || 0) : next.unit_price, batchId],
        )).rows[0];
        batchDeltas.set(batchId, delta);
        touchedBatchIds.add(batchId);
      } else {
        // Se o lote antigo foi substituído, só é seguro removê-lo quando não
        // há saídas/inventários posteriores e o saldo ainda cobre a entrada.
        const candidates = (await client.query(
          "SELECT * FROM batches WHERE product_id=$1 AND lower(btrim(batch_number))=lower(btrim($2)) AND COALESCE(location_id,0)=COALESCE($3,0) FOR UPDATE",
          [productId, next.batch_number, locationId],
        )).rows;
        const existing = candidates[0];
        const qty = Number(existing?.quantity || 0) + Number(next.quantity);
        if (existing && String(existing.expiration_date || "") !== next.expiration_date)
          domainError("O lote já existe com outra validade. Confira os dados.");
        const unitCost = next.unit_price == null
          ? Number(existing?.unit_cost || 0)
          : existing
            ? (Number(existing.quantity) * Number(existing.unit_cost) + Number(next.quantity) * next.unit_price) / qty
            : next.unit_price;
        batch = await txInsertReturning(client, "batches", {
          ...(existing ? { id: existing.id } : {}),
          product_id: productId,
          batch_number: next.batch_number,
          quantity: qty,
          manufacturing_date: existing?.manufacturing_date || next.manufacturing_date,
          expiration_date: next.expiration_date,
          location_id: locationId,
          unit_cost: unitCost,
          created_at: existing?.created_at || now,
        }, !!existing);
        batchDeltas.set(Number(batch.id), Number(next.quantity));
        touchedBatchIds.add(Number(batch.id));
      }
      savedItems.push({
        ...next,
        batch_id: Number(batch.id),
        batch_number: batch.batch_number,
        unit_cost: Number(batch.unit_cost || 0),
        product_name: productRows.get(productId).name,
        product_code: productRows.get(productId).code,
      });
    }

    // Itens removidos ou transferidos para outro lote precisam ser revertidos.
    for (const [batchId, old] of oldByBatch) {
      if (touchedBatchIds.has(batchId)) continue;
      const batch = oldBatches.get(batchId);
      const downstream = Number((await client.query(
        "SELECT COUNT(*)::int AS count FROM movements WHERE product_id=$1 AND movement_type<>'ENTRADA' AND created_at >= $2 AND (batch_id=$3 OR batch_id IS NULL) AND source_entry_id IS DISTINCT FROM $4",
        [old.product_id, entry.received_at, batchId, id],
      )).rows[0]?.count || 0);
      if (downstream > 0 || Number(batch.quantity) < old.quantity)
        domainError(
          `O lote ${batch.batch_number} já possui consumo ou ajuste posterior. Não é seguro remover/trocar este item da entrada.`,
          "ENTRY_BATCH_ALREADY_USED",
          409,
        );
      await client.query("UPDATE batches SET quantity=quantity-$1 WHERE id=$2", [old.quantity, batchId]);
      batchDeltas.set(batchId, -old.quantity);
    }

    // O delta agregado de cada produto atualiza o saldo uma única vez e gera
    // uma movimentação de ajuste por lote, sem apagar os movimentos originais.
    const productDeltas = new Map<number, number>();
    for (const [batchId, delta] of batchDeltas) {
      const batch = oldBatches.get(batchId) || (await client.query("SELECT * FROM batches WHERE id=$1", [batchId])).rows[0];
      const productId = Number(batch.product_id);
      productDeltas.set(productId, (productDeltas.get(productId) || 0) + delta);
    }
    const adjustmentMovements: StockMovement[] = [];
    for (const productId of productIds) {
      const delta = productDeltas.get(productId) || 0;
      if (!delta) continue;
      const product = productRows.get(productId);
      const before = Number(product.current_stock);
      const after = before + delta;
      if (after < 0) domainError("A correção deixaria o estoque negativo.", "NEGATIVE_STOCK", 409);
      await client.query("UPDATE products SET current_stock=$1,updated_at=$2 WHERE id=$3", [after, now, productId]);
      let running = before;
      for (const [batchId, batchDelta] of batchDeltas) {
        const batch = oldBatches.get(batchId) || (await client.query("SELECT * FROM batches WHERE id=$1", [batchId])).rows[0];
        if (Number(batch.product_id) !== productId || !batchDelta) continue;
        const nextBalance = running + batchDelta;
        adjustmentMovements.push((await txInsertReturning(client, "movements", {
          movement_type: "AJUSTE",
          product_id: productId,
          product_name: product.name,
          product_code: product.code,
          quantity: Math.abs(batchDelta),
          balance_before: running,
          balance_after: nextBalance,
          user_id: input.user.id,
          user_name: input.user.name,
          reason: `Correção da entrada #${id} (NF ${input.invoice_number || entry.invoice_number})`,
          batch_number: batch.batch_number,
          batch_id: batchId,
          source_entry_id: id,
          created_at: now,
        })) as unknown as StockMovement);
        running = nextBalance;
      }
    }

    const updated = (await client.query(
      "UPDATE entries SET supplier_id=$1,supplier_name=$2,invoice_number=$3,observations=$4,items=$5 WHERE id=$6 RETURNING *",
      [input.supplier_id, supplier.trade_name || supplier.corporate_name,
        input.invoice_number || "S/N", input.observations || "",
        JSON.stringify(savedItems), id],
    )).rows[0] as StockEntry;
    await insertNewRow("audit_logs", {
      user_id: input.user.id,
      user_name: input.user.name,
      user_role: input.user.role || "ESTOQUE",
      ip: input.user.ip || "",
      action: "EDITAR_ENTRADA",
      entity: "Estoque",
      entity_id: String(id),
      details: `Entrada #${id}: NF ${entry.invoice_number} → ${updated.invoice_number}; fornecedor ${entry.supplier_name || entry.supplier_id} → ${updated.supplier_name || updated.supplier_id}; itens ${savedCurrentItems.length} → ${savedItems.length}. Ajustes de saldo registrados sem apagar o histórico.`,
      result: "SUCESSO",
      created_at: now,
    }, client);

    const batches = [] as Batch[];
    for (const batchId of touchedBatchIds) {
      const row = (await client.query("SELECT * FROM batches WHERE id=$1", [batchId])).rows[0];
      if (row) batches.push(row as Batch);
    }
    for (const batchId of oldByBatch.keys()) {
      if (touchedBatchIds.has(batchId)) continue;
      const row = (await client.query("SELECT * FROM batches WHERE id=$1", [batchId])).rows[0];
      if (row) batches.push(row as Batch);
    }
    const products = productIds.map((productId) => ({
      ...productRows.get(productId),
      current_stock: Number(productRows.get(productId).current_stock) + (productDeltas.get(productId) || 0),
      updated_at: now,
    })) as Product[];
    return {
      entry: updated,
      previousEntry: entry,
      movements: adjustmentMovements,
      batches,
      products,
    };
  });
}

export async function debitProductLots(
  client: ClientLike,
  input: {
    product_id: number;
    quantity: number;
    batch_number?: string;
    source_location_id?: number;
    fifo?: boolean;
    user: { id: number; name: string };
    reason: string;
  },
) {
  const quantity = integerQuantity(input.quantity);
  const prod = await productForUpdate(client, input.product_id);
  if (!prod.active) domainError("Material inativo.");
  const rows = (
    await client.query(
      "SELECT * FROM batches WHERE product_id=$1 ORDER BY id FOR UPDATE",
      [prod.id],
    )
  ).rows;
  const sum = rows.reduce((n, b) => n + Number(b.quantity), 0);
  if (sum !== Number(prod.current_stock))
    domainError(
      "Saldo total e lotes estão diferentes. Faça a conferência por lote no inventário antes de retirar.",
      "STOCK_MISMATCH",
      422,
    );
  const plan = allocateBatches(rows, quantity, {
    batchNumber: input.batch_number,
    locationId: input.source_location_id,
    fifo: input.fifo,
    allowExpired: !!prod.simulation_only,
  });
  let balance = Number(prod.current_stock);
  const movements: StockMovement[] = [],
    batches: Batch[] = [];
  for (const part of plan) {
    const after = balance - part.quantity;
    await client.query("UPDATE batches SET quantity=quantity-$1 WHERE id=$2", [
      part.quantity,
      part.batch.id,
    ]);
    movements.push(
      (await txInsertReturning(client, "movements", {
        movement_type: "SAIDA",
        product_id: prod.id,
        product_name: prod.name,
        product_code: prod.code,
        quantity: part.quantity,
        balance_before: balance,
        balance_after: after,
        user_id: input.user.id,
        user_name: input.user.name,
        reason: `${input.reason}; custo total R$ ${(part.quantity * Number(part.batch.unit_cost || 0)).toFixed(4)}`,
        batch_number: part.batch.batch_number,
        batch_id: part.batch.id,
        created_at: new Date().toISOString(),
      })) as unknown as StockMovement,
    );
    batches.push({
      ...part.batch,
      quantity: Number(part.batch.quantity) - part.quantity,
    } as Batch);
    balance = after;
  }
  await client.query(
    "UPDATE products SET current_stock=$1,updated_at=$2 WHERE id=$3",
    [balance, new Date().toISOString(), prod.id],
  );
  return {
    product: { ...prod, current_stock: balance },
    movements,
    batches,
    allocations: plan.map((x) => ({
      batch_id: x.batch.id,
      batch_number: x.batch.batch_number,
      quantity: x.quantity,
      location_id: x.batch.location_id,
      unit_cost: x.batch.unit_cost || 0,
    })),
  };
}

export async function registerOutputTx(input: {
  destination_sector: string;
  reason: string;
  user: { id: number; name: string };
  items: StockItemInput[];
  fifo_mode: boolean;
}): Promise<OutputTxResult> {
  return withTx(async (client) => {
    if (!input.items?.length) domainError("Adicione itens para a saída.");
    const movements: StockMovement[] = [],
      batches: Batch[] = [],
      products: Product[] = [],
      items: any[] = [];
    for (const item of [...input.items].sort(
      (a, b) => a.product_id - b.product_id,
    )) {
      const r = await debitProductLots(client, {
        ...item,
        fifo: input.fifo_mode,
        user: input.user,
        reason: `Saída para ${input.destination_sector}: ${input.reason}`,
      });
      movements.push(...r.movements);
      batches.push(...r.batches);
      products.push(r.product);
      items.push({
        ...item,
        batch_number: normalizeBatch(item.batch_number),
        batch_allocations: r.allocations,
      });
    }
    const output = (await txInsertReturning(client, "outputs", {
      destination_sector: input.destination_sector,
      reason: input.reason,
      user_id: input.user.id,
      user_name: input.user.name,
      output_date: new Date().toISOString(),
      items,
    })) as unknown as StockOutput;
    return { output, movements, batches, products };
  });
}

export async function registerInventoryTx(input: {
  observations?: string;
  user: { id: number; name: string };
  items: {
    product_id: number;
    counted_quantity: number;
    expected_quantity?: number;
    batch_counts?: {
      batch_id?: number;
      batch_number?: string;
      expiration_date?: string;
      location_id?: number;
      counted_quantity: number;
    }[];
  }[];
}): Promise<InventoryTxResult> {
  return withTx(async (client) => {
    if (!input.items?.length) domainError("Adicione itens ao inventário.");
    if (
      new Set(input.items.map((i) => Number(i.product_id))).size !==
      input.items.length
    )
      domainError("Produto repetido no inventário.");
    const now = new Date().toISOString(),
      movements: StockMovement[] = [],
      products: Product[] = [],
      batches: Batch[] = [],
      items: any[] = [];
    for (const item of [...input.items].sort(
      (a, b) => a.product_id - b.product_id,
    )) {
      const counted = integerQuantity(item.counted_quantity, true);
      const prod = await productForUpdate(client, Number(item.product_id));
      if (
        item.expected_quantity != null &&
        Number(item.expected_quantity) !== Number(prod.current_stock)
      )
        domainError(
          "O saldo mudou durante a contagem. Atualize e confira novamente.",
          "INVENTORY_STALE",
          409,
        );
      const existing = (
        await client.query(
          "SELECT * FROM batches WHERE product_id=$1 ORDER BY id FOR UPDATE",
          [prod.id],
        )
      ).rows;
      let counts = item.batch_counts;
      if (!counts) {
        if (
          counted === Number(prod.current_stock) &&
          existing.reduce((n, b) => n + Number(b.quantity), 0) === counted
        )
          counts = existing.map((b) => ({
            batch_id: Number(b.id),
            counted_quantity: Number(b.quantity),
          }));
        else if (existing.length === 1)
          counts = [
            { batch_id: Number(existing[0].id), counted_quantity: counted },
          ];
        else
          domainError(
            "Informe a contagem de cada lote. Se não houver lote, registre sua identificação na conferência.",
            "BATCH_COUNTS_REQUIRED",
          );
      }
      const ids = counts
        .filter((c) => c.batch_id)
        .map((c) => Number(c.batch_id));
      if (
        new Set(ids).size !== ids.length ||
        existing.some((b) => !ids.includes(Number(b.id)))
      )
        domainError("A conferência deve incluir cada lote uma única vez.");
      if (
        counts.reduce(
          (n, c) => n + integerQuantity(c.counted_quantity, true),
          0,
        ) !== counted
      )
        domainError("A soma dos lotes deve ser igual à contagem total.");
      for (const c of counts) {
        const qty = integerQuantity(c.counted_quantity, true);
        if (c.batch_id) {
          const b = existing.find((x) => Number(x.id) === Number(c.batch_id));
          if (!b) domainError("Lote não pertence ao produto.");
          await client.query("UPDATE batches SET quantity=$1 WHERE id=$2", [
            qty,
            b.id,
          ]);
          batches.push({ ...b, quantity: qty });
        } else {
          const batchNumber = normalizeBatch(c.batch_number);
          if (!batchNumber)
            domainError("Informe a identificação do novo lote.");
          batches.push(
            (await txInsertReturning(client, "batches", {
              product_id: prod.id,
              batch_number: batchNumber,
              quantity: qty,
              manufacturing_date: "",
              expiration_date: c.expiration_date
                ? assertDate(c.expiration_date, "Validade")
                : "",
              location_id: c.location_id || prod.location_id || null,
              unit_cost: 0,
              created_at: now,
            })) as unknown as Batch,
          );
        }
      }
      const diff = counted - Number(prod.current_stock);
      await client.query(
        "UPDATE products SET current_stock=$1,updated_at=$2 WHERE id=$3",
        [counted, now, prod.id],
      );
      products.push({ ...prod, current_stock: counted });
      if (
        diff ||
        existing.reduce((n, b) => n + Number(b.quantity), 0) !== counted
      )
        movements.push(
          (await txInsertReturning(client, "movements", {
            movement_type: "AJUSTE",
            product_id: prod.id,
            product_name: prod.name,
            product_code: prod.code,
            quantity: diff,
            balance_before: Number(prod.current_stock),
            balance_after: counted,
            user_id: input.user.id,
            user_name: input.user.name,
            reason: `Conferência por lote: ${input.observations || "Inventário físico"}`,
            created_at: now,
          })) as unknown as StockMovement,
        );
      items.push({
        ...item,
        expected_quantity: Number(prod.current_stock),
        counted_quantity: counted,
        difference: diff,
        adjustment_generated: !!diff,
        batch_counts: counts,
        product_name: prod.name,
        product_code: prod.code,
      });
    }
    const inventory = (await txInsertReturning(client, "inventories", {
      inventory_date: now,
      responsible_user: input.user.name,
      user_id: input.user.id,
      observations: input.observations || "",
      items,
    })) as unknown as Inventory;
    return { inventory, movements, products, batches };
  });
}

export async function consumeLessonItemsTx(input: {
  user: { id: number; name: string };
  lessonId: number;
  lessonTitle: string;
  items: { product_id: number; consumed_quantity: number }[];
}) {
  return withTx(async (client) => {
    const lesson = (
      await client.query("SELECT * FROM lessons WHERE id=$1 FOR UPDATE", [
        input.lessonId,
      ])
    ).rows[0];
    if (!lesson) domainError("Aula não encontrada.");
    if (lesson.status === "FINALIZADA")
      domainError("A aula já foi finalizada.", "ALREADY_FINALIZED", 409);
    const settings = (
      await client.query("SELECT fifo_mode FROM settings WHERE id=1")
    ).rows[0];
    const movements: StockMovement[] = [],
      products: Product[] = [];
    for (const item of [...input.items].sort(
      (a, b) => a.product_id - b.product_id,
    )) {
      const qty = integerQuantity(item.consumed_quantity, true);
      if (!qty) continue;
      const r = await debitProductLots(client, {
        product_id: item.product_id,
        quantity: qty,
        fifo: !!settings?.fifo_mode,
        user: input.user,
        reason: `Consumo em Aula Prática #${input.lessonId}: ${input.lessonTitle}`,
      });
      products.push(r.product);
      movements.push(...r.movements);
    }
    await client.query("UPDATE lessons SET status='FINALIZADA' WHERE id=$1", [
      input.lessonId,
    ]);
    return { movements, products };
  });
}

// ---------------------------------------------------------------------------
// Restore (Etapa 7): substitui TODO o conteúdo transacionalmente.
// ---------------------------------------------------------------------------

// Ordem de criação respeitando FKs (pais primeiro, filhos depois).
const CREATE_ORDER = [
  "users",
  "categories",
  "manufacturers",
  "suppliers",
  "units",
  "locations",
  "class_groups",
  "students",
  "patrimonies",
  "maintenances",
  "lessons",
  "loans",
  "occurrences",
  "support_tickets",
  "support_messages",
  "remote_access_requests",
  "products",
  "batches",
  "movements",
  "entries",
  "outputs",
  "inventories",
  "audit_logs",
] as const;

// Alias de chaves: o cache em memória (backup exportado) usa auditLogs,
// enquanto a tabela no banco chama-se audit_logs.
const INPUT_ALIAS: Record<string, string> = { audit_logs: "auditLogs" };

export async function restoreAll(input: LoadedDatabase): Promise<void> {
  await withTx(async (client) => {
    // "files" referencia users via FK e não participa do CREATE_ORDER (o conteúdo
    // bytea é restaurado separadamente pelo server.ts): precisa ser apagado antes
    // de users, senão o restore quebra com violação de FK (files_user_id_users_id_fk).
    await client.query(`DELETE FROM ${qid("files")}`);
    // Deletes filhos primeiro (ordem reversa de criação).
    for (let i = CREATE_ORDER.length - 1; i >= 0; i--) {
      const table = CREATE_ORDER[i];
      await client.query(`DELETE FROM ${qid(table)}`);
    }
    // Inserts pais primeiro.
    for (const table of CREATE_ORDER) {
      const srcKey = INPUT_ALIAS[table] ?? table;
      const rows: unknown[] = input[srcKey] ?? input[table] ?? [];
      for (const row of rows) {
        await txUpsert(client, table, row as Record<string, unknown>);
      }
    }
    const settings = input.settings;
    if (settings) await txUpsert(client, "settings", { id: 1, ...settings });
  });
}

/** Reset operacional: apaga acervo operacional (produtos, histórico, patrimônio, empréstimos, manutenções). */
export async function resetOperationalStock(): Promise<void> {
  await withTx(async (client) => {
    for (const table of [
      "movements",
      "batches",
      "entries",
      "outputs",
      "inventories",
      "maintenances",
      "occurrences",
      "loans",
      "patrimonies",
      "products",
    ]) {
      await client.query(`DELETE FROM ${qid(table)}`);
    }
  });
}

/** Exclusão física de produto + dependentes diretos (lotes, movimentações) preservando FKs. */
export async function deleteProductWithCascade(
  productId: number,
): Promise<void> {
  await withTx(async (client) => {
    await client.query(
      `UPDATE ${qid("occurrences")} SET product_id = NULL WHERE product_id = $1`,
      [productId],
    );
    await client.query(
      `DELETE FROM ${qid("movements")} WHERE product_id = $1`,
      [productId],
    );
    await client.query(`DELETE FROM ${qid("batches")} WHERE product_id = $1`, [
      productId,
    ]);
    await client.query(`DELETE FROM ${qid("products")} WHERE id = $1`, [
      productId,
    ]);
  });
}

// ---------------------------------------------------------------------------
// Arquivos (anexos) - bytea no PostgreSQL. Apenas metadados circulam no cache;
// o conteúdo binário é lido/gravado via SQL raw dedicado (serializeRow/JSON
// não podem lidar com Buffer).
// ---------------------------------------------------------------------------

export interface FileMeta {
  id: number;
  name: string;
  mime_type: string;
  size: number;
  user_id: number;
  user_name?: string;
  created_at: string;
}

export interface StoredFile {
  content: Buffer;
  name: string;
  mime_type: string;
  size: number;
}

/** Grava um arquivo. Com id informado faz UPSERT (restauração de backup); sem id, aloca max+1 atômico. */
export async function insertFileRow(input: {
  id?: number;
  name: string;
  mime_type: string;
  size: number;
  content: Buffer;
  user_id: number;
  created_at?: string;
}): Promise<{ id: number }> {
  const created_at = input.created_at ?? new Date().toISOString();
  if (input.id !== undefined) {
    await pool.query(
      `INSERT INTO "files" (id, name, mime_type, size, content, user_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name, mime_type = EXCLUDED.mime_type, size = EXCLUDED.size,
         content = EXCLUDED.content, user_id = EXCLUDED.user_id, created_at = EXCLUDED.created_at`,
      [
        input.id,
        input.name,
        input.mime_type,
        input.size,
        input.content,
        input.user_id,
        created_at,
      ],
    );
    return { id: input.id };
  }
  // ID atribuído pela sequência do banco (sem max(id)+1).
  const r = await pool.query(
    `INSERT INTO "files" (name, mime_type, size, content, user_id, created_at)
     VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING id`,
    [
      input.name,
      input.mime_type,
      input.size,
      input.content,
      input.user_id,
      created_at,
    ],
  );
  if (r.rows[0]) return { id: Number(r.rows[0].id) };
  throw new Error("Não foi possível gravar o arquivo no PostgreSQL.");
}

export async function getFileMeta(id: number): Promise<FileMeta | null> {
  const r = await pool.query(
    `SELECT f.id, f.name, f.mime_type, f.size, f.user_id, f.created_at, u.name AS user_name
     FROM "files" f LEFT JOIN "users" u ON u.id = f.user_id
     WHERE f.id = $1`,
    [id],
  );
  return r.rows[0] ? (r.rows[0] as unknown as FileMeta) : null;
}

export async function getFileContent(id: number): Promise<StoredFile | null> {
  const r = await pool.query(
    `SELECT content, name, mime_type, size FROM "files" WHERE id = $1`,
    [id],
  );
  if (!r.rows[0]) return null;
  return {
    content: r.rows[0].content as Buffer,
    name: r.rows[0].name,
    mime_type: r.rows[0].mime_type,
    size: Number(r.rows[0].size),
  };
}

export async function listFiles(userId?: number): Promise<FileMeta[]> {
  const base = `SELECT f.id, f.name, f.mime_type, f.size, f.user_id, f.created_at, u.name AS user_name
     FROM "files" f LEFT JOIN "users" u ON u.id = f.user_id`;
  if (userId !== undefined) {
    const r = await pool.query(`${base} WHERE f.user_id = $1 ORDER BY f.id`, [
      userId,
    ]);
    return r.rows as unknown as FileMeta[];
  }
  const r = await pool.query(`${base} ORDER BY f.id`);
  return r.rows as unknown as FileMeta[];
}

/** Lista completa dos anexos com conteúdo codificado (para backup/export). */
export async function getAllFiles(): Promise<
  {
    id: number;
    name: string;
    mime_type: string;
    size: number;
    content_base64: string;
    user_id: number;
    created_at: string;
  }[]
> {
  const r = await pool.query(
    `SELECT id, name, mime_type, size, content, user_id, created_at FROM "files" ORDER BY id`,
  );
  return r.rows.map((row: any) => ({
    id: Number(row.id),
    name: row.name,
    mime_type: row.mime_type,
    size: Number(row.size),
    content_base64: (row.content as Buffer).toString("base64"),
    user_id: Number(row.user_id),
    created_at: row.created_at,
  }));
}

export async function deleteFileRow(id: number): Promise<void> {
  await pool.query(`DELETE FROM "files" WHERE id = $1`, [id]);
}

export async function deleteAllFiles(): Promise<void> {
  await pool.query(`DELETE FROM "files"`);
}
