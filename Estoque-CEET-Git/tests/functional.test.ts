/**
 * CEET Estoque de Enfermagem - Suite Funcional (API /api/v1).
 * Requer DATABASE_URL (Neon) e JWT_SECRET no .env.
 * Fixtures usam prefixo __TEST__ e são removidas ao final (best-effort).
 */

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PREFIX,
  api,
  closeDb,
  deleteDbUser,
  deleteUsersLike,
  getApp,
  insertUser,
  login,
  markAuditBaseline,
  purgeAllTestResidue,
  purgeTestResidue,
  sleep,
  uniq,
  uniqueCnpj,
} from './helpers';
import { getPool } from '../db/index';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TSX_CLI = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');

describe('CEET Funcional (API PostgreSQL)', () => {
  let app: any;
  let httpServer: Server;
  let base = '';
  let admin: { id: number; email: string; password: string; role: string };
  let adminToken = '';

  // Fixtures rastreados para limpeza final
  const created = {
    users: [] as number[],
    categories: [] as number[],
    manufacturers: [] as number[],
    suppliers: [] as number[],
    products: [] as number[],
    entries: [] as number[],
    outputs: [] as number[],
    files: [] as number[],
  };

  let stokUser = { id: 0, email: '', password: '' };
  let stokToken = '';
  let referenced = { category: 0, manufacturer: 0, supplier: 0, unit: 0, product: 0, product2: 0, file: 0 };

  before(async () => {
    app = await getApp();
    httpServer = app.listen(0);
    const addr = httpServer.address();
    base = `http://127.0.0.1:${(addr as any).port}`;

    // Limpa resíduo de runs interrompidos (qualquer prefixo __TEST__).
    await purgeAllTestResidue();
    await markAuditBaseline();
    admin = await insertUser({ email: `${uniq('admin')}@ceet.test`, role: 'ADMIN', password: 'Admin#Pass123!' });
    const l = await login(base, admin.email, admin.password);
    adminToken = l.token;
  });

  after(async () => {
    const pool = getPool();
    try {
      if (httpServer) httpServer.close();
    } catch {}
    try {
      // Limpeza física em ordem segura de FK
      if (created.files.length) {
        await pool.query('DELETE FROM files WHERE id = ANY($1)', [created.files]);
      }
      if (created.outputs.length) {
        await pool.query('DELETE FROM outputs WHERE id = ANY($1)', [created.outputs]);
      }
      if (created.entries.length) {
        await pool.query('DELETE FROM entries WHERE id = ANY($1)', [created.entries]);
      }
      if (created.products.length) {
        await pool.query('DELETE FROM movements WHERE product_id = ANY($1)', [created.products]);
        await pool.query('DELETE FROM batches WHERE product_id = ANY($1)', [created.products]);
        await pool.query('DELETE FROM products WHERE id = ANY($1)', [created.products]);
      }
      if (created.categories.length) {
        await pool.query('DELETE FROM categories WHERE id = ANY($1)', [created.categories]);
      }
      if (created.manufacturers.length) {
        await pool.query('DELETE FROM manufacturers WHERE id = ANY($1)', [created.manufacturers]);
      }
      if (created.suppliers.length) {
        await pool.query('DELETE FROM suppliers WHERE id = ANY($1)', [created.suppliers]);
      }
      for (const id of created.users) {
        await deleteDbUser(id);
      }
      await deleteUsersLike(PREFIX);
      await purgeTestResidue();
    } catch (err) {
      console.error('[CEET-TEST] Falha na limpeza geral:', err);
    }
    await closeDb();
  });

  // ---------------------------------------------------------------- AUTH / HEALTH
  test('health retorna success', async () => {
    const res = await api(base, '/api/v1/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
  });

  test('Neon indisponível: TODA /api/v1 (inclusive /health) responde 503 SERVICE_UNAVAILABLE', async () => {
    const child = spawn(process.execPath, [TSX_CLI, 'server.ts'], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: '3299',
        // O processo pai define VERCEL=1 (getApp). O filho precisa subir o
        // servidor de verdade (listen), senão nunca responderá /health.
        VERCEL: '',
        DATABASE_URL: 'postgresql://usuario:senha@127.0.0.1:65432/neondb?sslmode=disable',
        JWT_SECRET: process.env.JWT_SECRET ?? 'test-secret',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr?.on('data', () => undefined);

    const downBase = 'http://127.0.0.1:3299';
    const deadline = Date.now() + 60_000;
    let health: any = null;
    while (Date.now() < deadline) {
      try {
        health = await api(downBase, '/api/v1/health');
        if (health.status) break;
      } catch {
        /* ainda subindo */
      }
      await sleep(500);
    }
    assert.ok(health, 'servidor com Neon fora do ar deveria responder');
    assert.equal(health.status, 503);
    assert.equal(health.json.code, 'SERVICE_UNAVAILABLE');
    assert.match(health.json.message, /indispon/);

    const loginRes = await api(downBase, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'x@ceet.test', password: 'y' },
    });
    assert.equal(loginRes.status, 503);

    if (child.exitCode === null) child.kill('SIGTERM');
  });

  test('login com credenciais próprias retorna accessToken (JWT)', async () => {
    const res = await api(base, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: admin.email, password: admin.password },
    });
    assert.equal(res.status, 200);
    assert.ok(res.json.data.accessToken);
    assert.ok(res.json.data.user.id === admin.id);
  });

  test('login com senha incorreta devolve 401', async () => {
    const res = await api(base, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: admin.email, password: 'senha-errada-xyz' },
    });
    assert.equal(res.status, 401);
  });

  test('login de e-mail inexistente devolve 401', async () => {
    const res = await api(base, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'nao-existe@ceet.test', password: 'Qualquer#1' },
    });
    assert.equal(res.status, 401);
  });

  test('login sem senha devolve 400', async () => {
    const res = await api(base, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: admin.email },
    });
    assert.equal(res.status, 400);
  });

  test('rota protegida sem token devolve 401', async () => {
    const res = await api(base, '/api/v1/products');
    assert.equal(res.status, 401);
    assert.equal(res.json.code, 'UNAUTHORIZED');
  });

  test('rota protegida com token inválido devolve 401', async () => {
    const res = await api(base, '/api/v1/products', { token: 'token-invalido' });
    assert.equal(res.status, 401);
  });

  test('me devolve usuário autenticado sanitizado', async () => {
    const res = await api(base, '/api/v1/auth/me', { token: adminToken });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.id, admin.id);
    assert.equal(res.json.data.password, undefined);
    assert.equal(res.json.data.firebase_uid, undefined);
  });

  // ---------------------------------------------------------------- USERS (RBAC)
  test('ADMIN lista usuários', async () => {
    const res = await api(base, '/api/v1/users', { token: adminToken });
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.data));
    assert.ok(res.json.data.some((u: any) => u.id === admin.id));
  });

  test('cria usuário ESTOQUE com senha temporária', async () => {
    stokUser.email = `${uniq('estoquista')}@ceet.test`;
    stokUser.password = 'Temp#123';
    const res = await api(base, '/api/v1/users', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Estoquista de Teste',
        email: stokUser.email,
        role: 'ESTOQUE',
        temporary_password: stokUser.password,
      },
    });
    assert.equal(res.status, 201);
    stokUser.id = res.json.data.id;
    created.users.push(stokUser.id);
    assert.equal(res.json.data.temporary_password, undefined);
    assert.equal(res.json.data.password, undefined);
  });

  test('cria usuário sem senha temporária devolve 400', async () => {
    const res = await api(base, '/api/v1/users', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Sem Senha', email: `${uniq('x')}@ceet.test`, role: 'ESTOQUE' },
    });
    assert.equal(res.status, 400);
  });

  test('cria usuário com e-mail duplicado devolve 409', async () => {
    const res = await api(base, '/api/v1/users', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Dup', email: admin.email, role: 'ESTOQUE', temporary_password: 'Temp#123' },
    });
    assert.equal(res.status, 409);
  });

  test('ADMIN atualiza usuário via PUT', async () => {
    assert.ok(stokUser.id);
    const res = await api(base, `/api/v1/users/${stokUser.id}`, {
      method: 'PUT',
      token: adminToken,
      body: { department: 'Laboratório de Enfermagem' },
    });
    assert.equal(res.status, 200);
  });

  test('estoquista autentica com a senha temporária (must_change_password)', async () => {
    const res = await api(base, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: stokUser.email, password: stokUser.password },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.must_change_password, true);
  });

  test('estoquista troca a senha (change-password) e volta a logar', async () => {
    const loginRes = await api(base, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: stokUser.email, password: stokUser.password },
    });
    const token = loginRes.json.data.accessToken;
    const changeRes = await api(base, '/api/v1/auth/change-password', {
      method: 'POST',
      token,
      body: { currentPassword: stokUser.password, newPassword: 'Estoque#2026!' },
    });
    assert.equal(changeRes.status, 200);

    const relog = await login(base, stokUser.email, 'Estoque#2026!');
    stokToken = relog.token;
  });

  test('estoquista sem permissão recebe 403 em /users', async () => {
    const res = await api(base, '/api/v1/users', { token: stokToken });
    assert.equal(res.status, 403);
    assert.equal(res.json.code, 'FORBIDDEN');
  });

  test('estoquista sem permissão recebe 403 em POST /users', async () => {
    const res = await api(base, '/api/v1/users', {
      method: 'POST',
      token: stokToken,
      body: { name: 'X', email: `${uniq('y')}@ceet.test`, role: 'ESTOQUE', temporary_password: 'Temp#123' },
    });
    assert.equal(res.status, 403);
  });

  test('ADMIN redefine senha (reset-password) e nova senha funciona', async () => {
    const res = await api(base, `/api/v1/users/${stokUser.id}/reset-password`, {
      method: 'POST',
      token: adminToken,
      body: { newPassword: 'Reset#2026!', reason: 'Teste funcional' },
    });
    assert.equal(res.status, 200);
    const relog = await api(base, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: stokUser.email, password: 'Reset#2026!' },
    });
    stokToken = relog.json.data.accessToken;
    assert.equal(relog.status, 200);
  });

  test('reset-password sem nova senha devolve 400', async () => {
    const res = await api(base, `/api/v1/users/${stokUser.id}/reset-password`, {
      method: 'POST',
      token: adminToken,
      body: {},
    });
    assert.equal(res.status, 400);
  });

  test('ADMIN desativa usuário via status', async () => {
    const res = await api(base, `/api/v1/users/${stokUser.id}/status`, {
      method: 'PUT',
      token: adminToken,
      body: { status: 'Inativo' },
    });
    assert.equal(res.status, 200);
    await api(base, `/api/v1/users/${stokUser.id}/status`, {
      method: 'PUT',
      token: adminToken,
      body: { status: 'Ativo' },
    });
  });

  // ---------------------------------------------------------------- CADASTROS BASE
  test('cria categoria (cadastro base)', async () => {
    const res = await api(base, '/api/v1/categories', {
      method: 'POST',
      token: adminToken,
      body: { name: uniq('Categoria'), description: 'criação funcional' },
    });
    assert.equal(res.status, 201);
    referenced.category = res.json.data.id;
    created.categories.push(referenced.category);
  });

  test('cria fabricante (cadastro base)', async () => {
    const res = await api(base, '/api/v1/manufacturers', {
      method: 'POST',
      token: adminToken,
      body: { name: uniq('Fabricante'), country: 'Brasil' },
    });
    assert.equal(res.status, 201);
    referenced.manufacturer = res.json.data.id;
    created.manufacturers.push(referenced.manufacturer);
  });

  test('cria fornecedor (cadastro base)', async () => {
    const res = await api(base, '/api/v1/suppliers', {
      method: 'POST',
      token: adminToken,
      body: { corporate_name: uniq('Fornecedor'), cnpj: uniqueCnpj() },
    });
    assert.equal(res.status, 201);
    referenced.supplier = res.json.data.id;
    created.suppliers.push(referenced.supplier);
  });

  test('lista unidades de medida', async () => {
    const res = await api(base, '/api/v1/units', { token: adminToken });
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.data));
    assert.ok(res.json.data.length > 0);
    referenced.unit = res.json.data[0].id;
  });

  // ---------------------------------------------------------------- PRODUCTS
  test('cria produto com campos obrigatórios ausentes devolve 400', async () => {
    const res = await api(base, '/api/v1/products', {
      method: 'POST',
      token: adminToken,
      body: { name: uniq('Produto') },
    });
    assert.equal(res.status, 400);
  });

  test('cria produto com código duplicado devolve 409 (RN-001)', async () => {
    const code = uniq('DUP').toUpperCase();
    const res = await api(base, '/api/v1/products', {
      method: 'POST',
      token: adminToken,
      body: {
        code,
        name: 'Produto duplicado',
        category_id: referenced.category,
        manufacturer_id: referenced.manufacturer,
        unit_id: referenced.unit,
      },
    });
    assert.equal(res.status, 201);
    created.products.push(res.json.data.id);

    const dup = await api(base, '/api/v1/products', {
      method: 'POST',
      token: adminToken,
      body: {
        code,
        name: 'Produto duplicado 2',
        category_id: referenced.category,
        manufacturer_id: referenced.manufacturer,
        unit_id: referenced.unit,
      },
    });
    assert.equal(dup.status, 409);
  });

  test('cria produto com sucesso', async () => {
    const code = uniq('P').toUpperCase();
    const res = await api(base, '/api/v1/products', {
      method: 'POST',
      token: adminToken,
      body: {
        code,
        name: uniq('Produto'),
        category_id: referenced.category,
        manufacturer_id: referenced.manufacturer,
        supplier_id: referenced.supplier,
        unit_id: referenced.unit,
        minimum_stock: 5,
        current_stock: 0,
      },
    });
    assert.equal(res.status, 201);
    referenced.product = res.json.data.id;
    created.products.push(referenced.product);
  });

  test('busca produto por id', async () => {
    const res = await api(base, `/api/v1/products/${referenced.product}`, { token: adminToken });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.id, referenced.product);
  });

  test('atualiza produto (PUT)', async () => {
    const res = await api(base, `/api/v1/products/${referenced.product}`, {
      method: 'PUT',
      token: adminToken,
      body: { minimum_stock: 12 },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.minimum_stock, 12);
  });

  test('produto inexistente devolve 404', async () => {
    const res = await api(base, '/api/v1/products/999999999', { token: adminToken });
    assert.equal(res.status, 404);
  });

  // ---------------------------------------------------------------- STOCK
  test('entrada de estoque com produto inexistente devolve 400', async () => {
    const res = await api(base, '/api/v1/stock/entries', {
      method: 'POST',
      token: adminToken,
      body: { supplier_id: referenced.supplier, invoice_number: 'NF-X', items: [{ product_id: 999999999, quantity: 1 }] },
    });
    assert.equal(res.status, 400);
  });

  test('registra entrada de estoque (NF)', async () => {
    const res = await api(base, '/api/v1/stock/entries', {
      method: 'POST',
      token: adminToken,
      body: {
        supplier_id: referenced.supplier,
        invoice_number: `NF-${uniq('E')}`,
        items: [{ product_id: referenced.product, quantity: 50, batch_number: `L-${uniq('B')}` }],
      },
    });
    assert.equal(res.status, 201);
    created.entries.push(res.json.data.id);

    const prod = await api(base, `/api/v1/products/${referenced.product}`, { token: adminToken });
    assert.equal(prod.json.data.current_stock, 50);
  });

  test('saída de estoque insuficiente devolve 422 (RN-005)', async () => {
    const res = await api(base, '/api/v1/stock/outputs', {
      method: 'POST',
      token: adminToken,
      body: { destination_sector: 'Lab 2', reason: 'Uso didático', items: [{ product_id: referenced.product, quantity: 99999 }] },
    });
    assert.equal(res.status, 422);
    assert.equal(res.json.code, 'INSUFFICIENT_STOCK');
  });

  test('registra saída de estoque', async () => {
    const res = await api(base, '/api/v1/stock/outputs', {
      method: 'POST',
      token: adminToken,
      body: { destination_sector: 'Lab 2', reason: 'Uso didático', items: [{ product_id: referenced.product, quantity: 10 }] },
    });
    assert.equal(res.status, 201);
    created.outputs.push(res.json.data.id);

    const prod = await api(base, `/api/v1/products/${referenced.product}`, { token: adminToken });
    assert.equal(prod.json.data.current_stock, 40);
  });

  test('movimentações incluem ENTRADA e SAÍDA', async () => {
    const res = await api(base, '/api/v1/stock/movements', { token: adminToken });
    assert.equal(res.status, 200);
    const moves = res.json.data.filter((m: any) => m.product_id === referenced.product);
    assert.ok(moves.some((m: any) => m.movement_type === 'ENTRADA'));
    assert.ok(moves.some((m: any) => m.movement_type === 'SAIDA'));
  });

  test('dashboard stats retorna dados', async () => {
    const res = await api(base, '/api/v1/dashboard', { token: adminToken });
    assert.equal(res.status, 200);
    assert.ok(res.json.data);
  });

  // ---------------------------------------------------------------- SETTINGS
  test('GET settings retorna configurações', async () => {
    const res = await api(base, '/api/v1/settings', { token: adminToken });
    assert.equal(res.status, 200);
    assert.ok(res.json.data.institution_name);
  });

  test('PUT settings atualiza configuração (ADMIN)', async () => {
    const res = await api(base, '/api/v1/settings', {
      method: 'PUT',
      token: adminToken,
      body: { expiration_alert_days: 30 },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.expiration_alert_days, 30);
  });

  // ---------------------------------------------------------------- FILES
  test('upload de arquivo (PNG) retorna url /api/v1/files/<id>', async () => {
    const buff = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03]);
    const res = await api(base, '/api/v1/files', {
      method: 'POST',
      token: adminToken,
      body: {
        fileName: `${uniq('arquivo')}.png`,
        fileType: 'image/png',
        base64: `data:image/png;base64,${buff.toString('base64')}`,
      },
    });
    assert.equal(res.status, 200);
    assert.match(res.json.data.url, /^\/api\/v1\/files\/\d+$/);
    referenced.file = Number(res.json.data.url.split('/').pop());
    created.files.push(referenced.file);
  });

  test('lista de arquivos do ADMIN inclui o upload', async () => {
    const res = await api(base, '/api/v1/files', { token: adminToken });
    assert.equal(res.status, 200);
    assert.ok(res.json.data.some((f: any) => Number(f.id) === referenced.file));
  });

  test('baixa arquivo com Content-Type correto', async () => {
    const resHeaders: Record<string, string> = {};
    const res = await fetch(`${base}/api/v1/files/${referenced.file}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /image\/png/);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(bytes[0], 0x89);
  });

  test('baixar arquivo sem token devolve 401', async () => {
    const res = await fetch(`${base}/api/v1/files/${referenced.file}`);
    assert.equal(res.status, 401);
  });

  test('usuário sem permissão não acessa arquivo de outro (403)', async () => {
    assert.ok(stokToken);
    const res = await fetch(`${base}/api/v1/files/${referenced.file}`, {
      headers: { Authorization: `Bearer ${stokToken}` },
    });
    assert.equal(res.status, 403);
  });

  test('usuário sem permissão não exclui arquivo de outro (403)', async () => {
    const res = await api(base, `/api/v1/files/${referenced.file}`, { method: 'DELETE', token: stokToken });
    assert.equal(res.status, 403);
  });

  test('upload com tipo de arquivo não permitido devolve 400', async () => {
    const res = await api(base, '/api/v1/files', {
      method: 'POST',
      token: adminToken,
      body: { fileName: 'virus.exe', fileType: 'application/x-msdownload', base64: 'aGVsbG8=' },
    });
    assert.equal(res.status, 400);
  });

  test('upload acima de 10MB devolve 400', async () => {
    const big = Buffer.alloc(11 * 1024 * 1024, 1);
    const res = await api(base, '/api/v1/files', {
      method: 'POST',
      token: adminToken,
      body: { fileName: 'grande.png', fileType: 'image/png', base64: big.toString('base64') },
    });
    assert.equal(res.status, 400);
  });

  test('upload sem conteúdo devolve 400', async () => {
    const res = await api(base, '/api/v1/files', {
      method: 'POST',
      token: adminToken,
      body: { fileName: 'vazio.png', fileType: 'image/png' },
    });
    assert.equal(res.status, 400);
  });

  test('exclui arquivo próprio (DELETE) e depois devolve 404', async () => {
    const res = await api(base, `/api/v1/files/${referenced.file}`, { method: 'DELETE', token: adminToken });
    assert.equal(res.status, 200);
    const after = await fetch(`${base}/api/v1/files/${referenced.file}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(after.status, 404);
    const idx = created.files.indexOf(referenced.file);
    if (idx >= 0) created.files.splice(idx, 1);
  });

  // ---------------------------------------------------------------- BACKUP / SUPPORT
  test('backup/export inclui metadados dos arquivos (sem binario) e dados', async () => {
    // Contrato metadata-only (ver specific.test.ts): metadados, sem content_base64.
    const res = await api(base, '/api/v1/backup/export', { token: adminToken });
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.files));
    assert.ok(res.json.files.every((f: any) => typeof f.content_base64 === 'undefined'));
    assert.ok(res.json.files.every((f: any) => typeof f.id !== 'undefined' && typeof f.name === 'string'));
    assert.ok(res.json.database?.users?.length > 0);
  });

  test('cria ticket de suporte', async () => {
    const res = await api(base, '/api/v1/support', {
      method: 'POST',
      token: adminToken,
      body: { title: uniq('Dúvida'), description: 'Como registrar uma saída?', category: 'ESTOQUE', priority: 'Media' },
    });
    assert.equal(res.status, 201);
  });

  test('exclui usuário estoquista (DELETE)', async () => {
    const res = await api(base, `/api/v1/users/${stokUser.id}`, { method: 'DELETE', token: adminToken });
    assert.equal(res.status, 200);
    const idx = created.users.indexOf(stokUser.id);
    if (idx >= 0) created.users.splice(idx, 1);
    stokUser.id = -1;
  });

  test('exclui produto via API (cascade)', async () => {
    const res = await api(base, `/api/v1/products/${referenced.product}`, { method: 'DELETE', token: adminToken });
    assert.equal(res.status, 200);
    const idx = created.products.indexOf(referenced.product);
    if (idx >= 0) created.products.splice(idx, 1);
    const after = await api(base, `/api/v1/products/${referenced.product}`, { token: adminToken });
    assert.equal(after.status, 404);
  });
});