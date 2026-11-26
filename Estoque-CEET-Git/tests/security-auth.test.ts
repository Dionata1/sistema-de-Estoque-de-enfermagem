/**
 * CEET Fase 5 — Segurança de autenticação e autorização (G1 lockout/rate-limit, G2 RBAC).
 *
 * Roda sob a proteção da Fase 4 (CEET_ALLOW_DB_TESTS + CEET_TEST_DATABASE_URL).
 * NÃO executar contra o Neon de produção sem autorização.
 */
import { describe, test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import {
  getApp, api, login, insertUser, resetRateLimits,
  purgeTestResidue, purgeAllTestResidue, markAuditBaseline, uniq, closeDb,
} from './helpers';
import { getPool } from '../db/index';

describe('CEET Segurança Auth (lockout, rate-limit, authorize)', () => {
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
    await resetRateLimits();
    admin = await insertUser({ email: `${uniq('secadmin')}@ceet.test`, role: 'ADMIN', password: 'Admin#Pass123!' });
    adminToken = (await login(base, admin.email, admin.password)).token;
  });

  after(async () => {
    try { await purgeTestResidue(); } catch {}
    try { httpServer.close(); } catch {}
    await closeDb();
  });

  // Isolamento do rate-limit por IP: o teste de rajada (429) consome de
  // proposito quase todo o teto de 100/min do ambiente de teste. Sem este
  // reset, os logins dos testes seguintes cairiam em 429 e falhariam por
  // contaminacao — nao pelo comportamento testado.
  afterEach(async () => {
    await resetRateLimits();
  });

  // ---------------------------------------------------------------- G1: lockout
  test('login normal devolve 200 com accessToken', async () => {
    const u = await insertUser({ email: `${uniq('secok')}@ceet.test`, role: 'ESTOQUE', password: 'Ok#Pass123!' });
    const l = await login(base, u.email, u.password);
    assert.ok(l.token);
  });

  test('senha incorreta devolve 401 com tentativas restantes (nunca negativo)', async () => {
    const u = await insertUser({ email: `${uniq('sec401')}@ceet.test`, role: 'ESTOQUE', password: 'Ok#Pass123!' });
    const r = await api(base, '/api/v1/auth/login', { method: 'POST', body: { email: u.email, password: 'Errada#999!' } });
    assert.equal(r.status, 401);
    assert.match(r.json.message, /Restam [1-4] tentativas/);
  });

  test('5ª falha bloqueia com 403 ACCOUNT_LOCKED', async () => {
    const u = await insertUser({ email: `${uniq('seclock')}@ceet.test`, role: 'ESTOQUE', password: 'Ok#Pass123!' });
    for (let i = 0; i < 4; i++) {
      const r = await api(base, '/api/v1/auth/login', { method: 'POST', body: { email: u.email, password: 'Errada#999!' } });
      assert.equal(r.status, 401);
    }
    const r5 = await api(base, '/api/v1/auth/login', { method: 'POST', body: { email: u.email, password: 'Errada#999!' } });
    assert.equal(r5.status, 403, `esperava 403, veio ${r5.status}: ${r5.text}`);
    assert.equal(r5.json.code, 'ACCOUNT_LOCKED');
  });

  test('conta bloqueada recusa até a senha correta (403)', async () => {
    const u = await insertUser({ email: `${uniq('seclocked')}@ceet.test`, role: 'ESTOQUE', password: 'Ok#Pass123!' });
    for (let i = 0; i < 5; i++) {
      await api(base, '/api/v1/auth/login', { method: 'POST', body: { email: u.email, password: 'Errada#999!' } });
    }
    const r = await api(base, '/api/v1/auth/login', { method: 'POST', body: { email: u.email, password: u.password } });
    assert.equal(r.status, 403);
    assert.ok(['ACCOUNT_LOCKED', 'ACCOUNT_INACTIVE'].includes(r.json.code), `código: ${r.json.code}`);
  });

  test('tentativas concorrentes não perdem o bloqueio (contador atômico)', async () => {
    const u = await insertUser({ email: `${uniq('secrace')}@ceet.test`, role: 'ESTOQUE', password: 'Ok#Pass123!' });
    await Promise.all(
      Array.from({ length: 8 }, () =>
        api(base, '/api/v1/auth/login', { method: 'POST', body: { email: u.email, password: 'Errada#999!' } })
      )
    );
    const pool = getPool();
    const row = await pool.query('SELECT failed_attempts FROM users WHERE id = $1', [u.id]);
    assert.equal(Number(row.rows[0].failed_attempts), 8, 'as 8 falhas simultâneas precisam somar 8 no banco');
    const r = await api(base, '/api/v1/auth/login', { method: 'POST', body: { email: u.email, password: u.password } });
    assert.equal(r.status, 403, 'conta precisa estar bloqueada após a rajada');
  });

  test('bloqueio expirado libera sozinho (desbloqueio automático)', async () => {
    const u = await insertUser({ email: `${uniq('secunlock')}@ceet.test`, role: 'ESTOQUE', password: 'Ok#Pass123!' });
    const pool = getPool();
    await pool.query(
      `UPDATE users SET status = 'Bloqueado', failed_attempts = 5, locked_until = $2 WHERE id = $1`,
      [u.id, new Date(Date.now() - 60_000).toISOString()]
    );
    const r = await api(base, '/api/v1/auth/login', { method: 'POST', body: { email: u.email, password: u.password } });
    assert.equal(r.status, 200, `expirado deveria liberar, veio ${r.status}: ${r.text}`);
  });

  test('rajada por IP devolve 429 RATE_LIMITED', async () => {
    let saw429 = false;
    for (let i = 0; i < 105; i++) {
      const r = await api(base, '/api/v1/auth/login', {
        method: 'POST',
        body: { email: `${uniq('ghost')}@ceet.test`, password: 'x' },
      });
      if (r.status === 429) {
        saw429 = true;
        assert.equal(r.json.code, 'RATE_LIMITED');
        break;
      }
    }
    assert.ok(saw429, 'rajada de 105 logins deveria atingir o rate-limit');
  });

  // ------------------------------------------------------- G2: authorize (regressão Fase 4)
  test('ESTAGIARIO POST /categories -> 403; ESTOQUE -> 201', async () => {
    const s = await insertUser({ email: `${uniq('secrestag')}@ceet.test`, role: 'ESTAGIARIO', password: 'Estag#Pass123!' });
    const e = await insertUser({ email: `${uniq('secrest')}@ceet.test`, role: 'ESTOQUE', password: 'Est#Pass123!' });
    const st = (await login(base, s.email, s.password)).token;
    const et = (await login(base, e.email, e.password)).token;
    const r1 = await api(base, '/api/v1/categories', { method: 'POST', token: st, body: { name: uniq('CatSec') } });
    assert.equal(r1.status, 403, `esperava 403, veio ${r1.status}: ${r1.text}`);
    const r2 = await api(base, '/api/v1/categories', { method: 'POST', token: et, body: { name: uniq('CatSec') } });
    assert.equal(r2.status, 201, `esperava 201, veio ${r2.status}: ${r2.text}`);
  });

  test('PROFESSOR DELETE /products -> 403 (só ADMIN/ESTOQUE)', async () => {
    const p = await insertUser({ email: `${uniq('secprof')}@ceet.test`, role: 'PROFESSOR', password: 'Prof#Pass123!' });
    const pt = (await login(base, p.email, p.password)).token;
    const r = await api(base, '/api/v1/products/99999999', { method: 'DELETE', token: pt });
    // 403 por papel (se o produto existisse, cairia aqui antes do 404).
    // Como o id não existe e o authorize roda antes, o esperado é 403.
    assert.equal(r.status, 403, `esperava 403, veio ${r.status}: ${r.text}`);
  });

  // ------------------------------------------------------- G2: revogação JWT
  test('token válido acessa /auth/me (200)', async () => {
    const r = await api(base, '/api/v1/auth/me', { token: adminToken });
    assert.equal(r.status, 200);
    assert.equal(Number(r.json.data.id), admin.id);
  });

  test('token expirado devolve 401 TOKEN_EXPIRED', async () => {
    const jwt = await import('jsonwebtoken');
    const secret = process.env.JWT_SECRET as string;
    const expired = jwt.default.sign(
      { id: admin.id, role: 'ADMIN', exp: Math.floor(Date.now() / 1000) - 10 },
      secret
    );
    const r = await api(base, '/api/v1/auth/me', { token: expired });
    assert.equal(r.status, 401);
    assert.equal(r.json.code, 'TOKEN_EXPIRED');
  });

  test('logout revoga: token passa a 401 TOKEN_REVOKED em qualquer rota', async () => {
    const u = await insertUser({ email: `${uniq('secrev')}@ceet.test`, role: 'ESTOQUE', password: 'Ok#Pass123!' });
    const t = (await login(base, u.email, u.password)).token;
    const me1 = await api(base, '/api/v1/auth/me', { token: t });
    assert.equal(me1.status, 200, 'antes do logout precisa valer');
    const out = await api(base, '/api/v1/auth/logout', { method: 'POST', token: t });
    assert.equal(out.status, 200, `logout: ${out.text}`);
    const me2 = await api(base, '/api/v1/auth/me', { token: t });
    assert.equal(me2.status, 401, `depois do logout esperava 401, veio ${me2.status}`);
    assert.equal(me2.json.code, 'TOKEN_REVOKED');
    const other = await api(base, '/api/v1/locations', { token: t });
    assert.equal(other.status, 401, 'revogação precisa valer em qualquer rota protegida');
    assert.equal(other.json.code, 'TOKEN_REVOKED');
  });

  // ------------------------------------------------------- G3: must_change server-side
  test('must_change_password bloqueia API normal (403) e libera após a troca', async () => {
    const email = `${uniq('secmust')}@ceet.test`;
    const temp = 'Temp#1234!';
    const created = await api(base, '/api/v1/users', {
      method: 'POST', token: adminToken,
      body: { name: 'Troca Obrigatoria', email, role: 'ESTOQUE', temporary_password: temp },
    });
    assert.equal(created.status, 201, `criar usuário: ${created.text}`);

    const l1 = await api(base, '/api/v1/auth/login', { method: 'POST', body: { email, password: temp } });
    assert.equal(l1.status, 200);
    assert.equal(l1.json.must_change_password, true);
    const t1 = l1.json.data.accessToken;

    const blocked = await api(base, '/api/v1/products', { token: t1 });
    assert.equal(blocked.status, 403, `API normal deveria bloquear, veio ${blocked.status}`);
    assert.equal(blocked.json.code, 'PASSWORD_CHANGE_REQUIRED');

    const me = await api(base, '/api/v1/auth/me', { token: t1 });
    assert.equal(me.status, 200, 'identidade mínima (/auth/me) precisa continuar acessível');

    const weak = await api(base, '/api/v1/auth/change-password', {
      method: 'POST', token: t1, body: { currentPassword: temp, newPassword: 'fraca' },
    });
    assert.equal(weak.status, 400, 'senha fraca precisa ser recusada');

    const ch = await api(base, '/api/v1/auth/change-password', {
      method: 'POST', token: t1, body: { currentPassword: temp, newPassword: 'Nova#Forte123!' },
    });
    assert.equal(ch.status, 200, `troca: ${ch.text}`);

    const after = await api(base, '/api/v1/products', { token: t1 });
    assert.equal(after.status, 200, `após a troca deveria liberar, veio ${after.status}`);

    const l2 = await api(base, '/api/v1/auth/login', { method: 'POST', body: { email, password: 'Nova#Forte123!' } });
    assert.equal(l2.status, 200);
    assert.ok(!l2.json.must_change_password, 'novo login não pode exigir troca');
  });

  // ------------------------------------------------------- G4: integridade do save
  test('PUTs concorrentes na mesma aula: sem estado parcial nem duplicada', async () => {
    const cg = await api(base, '/api/v1/class-groups', {
      method: 'POST', token: adminToken,
      body: { name: uniq('TurmaG4'), course: 'Enfermagem', year: 2026, shift: 'Matutino' },
    });
    assert.equal(cg.status, 201, `turma: ${cg.text}`);
    const classId = Number(cg.json.data.id);
    const locs = await api(base, '/api/v1/locations', { token: adminToken });
    const locationId = Number(locs.json.data[0].id);
    const titleBase = uniq('AulaG4');
    const cr = await api(base, '/api/v1/lessons', {
      method: 'POST', token: adminToken,
      body: { title: titleBase, subject: 'S', date: '2026-03-02', start_time: '08:00', end_time: '11:30', status: 'PLANEJADA', items: [], class_id: classId, location_id: locationId, teacher_id: admin.id },
    });
    assert.equal(cr.status, 201, `aula: ${cr.text}`);
    const lessonId = Number(cr.json.data.id);

    const [r1, r2] = await Promise.all([
      api(base, `/api/v1/lessons/${lessonId}`, { method: 'PUT', token: adminToken, body: { title: `${titleBase}-A` } }),
      api(base, `/api/v1/lessons/${lessonId}`, { method: 'PUT', token: adminToken, body: { title: `${titleBase}-B` } }),
    ]);
    assert.equal(r1.status, 200, `PUT A: ${r1.text}`);
    assert.equal(r2.status, 200, `PUT B: ${r2.text}`);

    const pool = getPool();
    const rows = await pool.query('SELECT title FROM lessons WHERE id = $1', [lessonId]);
    assert.equal(rows.rows.length, 1, 'a aula precisa existir exatamente 1 vez');
    assert.ok(
      [`${titleBase}-A`, `${titleBase}-B`].includes(rows.rows[0].title),
      `título final precisa ser um estado completo, veio: ${rows.rows[0].title}`
    );
  });

  // ------------------------------------------------------- G6: middlewares
  test('headers de segurança presentes em health, favicon e API', async () => {
    for (const path of ['/api/v1/health', '/favicon.svg', '/api/v1/auth/me']) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', `${path} sem header`);
    }
  });

  test('JSON malformado devolve 400 (não 500)', async () => {
    const res = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"email": "quebrado",',
    });
    assert.equal(res.status, 400, `esperava 400, veio ${res.status}`);
    const json = await res.json();
    assert.equal(json.code, 'VALIDATION_ERROR');
  });
});
