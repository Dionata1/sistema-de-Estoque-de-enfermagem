/**
 * CEET Estoque de Enfermagem - Suite Multi-Computador (simula 2 máquinas).
 *
 * Sobe DOIS processos separados (server.ts) na MESMA DATABASE_URL (Neon):
 *   - Máquina A: http://127.0.0.1:3000
 *   - Máquina B: http://127.0.0.1:3100
 * Valida que alterações feitas em A são vistas em B (e vice-versa) via PostgreSQL.
 */

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  api,
  closeDb,
  deleteDbUser,
  deleteUsersLike,
  insertUser,
  login,
  markAuditBaseline,
  purgeAllTestResidue,
  purgeTestResidue,
  uniq,
  uniqueCnpj,
  waitForHealth,
} from './helpers';
import { getPool } from '../db/index';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TSX_CLI = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const PORT_A = 3000;
const PORT_B = 3100;

describe('CEET Multi-Computador (2 processos via Neon)', () => {
  let procA: ChildProcess | null = null;
  let procB: ChildProcess | null = null;
  let baseA = `http://127.0.0.1:${PORT_A}`;
  let baseB = `http://127.0.0.1:${PORT_B}`;
  let admin: { id: number; email: string; password: string };
  let tokenA = '';
  let tokenB = '';

  const tracked = {
    users: [] as number[],
    categories: [] as number[],
    manufacturers: [] as number[],
    suppliers: [] as number[],
    products: [] as number[],
    files: [] as number[],
  };

  function spawnServer(port: number): ChildProcess {
    const child = spawn(process.execPath, [TSX_CLI, 'server.ts'], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        VERCEL: '',
        DATABASE_URL: process.env.DATABASE_URL ?? '',
        JWT_SECRET: process.env.JWT_SECRET ?? '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', () => undefined);
    child.stderr?.on('data', () => undefined);
    return child;
  }

  before(async () => {
    procA = spawnServer(PORT_A);
    procB = spawnServer(PORT_B);

    await Promise.all([
      waitForHealth(baseA, 90_000),
      waitForHealth(baseB, 90_000),
    ]);

    // Limpa resíduo de runs interrompidos (qualquer prefixo __TEST__) ANTES
    // de subir os próprios fixtures — o banco é compartilhado entre os dois
    // processos e o índice global não pode estar ocupado por sobra antiga.
    await purgeAllTestResidue();
    await markAuditBaseline();
    admin = await insertUser({ email: `${uniq('multiadmin')}@ceet.test`, role: 'ADMIN', password: 'Multi#123!' });
    tokenA = (await login(baseA, admin.email, admin.password)).token;
    tokenB = (await login(baseB, admin.email, admin.password)).token;
  });

  after(async () => {
    const pool = getPool();
    try {
      for (const p of [procA, procB]) {
        if (p && p.exitCode === null) p.kill('SIGTERM');
      }
    } catch {}
    try {
      // Ordem segura de FK: apagar entradas que referenciam suppliers/users antes
      // de apagar suppliers e os usuários de teste (LOWER porque a API grava os
      // e-mails normalizados em minúsculas).
      if (tracked.suppliers.length) {
        await pool.query('DELETE FROM entries WHERE supplier_id = ANY($1)', [tracked.suppliers]);
      }
      await pool.query(
        `DELETE FROM entries WHERE user_id IN (SELECT id FROM users WHERE LOWER(email) LIKE $1)`,
        ['%__test__%']
      );
      if (tracked.files.length) await pool.query('DELETE FROM files WHERE id = ANY($1)', [tracked.files]);
      if (tracked.products.length) {
        await pool.query('DELETE FROM movements WHERE product_id = ANY($1)', [tracked.products]);
        await pool.query('DELETE FROM batches WHERE product_id = ANY($1)', [tracked.products]);
        await pool.query('DELETE FROM products WHERE id = ANY($1)', [tracked.products]);
      }
      if (tracked.categories.length) await pool.query('DELETE FROM categories WHERE id = ANY($1)', [tracked.categories]);
      if (tracked.manufacturers.length) await pool.query('DELETE FROM manufacturers WHERE id = ANY($1)', [tracked.manufacturers]);
      if (tracked.suppliers.length) await pool.query('DELETE FROM suppliers WHERE id = ANY($1)', [tracked.suppliers]);
      for (const id of tracked.users) await deleteDbUser(id);
      await deleteUsersLike('__test__');
      await purgeTestResidue();
    } catch (err) {
      console.error('[CEET-TEST] Limpeza multi-computador:', err);
    }
    await closeDb();
  });

  test('Ambiente: servidor A (porta 3000) responde health', async () => {
    const res = await api(baseA, '/api/v1/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
  });

  test('Ambiente: servidor B (porta 3100) responde health', async () => {
    const res = await api(baseB, '/api/v1/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
  });

  test('Sincronia: MESMO usuário autentica em A e B via Neon', async () => {
    const la = await login(baseA, admin.email, admin.password);
    const lb = await login(baseB, admin.email, admin.password);
    assert.equal(la.user.id, lb.user.id);
    assert.equal(la.user.email, admin.email);
  });

  test('Sincronia: categoria criada em A é visível em B', async () => {
    const name = uniq('Categoria-Multi');
    const createRes = await api(baseA, '/api/v1/categories', {
      method: 'POST',
      token: tokenA,
      body: { name },
    });
    assert.equal(createRes.status, 201);
    const catId = createRes.json.data.id;
    tracked.categories.push(catId);

    const listB = await api(baseB, '/api/v1/categories', { token: tokenB });
    assert.equal(listB.status, 200);
    assert.ok(listB.json.data.some((c: any) => c.id === catId && c.name === name));
  });

  test('Sincronia: apoio de cadastros (fabricante/fornecedor/unit) disponíveis em B', async () => {
    const man = await api(baseA, '/api/v1/manufacturers', { method: 'POST', token: tokenA, body: { name: uniq('Fab') } });
    const sup = await api(baseA, '/api/v1/suppliers', { method: 'POST', token: tokenA, body: { corporate_name: uniq('Fornecedor'), cnpj: uniqueCnpj() } });
    assert.equal(man.status, 201);
    assert.equal(sup.status, 201);
    const manId = man.json.data.id;
    const supId = sup.json.data.id;
    tracked.manufacturers.push(manId);
    tracked.suppliers.push(supId);

    const unitsB = await api(baseB, '/api/v1/units', { token: tokenB });
    assert.equal(unitsB.status, 200);
    assert.ok(unitsB.json.data.length > 0);

    const mansB = await api(baseB, '/api/v1/manufacturers', { token: tokenB });
    assert.ok(mansB.json.data.some((m: any) => m.id === manId));
  });

  test('Sincronia: produto criado em A é visível em B', async () => {
    const mans = await api(baseA, '/api/v1/manufacturers', { method: 'POST', token: tokenA, body: { name: uniq('FabP') } });
    const sups = await api(baseA, '/api/v1/suppliers', { method: 'POST', token: tokenA, body: { corporate_name: uniq('FornP'), cnpj: uniqueCnpj() } });
    const manId = mans.json.data.id;
    const supId = sups.json.data.id;
    tracked.manufacturers.push(manId);
    tracked.suppliers.push(supId);

    const units = await api(baseA, '/api/v1/units', { token: tokenA });
    const unitId = units.json.data[0].id;
    const code = uniq('P').toUpperCase();
    const createRes = await api(baseA, '/api/v1/products', {
      method: 'POST',
      token: tokenA,
      body: {
        code,
        name: uniq('Produto-Multi'),
        category_id: tracked.categories[0],
        manufacturer_id: manId,
        supplier_id: supId,
        unit_id: unitId,
        minimum_stock: 3,
        current_stock: 0,
      },
    });
    assert.equal(createRes.status, 201);
    const prodId = createRes.json.data.id;
    tracked.products.push(prodId);

    const listB = await api(baseB, `/api/v1/products/${prodId}`, { token: tokenB });
    assert.equal(listB.status, 200);
    assert.equal(listB.json.data.code, code);
  });

  test('Sincronia: entrada de estoque em A reflete saldo em B', async () => {
    const prodId = tracked.products[tracked.products.length - 1];
    const entry = await api(baseA, '/api/v1/stock/entries', {
      method: 'POST',
      token: tokenA,
      body: {
        supplier_id: tracked.suppliers[tracked.suppliers.length - 1],
        invoice_number: `NF-${uniq('M')}`,
        items: [{ product_id: prodId, quantity: 40, batch_number: `L-${uniq('M')}` }],
      },
    });
    assert.equal(entry.status, 201);

    const inB = await api(baseB, `/api/v1/products/${prodId}`, { token: tokenB });
    assert.equal(inB.json.data.current_stock, 40);

    const movesB = await api(baseB, '/api/v1/stock/movements', { token: tokenB });
    assert.ok(movesB.json.data.some((m: any) => m.product_id === prodId && m.movement_type === 'ENTRADA'));
  });

  test('Sincronia: alteração de produto feita em B aparece em A', async () => {
    const prodId = tracked.products[tracked.products.length - 1];
    const newName = uniq('Nome-Atualizado');
    const upd = await api(baseB, `/api/v1/products/${prodId}`, {
      method: 'PUT',
      token: tokenB,
      body: { minimum_stock: 7 },
    });
    assert.equal(upd.status, 200);

    const inA = await api(baseA, `/api/v1/products/${prodId}`, { token: tokenA });
    assert.equal(inA.json.data.minimum_stock, 7);
    assert.ok(inA.json.data.name);
  });

  test('Sincronia: arquivo enviado em A aparece na lista em B', async () => {
    const up = await api(baseA, '/api/v1/files', {
      method: 'POST',
      token: tokenA,
      body: { fileName: `${uniq('multi')}.pdf`, fileType: 'application/pdf', base64: Buffer.from('pdf-multi').toString('base64') },
    });
    assert.equal(up.status, 200);
    const fileId = Number(up.json.data.url.split('/').pop());
    tracked.files.push(fileId);

    const listB = await api(baseB, '/api/v1/files', { token: tokenB });
    assert.equal(listB.status, 200);
    assert.ok(listB.json.data.some((f: any) => Number(f.id) === fileId));
  });

  test('Sincronia: arquivo excluído em B sumiu em A', async () => {
    const fileId = tracked.files[tracked.files.length - 1];
    const del = await api(baseB, `/api/v1/files/${fileId}`, { method: 'DELETE', token: tokenB });
    assert.equal(del.status, 200);

    const inA = await fetch(`${baseA}/api/v1/files/${fileId}`, { headers: { Authorization: `Bearer ${tokenA}` } });
    assert.equal(inA.status, 404);
    const idx = tracked.files.indexOf(fileId);
    if (idx >= 0) tracked.files.splice(idx, 1);
  });

  test('Sincronia: usuário criado em B é listado em A', async () => {
    const email = `${uniq('usuariob')}@ceet.test`;
    const created = await api(baseB, '/api/v1/users', {
      method: 'POST',
      token: tokenB,
      body: { name: 'Usuário criado na Máquina B', email, role: 'ESTAGIARIO', temporary_password: 'Temp#123' },
    });
    assert.equal(created.status, 201);
    tracked.users.push(created.json.data.id);

    const listA = await api(baseA, '/api/v1/users', { token: tokenA });
    assert.equal(listA.status, 200);
    // A API normaliza e-mails para minúsculas ao cadastrar (compare sem case).
    assert.ok(listA.json.data.some((u: any) => u.email.toLowerCase() === email.toLowerCase()));
  });
});