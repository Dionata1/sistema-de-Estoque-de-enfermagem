/**
 * CEET Estoque de Enfermagem - Suite Específica (15 testes nomeados por requisitos).
 * Cobrem os pontos críticos da migração: autenticação própria (bcrypt/JWT), LGPD,
 * RBAC, arquivos em PostgreSQL (bytea) e backup/restore.
 */

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import {
  api,
  closeDb,
  createProductFixture,
  deleteDbUser,
  deleteProductFixture,
  deleteUsersLike,
  getApp,
  insertUser,
  login,
  markAuditBaseline,
  purgeAllTestResidue,
  purgeTestResidue,
  uniq,
} from './helpers';
import { getPool } from '../db/index';

describe('CEET Específico (15 requisitos)', () => {
  let app: any;
  let httpServer: Server;
  let base = '';
  let admin: { id: number; email: string; password: string };
  let adminToken = '';

  const tracked = { users: [] as number[], products: [] as number[], files: [] as number[] };

  before(async () => {
    app = await getApp();
    httpServer = app.listen(0);
    const addr = httpServer.address();
    base = `http://127.0.0.1:${(addr as any).port}`;
    // Limpa resíduo de runs interrompidos (qualquer prefixo __TEST__).
    await purgeAllTestResidue();
    await markAuditBaseline();
    admin = await insertUser({ email: `${uniq('admin')}@ceet.test`, role: 'ADMIN', password: 'Admin#Pass123!' });
    adminToken = (await login(base, admin.email, admin.password)).token;
  });

  after(async () => {
    const pool = getPool();
    try {
      if (httpServer) httpServer.close();
    } catch {}
    try {
      if (tracked.files.length) await pool.query('DELETE FROM files WHERE id = ANY($1)', [tracked.files]);
      if (tracked.products.length) await pool.query('DELETE FROM products WHERE id = ANY($1)', [tracked.products]);
      for (const id of tracked.users) await deleteDbUser(id);
      await deleteUsersLike('__test__');
      await purgeTestResidue();
    } catch (err) {
      console.error('[CEET-TEST] Limpeza específica:', err);
    }
    await closeDb();
  });

  test('S3-AUTH: credenciais próprias (bcrypt) geram JWT e login devolve user sanitizado', async () => {
    const res = await api(base, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: admin.email, password: admin.password },
    });
    assert.equal(res.status, 200);
    assert.ok(res.json.data.accessToken, 'deveria retornar JWT');
    assert.equal(res.json.data.user.email, admin.email);
    assert.equal(res.json.data.user.password, undefined);
  });

  test('S3-AUTH: usuário legado sem senha própria não autentica', async () => {
    const legacy = await insertUser({ email: `${uniq('legacy')}@ceet.test`, withPassword: false });
    tracked.users.push(legacy.id);
    const res = await api(base, '/api/v1/auth/login', {
      method: 'POST',
      body: { email: legacy.email, password: 'QualquerSenha#1' },
    });
    assert.equal(res.status, 401);
    assert.ok(!res.json.success);
  });

  test('S3-LGPD: respostas da API nunca expõem campos sensíveis', async () => {
    const created = await api(base, '/api/v1/users', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Sem Vazar Senha', email: `${uniq('lgpd')}@ceet.test`, role: 'ESTOQUE', temporary_password: 'Temp#123' },
    });
    assert.equal(created.status, 201);
    tracked.users.push(created.json.data.id);
    const str = JSON.stringify(created.json);
    assert.ok(!str.includes('"password"'), 'resposta não pode conter password');
    assert.ok(!str.includes('"temporary_password"'), 'resposta não pode conter temporary_password');

    const me = await api(base, '/api/v1/auth/me', { token: adminToken });
    const meStr = JSON.stringify(me.json);
    assert.ok(!meStr.includes('"firebase_uid"'));
    assert.ok(!meStr.includes('"password"'));
    assert.ok(!meStr.includes('"temporary_password"'));
  });

  test('S3-AUTH: rota protegida sem JWT devolve 401', async () => {
    const res = await api(base, '/api/v1/products');
    assert.equal(res.status, 401);
    assert.equal(res.json.code, 'UNAUTHORIZED');
  });

  test('S3-AUTH: JWT inválido devolve 401', async () => {
    const res = await api(base, '/api/v1/products', { token: 'eyJhbGciOiJIUzI1NiJ9.invalido' });
    assert.equal(res.status, 401);
  });

  test('S3-RBAC: não-ADMIN recebe 403 em /users', async () => {
    const user = await insertUser({ email: `${uniq('rbac')}@ceet.test`, role: 'ESTOQUE', password: 'Estoque#123' });
    tracked.users.push(user.id);
    const token = (await login(base, user.email, user.password)).token;
    const res = await api(base, '/api/v1/users', { token });
    assert.equal(res.status, 403);
    assert.equal(res.json.code, 'FORBIDDEN');
  });

  test('FILES: GET /files/:id sem token devolve 401', async () => {
    const res = await fetch(`${base}/api/v1/files/1`);
    assert.equal(res.status, 401);
  });

  test('FILES: upload de tipo proibido devolve 400', async () => {
    const res = await api(base, '/api/v1/files', {
      method: 'POST',
      token: adminToken,
      body: { fileName: 'malware.exe', fileType: 'application/x-msdownload', base64: 'aGVsbG8=' },
    });
    assert.equal(res.status, 400);
  });

  test('FILES: upload maior que 10MB devolve 400', async () => {
    const big = Buffer.alloc(10 * 1024 * 1024 + 1, 7);
    const res = await api(base, '/api/v1/files', {
      method: 'POST',
      token: adminToken,
      body: { fileName: 'grande.png', fileType: 'image/png', base64: big.toString('base64') },
    });
    assert.equal(res.status, 400);
  });

  test('FILES-RBAC: usuário não-proprietário não lê arquivo alheio (403)', async () => {
    const buff = Buffer.from('conteudo-protegido');
    const up = await api(base, '/api/v1/files', {
      method: 'POST',
      token: adminToken,
      body: { fileName: `${uniq('segredo')}.txt`, fileType: 'text/plain', base64: buff.toString('base64') },
    });
    assert.equal(up.status, 200);
    const fileId = Number(up.json.data.url.split('/').pop());
    tracked.files.push(fileId);

    const other = await insertUser({ email: `${uniq('other')}@ceet.test`, role: 'PROFESSOR', password: 'Prof#1234' });
    tracked.users.push(other.id);
    const otherToken = (await login(base, other.email, other.password)).token;

    const read = await fetch(`${base}/api/v1/files/${fileId}`, { headers: { Authorization: `Bearer ${otherToken}` } });
    assert.equal(read.status, 403);

    const del = await api(base, `/api/v1/files/${fileId}`, { method: 'DELETE', token: otherToken });
    assert.equal(del.status, 403);
  });

  test('FILES: ADMIN baixa arquivo com Content-Type correto', async () => {
    const payload = 'relatorio PDF de teste';
    const up = await api(base, '/api/v1/files', {
      method: 'POST',
      token: adminToken,
      body: { fileName: `${uniq('doc')}.pdf`, fileType: 'application/pdf', base64: Buffer.from(payload).toString('base64') },
    });
    assert.equal(up.status, 200);
    const fileId = Number(up.json.data.url.split('/').pop());
    tracked.files.push(fileId);

    const res = await fetch(`${base}/api/v1/files/${fileId}`, { headers: { Authorization: `Bearer ${adminToken}` } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /application\/pdf/);
    const text = await res.text();
    assert.equal(text, payload);
  });

  test('USERS: POST /users exige senha temporária explícita (400 sem)', async () => {
    const res = await api(base, '/api/v1/users', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Sem Temp', email: `${uniq('notemp')}@ceet.test`, role: 'ESTOQUE' },
    });
    assert.equal(res.status, 400);
    assert.match(res.json.message, /senha temporária/i);
  });

  test('USERS: reset-password exige nova senha (400 sem)', async () => {
    const target = await insertUser({ email: `${uniq('target')}@ceet.test`, role: 'ESTOQUE' });
    tracked.users.push(target.id);
    const res = await api(base, `/api/v1/users/${target.id}/reset-password`, {
      method: 'POST',
      token: adminToken,
      body: {},
    });
    assert.equal(res.status, 400);
  });

  test('BACKUP: export inclui metadados dos arquivos (sem binario) e dados', async () => {
    // Contrato atual do export (metadata-only por limites de payload/serverless,
    // ver server.ts): `files` traz id/name/mime_type/size SEM `content_base64`.
    const fileName = `${uniq('backup')}.png`;
    const up = await api(base, '/api/v1/files', {
      method: 'POST',
      token: adminToken,
      body: { fileName, fileType: 'image/png', base64: Buffer.from('img').toString('base64') },
    });
    assert.equal(up.status, 200);
    const fileId = Number(up.json.data.url.split('/').pop());
    tracked.files.push(fileId);

    // Cria o próprio catálogo temporário: o export não pode depender de produtos
    // que já existam no banco.
    const fixture = await createProductFixture({ tag: uniq('Backup') });
    let exportRes: Awaited<ReturnType<typeof api>>;
    try {
      exportRes = await api(base, '/api/v1/backup/export', { token: adminToken });
      assert.equal(exportRes.status, 200);
      const data = exportRes.json;
      assert.ok(Array.isArray(data.files));
      const meta = data.files.find((f: any) => Number(f.id) === fileId);
      assert.ok(meta, 'export deve listar o arquivo enviado');
      assert.equal(meta.name, fileName);
      assert.equal(meta.mime_type, 'image/png');
      assert.ok(typeof meta.size === 'number', 'metadados devem trazer o tamanho');
      assert.equal(meta.content_base64, undefined, 'export e metadata-only: sem content_base64');
      assert.ok(typeof data.warning === 'string' && data.warning.length > 0, 'export deve avisar sobre a ausencia do binario');
      assert.ok(Array.isArray(data.database?.users));
      assert.ok(data.database?.users?.length > 0);
      assert.ok(
        data.database?.products?.some((p: any) => Number(p.id) === fixture.productId),
        'export deve conter o produto criado pelo próprio teste'
      );
    } finally {
      await deleteProductFixture(fixture);
    }
  });

  test('BACKUP: restore (round-trip) preserva dados - executado por último', async () => {
    // Cria catálogo temporário próprio, exporta, restaura e valida o round-trip.
    // Nada aqui depende de dados prévios do banco.
    // Nota: como o export e metadata-only, o restore RECRIA usuarios/produtos
    // mas IGNORA os anexos sem content_base64 (server.ts: pula entradas sem
    // binario apos deleteAllFiles). Backup binario completo = pg_dump/branch.
    const fixture = await createProductFixture({ tag: uniq('Restore') });
    try {
      const exportRes = await api(base, '/api/v1/backup/export', { token: adminToken });
      assert.equal(exportRes.status, 200);
      const snapshot = exportRes.json;

      const usersBefore = snapshot.database.users.length;
      const productsBefore = snapshot.database.products.length;
      assert.ok(productsBefore > 0, 'o snapshot deve conter o produto criado pelo teste');
      assert.ok(
        snapshot.database.products.some((p: any) => Number(p.id) === fixture.productId),
        'snapshot deve conter o produto do teste'
      );

      const restore = await api(base, '/api/v1/backup/restore', {
        method: 'POST',
        token: adminToken,
        body: { database: { ...snapshot.database, files: snapshot.files } },
      });
      assert.equal(restore.status, 200, JSON.stringify(restore.json));

      const afterRes = await api(base, '/api/v1/users', { token: adminToken });
      assert.equal(afterRes.status, 200);
      assert.equal(afterRes.json.data.length, usersBefore, 'usuários preservados após restore');
      const prods = await api(base, '/api/v1/products', { token: adminToken });
      assert.equal(prods.json.data.length, productsBefore, 'produtos preservados após restore');
      assert.ok(prods.json.data.some((p: any) => Number(p.id) === fixture.productId), 'produto do teste sobrevive ao restore');

      // admin ainda autentica após o restore
      const relogin = await login(base, admin.email, admin.password);
      assert.ok(relogin.token);
    } finally {
      await deleteProductFixture(fixture);
    }
  });
});