/**
 * CEET Fase 5 Grupo 5 — undefined não pode impedir limpeza de coluna (NULL real).
 *
 * Roda sob a proteção da Fase 4 (CEET_ALLOW_DB_TESTS + CEET_TEST_DATABASE_URL).
 * NÃO executar contra o Neon de produção sem autorização.
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import {
  getApp, api, login, insertUser, createProductFixture, deleteProductFixture,
  purgeTestResidue, purgeAllTestResidue, markAuditBaseline, uniq, closeDb,
} from './helpers';
import { getPool } from '../db/index';

describe('CEET Integridade NULL (limpeza de colunas)', () => {
  let app: any;
  let httpServer: Server;
  let base = '';
  let admin: any;
  let adminToken = '';

  before(async () => {
    app = await getApp();
    httpServer = app.listen(0);
    base = `http://127.0.0.1:${(httpServer.address() as any).port}`;
    await purgeAllTestResidue();
    await markAuditBaseline();
    admin = await insertUser({ email: `${uniq('nulladmin')}@ceet.test`, role: 'ADMIN', password: 'Admin#Pass123!' });
    adminToken = (await login(base, admin.email, admin.password)).token;
  });

  after(async () => {
    try { await purgeTestResidue(); } catch {}
    try { httpServer.close(); } catch {}
    await closeDb();
  });

  test('telefone do usuário: define -> limpa (NULL) -> ausente preserva', async () => {
    const pool = getPool();
    const email = `${uniq('nullphone')}@ceet.test`;
    const cr = await api(base, '/api/v1/users', {
      method: 'POST', token: adminToken,
      body: { name: 'Null Phone', email, role: 'ESTOQUE', temporary_password: 'Temp#1234!' },
    });
    assert.equal(cr.status, 201, `criar: ${cr.text}`);
    const id = Number(cr.json.data.id);

    const s1 = await api(base, `/api/v1/users/${id}`, { method: 'PUT', token: adminToken, body: { phone: '(28) 99999-0001' } });
    assert.equal(s1.status, 200, `definir: ${s1.text}`);
    let row = await pool.query('SELECT phone FROM users WHERE id = $1', [id]);
    assert.equal(row.rows[0].phone, '(28) 99999-0001');

    const s2 = await api(base, `/api/v1/users/${id}`, { method: 'PUT', token: adminToken, body: { phone: '' } });
    assert.equal(s2.status, 200, `limpar: ${s2.text}`);
    row = await pool.query('SELECT phone FROM users WHERE id = $1', [id]);
    assert.equal(row.rows[0].phone, null, 'limpeza explícita precisa gravar NULL, não manter o valor');

    const s3 = await api(base, `/api/v1/users/${id}`, { method: 'PUT', token: adminToken, body: { department: 'Lab' } });
    assert.equal(s3.status, 200, `outro campo: ${s3.text}`);
    row = await pool.query('SELECT phone, department FROM users WHERE id = $1', [id]);
    assert.equal(row.rows[0].phone, null, 'campo ausente precisa preservar o NULL');
    assert.equal(row.rows[0].department, 'Lab');
  });

  test('barcode do produto: define -> limpa (NULL) -> ausente preserva', async () => {
    const pool = getPool();
    const fx = await createProductFixture({ tag: uniq('NullBc') });
    try {
      const s1 = await api(base, `/api/v1/products/${fx.productId}`, { method: 'PUT', token: adminToken, body: { barcode: '7890000000011' } });
      assert.equal(s1.status, 200, `definir: ${s1.text}`);
      let row = await pool.query('SELECT barcode FROM products WHERE id = $1', [fx.productId]);
      assert.equal(row.rows[0].barcode, '7890000000011');

      const s2 = await api(base, `/api/v1/products/${fx.productId}`, { method: 'PUT', token: adminToken, body: { barcode: '' } });
      assert.equal(s2.status, 200, `limpar: ${s2.text}`);
      row = await pool.query('SELECT barcode FROM products WHERE id = $1', [fx.productId]);
      assert.equal(row.rows[0].barcode, null, 'limpeza explícita precisa gravar NULL');

      const s3 = await api(base, `/api/v1/products/${fx.productId}`, { method: 'PUT', token: adminToken, body: { minimum_stock: 7 } });
      assert.equal(s3.status, 200, `outro campo: ${s3.text}`);
      row = await pool.query('SELECT barcode FROM products WHERE id = $1', [fx.productId]);
      assert.equal(row.rows[0].barcode, null, 'campo ausente precisa preservar o NULL');
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('reset-password limpa locked_until (NULL) e zera falhas', async () => {
    const pool = getPool();
    const email = `${uniq('nulllock')}@ceet.test`;
    const cr = await api(base, '/api/v1/users', {
      method: 'POST', token: adminToken,
      body: { name: 'Null Lock', email, role: 'ESTOQUE', temporary_password: 'Temp#1234!' },
    });
    const id = Number(cr.json.data.id);
    await pool.query(`UPDATE users SET failed_attempts = 4, locked_until = $2 WHERE id = $1`, [id, new Date(Date.now() + 600_000).toISOString()]);

    const r = await api(base, `/api/v1/users/${id}/reset-password`, { method: 'POST', token: adminToken, body: { newPassword: 'Reset#1234!' } });
    assert.equal(r.status, 200, `reset: ${r.text}`);
    const row = await pool.query('SELECT locked_until, failed_attempts, must_change_password FROM users WHERE id = $1', [id]);
    assert.equal(row.rows[0].locked_until, null, 'reset precisa limpar o bloqueio com NULL');
    assert.equal(Number(row.rows[0].failed_attempts), 0);
    assert.equal(row.rows[0].must_change_password, true);
  });

  test('change-password limpa temporary_password (NULL)', async () => {
    const pool = getPool();
    const email = `${uniq('nulltemp')}@ceet.test`;
    const temp = 'Temp#1234!';
    const cr = await api(base, '/api/v1/users', {
      method: 'POST', token: adminToken,
      body: { name: 'Null Temp', email, role: 'ESTOQUE', temporary_password: temp },
    });
    assert.equal(cr.status, 201, `criar: ${cr.text}`);
    const userId = Number(cr.json.data.id);
    const t = (await login(base, email, temp)).token;
    const ch = await api(base, '/api/v1/auth/change-password', {
      method: 'POST', token: t, body: { currentPassword: temp, newPassword: 'Nova#Forte123!' },
    });
    assert.equal(ch.status, 200, `troca: ${ch.text}`);
    const row = await pool.query('SELECT temporary_password, must_change_password FROM users WHERE id = $1', [userId]);
    assert.equal(row.rows[0].temporary_password, null, 'temporária precisa ser NULL após a troca');
    assert.equal(row.rows[0].must_change_password, false);
  });
});
