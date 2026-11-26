/**
 * CEET Estoque de Enfermagem - Helpers compartilhados dos testes (node:test).
 *
 * - Carrega .env (DATABASE_URL / JWT_SECRET).
 * - Sobe o Express (server.ts) em processo (VERCEL=1 para não auto-listen).
 * - Bootstrap de usuários ADMIN/roles direto no PostgreSQL (credenciais próprias/bcrypt).
 * - Helpers HTTP (api) e login (JWT).
 */

import 'dotenv/config';
process.env.VERCEL='1';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { getPool, closePool } from '../db/index';
import { cnpjWithCheckDigits } from '../shared/cnpj';

// ---------------------------------------------------------------------------
// Fase 4 Grupo 4 + Fase 5.1: proteção contra escrita no Neon de produção.
//
// As suítes fazem INSERT/UPDATE/DELETE reais (com limpeza por prefixo
// __TEST__). Regras aplicadas na importação deste módulo (feita por todas as
// suítes), ANTES de qualquer conexão ou escrita:
//
// 1. Sem CEET_TEST_DATABASE_URL configurado, os testes NÃO executam — nem com
//    opt-in. O Neon de produção nunca é alvo de suíte automatizada.
// 2. Se CEET_TEST_DATABASE_URL for igual ao DATABASE_URL de produção
//    (configuração apontando teste para prod), os testes NÃO executam, mesmo
//    com opt-in. Comparação por host+porta+banco+usuário (limitação conhecida:
//    endpoints distintos do mesmo banco, ex. pooler vs direto, não são
//    detectáveis aqui — conferir o nome do banco no Neon).
// 3. Com banco de teste distinto configurado, ainda é exigido opt-in explícito
//    via CEET_ALLOW_DB_TESTS=1 (contra execução acidental).
//
// Quando há banco dedicado, todo o tráfego dos testes (pool + servidor sob
// teste, inclusive processos filhos que herdam o ambiente) usa essa URL.
// ---------------------------------------------------------------------------
function normalizeDbUrlForGuard(u: string): string {
  try {
    const p = new URL(u.trim());
    const host = p.hostname.toLowerCase();
    const port = p.port || '5432';
    const db = p.pathname.toLowerCase();
    const user = (p.username || '').toLowerCase();
    return `${host}:${port}${db}@${user}`;
  } catch {
    return u.trim();
  }
}
const TEST_DATABASE_URL = process.env.CEET_TEST_DATABASE_URL?.trim();
const PROD_DATABASE_URL = process.env.DATABASE_URL?.trim() ?? '';
if (!TEST_DATABASE_URL) {
  throw new Error(
    '[CEET-TEST] Bloqueado por segurança: nenhum banco de TESTE configurado. ' +
      'Defina CEET_TEST_DATABASE_URL com um PostgreSQL de teste (nunca o Neon ' +
      'de produção) e CEET_ALLOW_DB_TESTS=1 para execução intencional.'
  );
}
if (PROD_DATABASE_URL && normalizeDbUrlForGuard(TEST_DATABASE_URL) === normalizeDbUrlForGuard(PROD_DATABASE_URL)) {
  throw new Error(
    '[CEET-TEST] Bloqueado por segurança: CEET_TEST_DATABASE_URL corresponde ' +
      'ao banco de PRODUÇÃO. Aponte os testes para um banco dedicado.'
  );
}
process.env.DATABASE_URL = TEST_DATABASE_URL;
if (process.env.CEET_ALLOW_DB_TESTS !== '1') {
  throw new Error(
    '[CEET-TEST] Bloqueado por segurança: as suítes escrevem no PostgreSQL de teste. ' +
      'Defina CEET_ALLOW_DB_TESTS=1 para execução intencional ' +
      '(ex: $env:CEET_ALLOW_DB_TESTS=1; npm test).'
  );
}

export const PREFIX = `__TEST__${Date.now()}`;

let seq = 0;
export function uniq(tag: string): string {
  seq += 1;
  return `${PREFIX}-${tag}-${seq}`;
}

/**
 * CNPJ válido de 14 dígitos, único por chamada.
 *
 * O índice `suppliers_cnpj_digits_uidx` normaliza para dígitos, então a base
 * precisa variar a cada chamada — daí o relógio (8 dígitos) somado ao contador da
 * suíte (4 dígitos), que juntos formam os 12 dígitos anteriores aos verificadores.
 *
 * Os DOIS dígitos verificadores são calculados (`cnpjWithCheckDigits`): o
 * cadastro do fornecedor passou a exigir DV correto, e uma base de 14 dígitos
 * aleatórios seria recusada com 400 — o teste falharia por um motivo que não tem
 * relação com o que ele verifica.
 */
export function uniqueCnpj(): string {
  seq += 1;
  return cnpjWithCheckDigits(`${String(Date.now()).slice(-8)}${String(seq).padStart(4, '0')}`);
}

export interface DbUser {
  id: number;
  email: string;
  password: string;
  role: string;
}

export async function insertUser(opts: {
  name?: string;
  email: string;
  role?: string;
  password?: string;
  withPassword?: boolean;
}): Promise<DbUser> {
  const pool = getPool();
  const email = opts.email.trim().toLowerCase();
  const role = opts.role ?? 'ESTOQUE';
  const password = opts.password ?? `${uniq('pw')}!A1`;
  const id = await nextId('users');
  const now = new Date().toISOString();
  const hash = opts.withPassword === false ? null : bcrypt.hashSync(password, 10);
  await pool.query(
    `INSERT INTO users
       (id, name, email, role, status, active, created_at, password, must_change_password)
     VALUES ($1, $2, $3, $4, 'Ativo', true, $5, $6, false)`,
    [id, opts.name ?? 'Usuario de Teste', email, role, now, hash]
  );
  return { id, email, password, role };
}

export async function deleteDbUser(id: number): Promise<void> {
  const pool = getPool();
  await pool.query('DELETE FROM users WHERE id = $1', [id]).catch(() => undefined);
}

export async function cleanUsersByEmail(emailLike: string): Promise<void> {
  const pool = getPool();
  await pool.query(`DELETE FROM users WHERE LOWER(email) LIKE $1`, [`%${emailLike.toLowerCase()}%`]).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Fixtures de catálogo (categoria / fabricante / unidade / produto)
// ---------------------------------------------------------------------------

/**
 * Próximo ID a partir da SEQUÊNCIA da tabela, não de `max(id)+1`.
 *
 * O `max(id)+1` num INSERT com id explícito não apenas é frágil: ele também faz
 * a sequence ficar ATRÁS do maior id já gravado. Depois de um teste, a sequence
 * continuaria num número menor do que o da linha criada e a aplicação real
 * receberia um id já usado. Como toda tabela tem `DEFAULT nextval(...)` desde a
 * migration 0004, o certo é deixar o banco gerar o id.
 */
export async function nextId(table: string): Promise<number> {
  const res = await getPool().query(
    `SELECT nextval(pg_get_serial_sequence($1, 'id'))::bigint AS nxt`,
    [table]
  );
  return Number(res.rows[0].nxt);
}

export interface ProductFixture {
  productId: number;
  categoryId: number;
  manufacturerId: number;
  supplierId: number;
  unitId: number;
  createdUnit: boolean;
  code: string;
}

/**
 * Registra o maior id de audit_logs antes da suíte começar. O teardown usa
 * esse marcador para apagar exatamente os logs criados pelos testes — inclusive
 * os de usuários já removidos (sem FK, não são alcançáveis por subquery em
 * `users`) e os de `user_id = 0` (login inexistente).
 */
let auditBaseline: number | null = null;
export async function markAuditBaseline(): Promise<void> {
  const r = await getPool().query('SELECT COALESCE(MAX(id), 0) AS m FROM audit_logs');
  auditBaseline = Number(r.rows[0].m);
}
async function purgeAuditSinceBaseline(): Promise<void> {
  if (auditBaseline === null) await markAuditBaseline();
  await getPool()
    .query('DELETE FROM audit_logs WHERE id > $1', [auditBaseline as number])
    .catch(() => undefined);
}

/**
 * Cria um produto completo e descartável, com todas as dependências que a API
 * exige (categoria, fabricante, fornecedor e unidade). Assim nenhum teste depende
 * de cadastros que já existam no banco. Reutiliza a primeira unidade existente
 * (catálogo técnico mantido pelo sistema) e só cria uma nova se o banco estiver
 * sem nenhuma. Todos os nomes carregam o prefixo __TEST__.
 */
export async function createProductFixture(opts: { tag?: string; withSupplier?: boolean } = {}): Promise<ProductFixture> {
  const pool = getPool();
  const now = new Date().toISOString();
  const tag = opts.tag ?? uniq('Produto');

  const categoryId = await nextId('categories');
  await pool.query(
    `INSERT INTO categories (id, name, description, color, icon, active, created_at)
     VALUES ($1, $2, $3, '', '', true, $4)`,
    [categoryId, `${tag}-Categoria`, 'categoria temporaria de teste', now]
  );

  const manufacturerId = await nextId('manufacturers');
  await pool.query(
    `INSERT INTO manufacturers (id, name, country, active) VALUES ($1, $2, 'Brasil', true)`,
    [manufacturerId, `${tag}-Fabricante`]
  );

  let supplierId = 0;
  if (opts.withSupplier !== false) {
    supplierId = await nextId('suppliers');
    await pool.query(
      `INSERT INTO suppliers (id, corporate_name, trade_name, cnpj, active)
       VALUES ($1, $2, $3, $4, true)`,
      [supplierId, `${tag}-Fornecedor`, `${tag}-Fornecedor`, uniqueCnpj()]
    );
  }

  const existingUnit = await pool.query(`SELECT id FROM units ORDER BY id LIMIT 1`);
  let unitId = 0;
  let createdUnit = false;
  if (existingUnit.rows.length) {
    unitId = Number(existingUnit.rows[0].id);
  } else {
    unitId = await nextId('units');
    createdUnit = true;
    await pool.query(`INSERT INTO units (id, name, abbreviation) VALUES ($1, $2, $3)`, [
      unitId,
      `${tag}-Unidade`,
      'UT',
    ]);
  }

  const productId = await nextId('products');
  const code = `${tag}-COD`.toUpperCase();
  await pool.query(
    `INSERT INTO products
       (id, code, name, category_id, manufacturer_id, supplier_id, unit_id,
        minimum_stock, current_stock, active, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 0, true, $8, $8)`,
    [productId, code, `${tag}-Nome`, categoryId, manufacturerId, supplierId || null, unitId, now]
  );

  return { productId, categoryId, manufacturerId, supplierId, unitId, createdUnit, code };
}

/** Remove o fixture criado por createProductFixture (ordem segura de FK). */
export async function deleteProductFixture(fx: ProductFixture): Promise<void> {
  const pool = getPool();
  const quiet = () => undefined;
  await pool.query('DELETE FROM movements WHERE product_id = $1', [fx.productId]).catch(quiet);
  await pool.query('DELETE FROM batches WHERE product_id = $1', [fx.productId]).catch(quiet);
  await pool.query('DELETE FROM inventories WHERE product_id = $1', [fx.productId]).catch(quiet);
  await pool.query('DELETE FROM products WHERE id = $1', [fx.productId]).catch(quiet);
  if (fx.supplierId) await pool.query('DELETE FROM suppliers WHERE id = $1', [fx.supplierId]).catch(quiet);
  await pool.query('DELETE FROM manufacturers WHERE id = $1', [fx.manufacturerId]).catch(quiet);
  await pool.query('DELETE FROM categories WHERE id = $1', [fx.categoryId]).catch(quiet);
  if (fx.createdUnit) await pool.query('DELETE FROM units WHERE id = $1', [fx.unitId]).catch(quiet);
}

/**
 * Remove usuários de teste (e filhos por FK) com segurança. A API grava os
 * e-mails normalizados em minúsculas, então o filtro usa LOWER.
 * Os filhos (support_*, outputs, entries, inventories, movements, files, etc.)
 * são deletados primeiro para não violar FKs ao remover o usuário.
 */
export async function deleteUsersLike(like: string): Promise<void> {
  const pool = getPool();
  const lowerLike = `%${like.toLowerCase()}%`;
  const refs: [string, string][] = [
    ['support_messages', 'author_id'],
    ['support_tickets', 'user_id'],
    ['remote_access_requests', 'requester_id'],
    ['remote_access_requests', 'technician_id'],
    ['outputs', 'user_id'],
    ['entries', 'user_id'],
    ['inventories', 'user_id'],
    ['movements', 'user_id'],
    ['lessons', 'teacher_id'],
    ['loans', 'teacher_id'],
    ['loans', 'responsible_id'],
    ['maintenances', 'responsible_id'],
    ['locations', 'responsible_id'],
    ['occurrences', 'reported_by_id'],
    ['files', 'user_id'],
  ];
  for (const [table, col] of refs) {
    await pool
      .query(
        `DELETE FROM ${table} WHERE ${col} IN (SELECT id FROM users WHERE LOWER(email) LIKE $1)`,
        [lowerLike]
      )
      .catch(() => undefined);
  }
  // Logs de auditoria gerados por usuários de teste (sem FK, precisa de filtro próprio).
  await pool
    .query(
      `DELETE FROM audit_logs WHERE user_id IN (SELECT id FROM users WHERE LOWER(email) LIKE $1)`,
      [lowerLike]
    )
    .catch(() => undefined);
  await pool
    .query(`DELETE FROM users WHERE LOWER(email) LIKE $1`, [lowerLike])
    .catch(() => undefined);
}

/**
 * Remove todo o resíduo de fixtures __TEST__ de uma suíte: usuários (e filhos por
 * FK), logs de auditoria associados e linhas de catálogo criadas com o prefixo.
 * Pensado para o hook `after` devolver o banco ao estado limpo.
 */
export async function purgeTestResidue(): Promise<void> {
  const pool = getPool();
  const like = `%${PREFIX.toLowerCase()}%`;
  // Filhos por user_id antes de remover os usuários de teste.
  const refs: [string, string][] = [
    ['support_messages', 'author_id'],
    ['support_tickets', 'user_id'],
    ['remote_access_requests', 'requester_id'],
    ['remote_access_requests', 'technician_id'],
    ['outputs', 'user_id'],
    ['entries', 'user_id'],
    ['inventories', 'user_id'],
    ['movements', 'user_id'],
    ['lessons', 'teacher_id'],
    ['loans', 'teacher_id'],
    ['loans', 'responsible_id'],
    ['maintenances', 'responsible_id'],
    ['locations', 'responsible_id'],
    ['occurrences', 'reported_by_id'],
    ['files', 'user_id'],
  ];
  for (const [table, col] of refs) {
    await pool
      .query(
        `DELETE FROM ${table} WHERE ${col} IN (SELECT id FROM users WHERE LOWER(email) LIKE $1)`,
        [like]
      )
      .catch(() => undefined);
  }
  await pool
    .query(
      `DELETE FROM audit_logs WHERE user_id IN (SELECT id FROM users WHERE LOWER(email) LIKE $1)`,
      [like]
    )
    .catch(() => undefined);
  // Rede de segurança: apaga por id > baseline, alcançando logs de usuários já
  // removidos e de user_id = 0 (nenhum subquery em `users` os encontraria).
  await purgeAuditSinceBaseline();
  // Qualquer log remanescente de fixture (entity/nome com o prefixo do run).
  await pool
    .query(`DELETE FROM audit_logs WHERE LOWER(details) LIKE $1 OR LOWER(user_name) LIKE $1`, [like, like])
    .catch(() => undefined);
  // Linhas de catálogo criadas com o prefixo, mesmo após restore (round-trip).
  for (const table of ['products', 'categories', 'manufacturers', 'suppliers', 'units']) {
    await pool
      .query(
        `DELETE FROM ${table} WHERE LOWER(COALESCE(name, '')) LIKE $1
          ${table === 'suppliers' ? `OR LOWER(COALESCE(corporate_name, '')) LIKE $1` : ''}
          ${table === 'products' ? `OR UPPER(COALESCE(code, '')) LIKE $1` : ''}`,
        [like]
      )
      .catch(() => undefined);
  }
  await pool.query(`DELETE FROM users WHERE LOWER(email) LIKE $1`, [like]).catch(() => undefined);
  // Garantia final: remove TAMBÉM os fixtures de runs interrompidos (outro
  // prefixo) e as entidades que o filtro por nome não alcança — patrimônios,
  // ocorrências e produtos cujo CÓDIGO tem o prefixo (o nome foi atropelado
  // pela API). O purgeAllTestResidue é um superconjunto FK-safe e idempotente.
  await purgeAllTestResidue();
}

/**
 * Remove QUALQUER resíduo de fixture __TEST__ no banco, inclusive de suítes
 * anteriores que foram interrompidas sem rodar o teardown.
 *
 * Quando um run de teste morre no meio (processo encerrado), as linhas com o
 * prefixo __TEST__ permanecem e — como as chaves naturais são únicas no índice
 * GLOBAL da tabela (ex.: a abreviatura de unidade, o CNPJ do fornecedor, o
 * barcode do produto) — um run seguinte pode colidir com elas sem ter nada a
 * ver com o que testa. Este helper roda ANTES de cada suíte e devolve o banco
 * ao estado limpo, apagando SOMENTE registros identificáveis pelo prefixo
 * __TEST__ (nomes, códigos, e-mails, títulos). Dados reais ficam intactos.
 *
 * A ordem de DELETE respeita as FKs do schema: filhos antes dos pais.
 */
export async function purgeAllTestResidue(): Promise<void> {
  const pool = getPool();
  const L = '%__test__%';
  const inTestUsers = (col: string) =>
    `${col} IN (SELECT id FROM users WHERE LOWER(email) LIKE $1)`;
  const inTestProducts = (col: string) =>
    `${col} IN (SELECT id FROM products WHERE LOWER(code) LIKE $1 OR LOWER(name) LIKE $1
       OR category_id IN (SELECT id FROM categories WHERE LOWER(name) LIKE $1)
       OR manufacturer_id IN (SELECT id FROM manufacturers WHERE LOWER(name) LIKE $1)
       OR supplier_id IN (SELECT id FROM suppliers WHERE LOWER(corporate_name) LIKE $1 OR LOWER(trade_name) LIKE $1)
       OR unit_id IN (SELECT id FROM units WHERE LOWER(name) LIKE $1))`;
  const inTestPatrimonies = (col: string) =>
    `${col} IN (SELECT id FROM patrimonies WHERE LOWER(patrimony_code) LIKE $1 OR LOWER(name) LIKE $1)`;

  const clean = async (sql: string) => {
    try {
      await pool.query(sql, [L]);
    } catch {
      // tabela pode ser inexistente em schemas antigos; o teardown não pode quebrar por isso
    }
  };

  // Filhos de usuários de teste (importante quando um run interrompido deixou usuários __TEST__).
  await clean(`DELETE FROM support_messages WHERE author_id IN (SELECT id FROM users WHERE LOWER(email) LIKE $1)`);
  await clean(`DELETE FROM remote_access_requests WHERE ${inTestUsers('requester_id')} OR ${inTestUsers('technician_id')}`);
  await clean(`DELETE FROM support_tickets WHERE ${inTestUsers('user_id')} OR LOWER(ticket_number) LIKE $1`);
  await clean(`DELETE FROM loans WHERE ${inTestUsers('responsible_id')} OR ${inTestUsers('teacher_id')} OR LOWER(loan_code) LIKE $1`);
  await clean(`DELETE FROM lessons WHERE ${inTestUsers('teacher_id')} OR LOWER(title) LIKE $1`);
  await clean(`DELETE FROM maintenances WHERE ${inTestUsers('responsible_id')} OR ${inTestPatrimonies('patrimony_id')}`);
  // Ocorrências: de teste por título, ou ligadas a produto/patrimônio/usuário de teste.
  await clean(
    `DELETE FROM occurrences WHERE ${inTestUsers('reported_by_id')}
       OR ${inTestProducts('product_id')} OR ${inTestPatrimonies('patrimony_id')} OR LOWER(title) LIKE $1`
  );
  // Fixtures "pais" sem dependentes pesados.
  await clean(`DELETE FROM patrimonies WHERE LOWER(patrimony_code) LIKE $1 OR LOWER(name) LIKE $1 OR ${inTestUsers('responsible_id')}`);
  await clean(`DELETE FROM locations WHERE LOWER(name) LIKE $1 OR ${inTestUsers('responsible_id')}`);
  await clean(`DELETE FROM students WHERE LOWER(name) LIKE $1 OR LOWER(registration_number) LIKE $1`);
  await clean(`DELETE FROM class_groups WHERE LOWER(name) LIKE $1`);
  // Transações de estoque ligadas a produtos/suppliers/usuários de teste.
  await clean(`DELETE FROM movements WHERE ${inTestProducts('product_id')} OR ${inTestUsers('user_id')}`);
  await clean(`DELETE FROM batches WHERE product_id IN (SELECT id FROM products WHERE LOWER(code) LIKE $1 OR LOWER(name) LIKE $1)`);
  await clean(
    `DELETE FROM entries WHERE supplier_id IN (SELECT id FROM suppliers WHERE LOWER(corporate_name) LIKE $1 OR LOWER(trade_name) LIKE $1)
       OR ${inTestUsers('user_id')}`
  );
  await clean(`DELETE FROM outputs WHERE ${inTestUsers('user_id')}`);
  await clean(`DELETE FROM inventories WHERE ${inTestUsers('user_id')}`);
  // Catálogo de teste (pais por último).
  await clean(
    `DELETE FROM products WHERE LOWER(code) LIKE $1 OR LOWER(name) LIKE $1
       OR category_id IN (SELECT id FROM categories WHERE LOWER(name) LIKE $1)
       OR manufacturer_id IN (SELECT id FROM manufacturers WHERE LOWER(name) LIKE $1)
       OR supplier_id IN (SELECT id FROM suppliers WHERE LOWER(corporate_name) LIKE $1 OR LOWER(trade_name) LIKE $1)
       OR unit_id IN (SELECT id FROM units WHERE LOWER(name) LIKE $1)`
  );
  await clean(`DELETE FROM units WHERE LOWER(name) LIKE $1`);
  await clean(`DELETE FROM suppliers WHERE LOWER(corporate_name) LIKE $1 OR LOWER(trade_name) LIKE $1`);
  await clean(`DELETE FROM manufacturers WHERE LOWER(name) LIKE $1`);
  await clean(`DELETE FROM categories WHERE LOWER(name) LIKE $1`);
  // Arquivos e logs de auditoria de teste (sem FK; filtram pelo conteúdo).
  await clean(`DELETE FROM files WHERE ${inTestUsers('user_id')} OR LOWER(name) LIKE $1`);
  await clean(
    `DELETE FROM audit_logs WHERE ${inTestUsers('user_id')}
       OR LOWER(details) LIKE $1 OR LOWER(user_name) LIKE $1 OR LOWER(entity) LIKE $1 OR LOWER(COALESCE(entity_id, '')) LIKE $1`
  );
  await clean(`DELETE FROM users WHERE LOWER(email) LIKE $1`);
  const { refreshDatabase } = await import('../server.ts');
  await refreshDatabase();
  // Estado em memoria tambem e isolamento: os contadores do rate-limit por IP
  // vivem no processo do servidor (mesmo que o cache `db`). Zerar junto com a
  // purga impede que uma rajada de uma suite/teste anterior (ex.: teste 429 do
  // security-auth) esfomeie os logins dos testes seguintes com 429.
  await resetRateLimits();
}

/**
 * Zera os contadores do rate-limit de auth no servidor sob teste.
 *
 * Usa o gancho `__clearAuthRateLimits()` exportado por server.ts. O import e
 * dinamico (mesmo padrao de `getApp`/`purgeAllTestResidue`) para reaproveitar
 * a instancia ja carregada. Nunca lanca: se o servidor ainda nao subiu, nao
 * ha contadores para zerar.
 */
export async function resetRateLimits(): Promise<void> {
  try {
    const mod = await import('../server.ts');
    if (typeof mod.__clearAuthRateLimits === 'function') mod.__clearAuthRateLimits();
  } catch {
    /* servidor ainda nao carregado; nada a zerar */
  }
}

export async function api(
  base: string,
  path: string,
  opts: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; json: any; text: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await fetch(`${base}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* resposta binária (download de arquivo) */
  }
  return { status: res.status, json, text };
}

export interface LoginResult {
  token: string;
  user: any;
  must_change_password?: boolean;
}

export async function login(base: string, email: string, password: string): Promise<LoginResult> {
  const res = await api(base, '/api/v1/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(res.status, 200, `Login deveria ter sucesso: ${JSON.stringify(res.json)}`);
  assert.ok(res.json?.data?.accessToken, 'Login deveria retornar accessToken');
  return {
    token: res.json.data.accessToken,
    user: res.json.data.user,
    must_change_password: res.json.must_change_password,
  };
}

let cachedApp: any = null;
let cachedInitialize: (() => Promise<void>) | null = null;

/**
 * Sobe o app Express do server.ts em processo, sem auto-listen (VERCEL=1).
 * Retorna uma Promise que resolve quando o cache foi carregado (initializeServer).
 */
export async function getApp(): Promise<any> {
  if (cachedApp) return cachedApp;
  process.env.VERCEL = '1';
  const mod = await import('../server.ts');
  cachedApp = mod.app;
  cachedInitialize = mod.initializeServer;
  await cachedInitialize();
  return cachedApp;
}

export async function closeDb(): Promise<void> {
  await closePool();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForHealth(base: string, ms = 60_000): Promise<void> {
  const deadline = Date.now() + ms;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const res = await api(base, '/api/v1/health');
      if (res.status === 200) return;
      lastError = res.json;
    } catch (e) {
      lastError = e;
    }
    await sleep(500);
  }
  throw new Error(`Servidor não ficou saudável em ${ms}ms. Último erro: ${String(lastError)}`);
}