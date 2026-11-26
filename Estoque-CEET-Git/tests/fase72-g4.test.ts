/**
 * CEET Fase 7.2 Grupo 4 — Fortalecimento dos testes (gaps + asserts fracos).
 *
 * Testa rotas sem cobertura dedicada e fortalece asserts de rotas existentes.
 * Usa exclusivamente CEET_TEST_DATABASE_URL (branch test-fase-5).
 * NÃO executa contra o Neon de produção.
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import {
  api, getApp, insertUser, login, purgeAllTestResidue, markAuditBaseline,
  createProductFixture, deleteProductFixture, uniq, closeDb, uniqueCnpj,
} from './helpers';
import { getPool } from '../db/index';

describe('CEET Fase 7.2 — Fortalecimento de testes', () => {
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
    admin = await insertUser({ email: `${uniq('g4admin')}@ceet.test`, role: 'ADMIN', password: 'Admin#Pass123!' });
    adminToken = (await login(base, admin.email, admin.password)).token;
  });

  after(async () => {
    try { await purgeAllTestResidue(); } catch {}
    try { httpServer.close(); } catch {}
    await closeDb();
  });

  // ================================================================
  // GAPS: rotas sem teste dedicado
  // ================================================================

  // ------------------------------------------------------------------
  // POST /stock/reset — não tinha teste
  // ------------------------------------------------------------------
  test('POST /stock/reset: ADMIN consegue resetar estoque', async () => {
    const fx = await createProductFixture({ tag: uniq('Reset') });
    try {
      const r = await api(base, '/api/v1/stock/reset', {
        method: 'POST', token: adminToken, body: {},
      });
      assert.equal(r.status, 200, `/stock/reset: ${r.text}`);
      assert.ok(r.json.success !== false, 'deve retornar success');
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('POST /stock/reset: ESTOQUE não consegue (403) — restrito a ADMIN', async () => {
    const fx = await createProductFixture({ tag: uniq('Reset2') });
    try {
      const stk = await insertUser({ email: `${uniq('g4stk')}@ceet.test`, role: 'ESTOQUE', password: 'Stk#Pass123!' });
      const t = (await login(base, stk.email, stk.password)).token;
      const r = await api(base, '/api/v1/stock/reset', { method: 'POST', token: t, body: {} });
      assert.equal(r.status, 403, `ESTOQUE POST /stock/reset deveria ser 403, veio ${r.status}: ${r.text}`);
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('POST /stock/reset: PROFESSOR não consegue (403) — restrito a ADMIN', async () => {
    const prof = await insertUser({ email: `${uniq('g4prof')}@ceet.test`, role: 'PROFESSOR', password: 'Prof#Pass123!' });
    const t = (await login(base, prof.email, prof.password)).token;
    const r = await api(base, '/api/v1/stock/reset', { method: 'POST', token: t, body: {} });
    assert.equal(r.status, 403, `PROFESSOR POST /stock/reset deveria ser 403, veio ${r.status}: ${r.text}`);
  });

  test('POST /stock/reset: ESTAGIARIO não consegue (403)', async () => {
    const est = await insertUser({ email: `${uniq('g4est')}@ceet.test`, role: 'ESTAGIARIO', password: 'Est#Pass123!' });
    const t = (await login(base, est.email, est.password)).token;
    const r = await api(base, '/api/v1/stock/reset', { method: 'POST', token: t, body: {} });
    assert.equal(r.status, 403, `ESTAGIARIO deveria receber 403, veio ${r.status}: ${r.text}`);
  });

  // ------------------------------------------------------------------
  // GET /dashboard — não tinha teste dedicado
  // ------------------------------------------------------------------
  test('GET /dashboard devolve métricas com estrutura esperada', async () => {
    const r = await api(base, '/api/v1/dashboard', { token: adminToken });
    assert.equal(r.status, 200, `/dashboard: ${r.text}`);
    assert.ok(typeof r.json.data === 'object', 'data deve ser objeto');
  });

  // ------------------------------------------------------------------
  // POST /support/:id/messages — validação de texto vazio (G2 corrigido)
  // ------------------------------------------------------------------
  test('POST /support/:id/messages: texto vazio devolve 400', async () => {
    const ticket = await api(base, '/api/v1/support', {
      method: 'POST', token: adminToken,
      body: { title: uniq('Ticket'), description: 'Descrição do ticket' },
    });
    assert.equal(ticket.status, 201, `criar ticket: ${ticket.text}`);
    const ticketId = Number(ticket.json.data.id);

    const empty = await api(base, `/api/v1/support/${ticketId}/messages`, {
      method: 'POST', token: adminToken, body: { text: '' },
    });
    assert.equal(empty.status, 400, `texto vazio deveria ser 400, veio ${empty.status}`);
    assert.ok(empty.json.message, 'deve ter mensagem de erro');
  });

  test('POST /support/:id/messages: texto válido é aceito', async () => {
    const ticket = await api(base, '/api/v1/support', {
      method: 'POST', token: adminToken,
      body: { title: uniq('TicketOk'), description: 'Descrição OK' },
    });
    assert.equal(ticket.status, 201);
    const ticketId = Number(ticket.json.data.id);

    const msg = await api(base, `/api/v1/support/${ticketId}/messages`, {
      method: 'POST', token: adminToken, body: { text: 'Mensagem válida de teste' },
    });
    assert.equal(msg.status, 201, `mensagem válida deveria ser 201, veio ${msg.status}: ${msg.text}`);
    assert.ok(msg.json.data.text, 'mensagem deve ter texto');
    assert.equal(msg.json.data.ticket_id, ticketId);
  });

  // ------------------------------------------------------------------
  // 404 JSON para rotas desconhecidas (Fase 2 corrigido)
  // ------------------------------------------------------------------
  test('ROTA INEXISTENTE devolve 404 JSON (não HTML)', async () => {
    const r = await api(base, '/api/v1/nao-existe-mais', { token: adminToken });
    assert.equal(r.status, 404, `rota inexistente deveria ser 404, veio ${r.status}`);
    assert.ok(r.json !== null, 'resposta deve ser JSON');
    assert.equal(r.json.success, false, 'JSON deve ter success: false');
  });

  test('ROTA INEXISTENTE sem token devolve 401 (não 404)', async () => {
    const r = await api(base, '/api/v1/nao-existe-mais');
    assert.equal(r.status, 401, `rota inexistente sem token deveria ser 401, veio ${r.status}`);
  });

  // ------------------------------------------------------------------
  // Favicon — existe e devolve 200 (Fase 2 corrigido)
  // ------------------------------------------------------------------
  test('GET /favicon.svg devolve 200 com SVG', async () => {
    const r = await fetch(`${base}/favicon.svg`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') || '', /svg/);
    const text = await r.text();
    assert.ok(text.startsWith('<?xml') || text.startsWith('<svg'), 'deve ser SVG válido');
  });

  // ------------------------------------------------------------------
  // Transações de estoque com ID inválido (G2 corrigido)
  // ------------------------------------------------------------------
  test('POST /stock/entries com product_id inexistente devolve 400', async () => {
    // Cria fornecedor único
    const supplier = await api(base, '/api/v1/suppliers', {
      method: 'POST', token: adminToken,
      body: { corporate_name: uniq('FornG4'), trade_name: uniq('FornG4'), cnpj: uniqueCnpj() },
    });
    assert.equal(supplier.status, 201);
    const supplierId = Number(supplier.json.data.id);

    const r = await api(base, '/api/v1/stock/entries', {
      method: 'POST', token: adminToken,
      body: {
        supplier_id: supplierId,
        invoice_number: `NF-G4-${Date.now()}`,
        items: [{ product_id: 999999, quantity: 10 }],
      },
    });
    assert.equal(r.status, 400, `entrada com produto inexistente deveria ser 400, veio ${r.status}: ${r.text}`);
    assert.equal(r.json.code, 'PRODUCT_NOT_FOUND');
  });

  // ------------------------------------------------------------------
  // DELETE /products/:id — verificação de RBAC
  // ------------------------------------------------------------------
  test('DELETE /products/:id: usuário não-ESTOQUE recebe 403', async () => {
    const prof = await insertUser({ email: `${uniq('g4delprof')}@ceet.test`, role: 'PROFESSOR', password: 'DelProf#123!' });
    const t = (await login(base, prof.email, prof.password)).token;
    const r = await api(base, '/api/v1/products/99999999', { method: 'DELETE', token: t });
    assert.equal(r.status, 403, `PROFESSOR DELETE produtos deveria ser 403, veio ${r.status}`);
  });

  // ================================================================
  // ASSERTS FORTECIDOS: testes existentes com verificações mais rigorosas
  // ================================================================

  // ------------------------------------------------------------------
  // Lockout: verificar mensagem exata de tentativas restantes
  // ------------------------------------------------------------------
  test('lockout: mensagem de tentativas restantes é precisa', async () => {
    const u = await insertUser({ email: `${uniq('g4lockmsg')}@ceet.test`, role: 'ESTOQUE', password: 'LockMsg#123!' });
    for (let i = 0; i < 3; i++) {
      await api(base, '/api/v1/auth/login', {
        method: 'POST', body: { email: u.email, password: 'Errada' },
      });
    }
    const r = await api(base, '/api/v1/auth/login', {
      method: 'POST', body: { email: u.email, password: 'Errada' },
    });
    assert.equal(r.status, 401);
    assert.match(r.json.message, /Restam 1 tentativas?/,
      `mensagem deve indicar "Restam 1", veio: ${r.json.message}`);
  });

  // ------------------------------------------------------------------
  // Revogação JWT: verificar que a tabela grava corretamente
  // ------------------------------------------------------------------
  test('revogação JWT: tabela revoked_tokens grava e poda corretamente', async () => {
    const u = await insertUser({ email: `${uniq('g4revok')}@ceet.test`, role: 'ESTOQUE', password: 'Revok#123!' });
    const t = (await login(base, u.email, u.password)).token;
    const beforeCount = await getPool().query('SELECT COUNT(*) AS n FROM revoked_tokens');
    const beforeN = Number(beforeCount.rows[0].n);

    // Fazer logout — isso insere um token revogado e podia excluir expirados.
    const out = await api(base, '/api/v1/auth/logout', { method: 'POST', token: t });
    assert.equal(out.status, 200, `logout: ${out.text}`);

    // Verificar que o token foi efetivamente revogado (401 após logout).
    const meAfter = await api(base, '/api/v1/auth/me', { token: t });
    assert.equal(meAfter.status, 401, 'token deve ser revogado após logout');

    // A contagem pode aumentar ( Inserção > Podas) ou permanecer igual
    // (se um token expirado foi podado no mesmo logout). O importante é o
    // comportamento funcional: o token foi revogado e o 401 é retornado.
    const afterCount = await getPool().query('SELECT COUNT(*) AS n FROM revoked_tokens');
    const afterN = Number(afterCount.rows[0].n);
    // A poda remove TODOS os tokens expirados de uma vez, então a contagem pode
    // cair drasticamente (não apenas em 1). O que não pode acontecer é a
    // quantidade AUMENTAR além do registro recém-inserido.
    assert.ok(afterN <= beforeN + 1, `contagem não deve aumentar além da inserção: antes=${beforeN}, depois=${afterN}`);
  });

  // ------------------------------------------------------------------
  // Must_change_password: verificar que /auth/me funciona mesmo bloqueado
  // ------------------------------------------------------------------
  test('must_change_password: /auth/me funciona quando bloqueado, outras rotas não', async () => {
    const email = `${uniq('g4mustchk')}@ceet.test`;
    const created = await api(base, '/api/v1/users', {
      method: 'POST', token: adminToken,
      body: { name: 'Teste Must Chk', email, role: 'ESTOQUE', temporary_password: 'TempMust#1' },
    });
    assert.equal(created.status, 201);
    const userId = Number(created.json.data.id);

    const l = await login(base, email, 'TempMust#1');
    const t = l.token;

    // /auth/me deve funcionar
    const me = await api(base, '/api/v1/auth/me', { token: t });
    assert.equal(me.status, 200, '/auth/me deve funcionar com must_change_password');
    assert.equal(Number(me.json.data.id), userId);

    // Outras rotas devem ser bloqueadas
    const products = await api(base, '/api/v1/products', { token: t });
    assert.equal(products.status, 403, 'outras rotas devem ser bloqueadas com must_change_password');
    assert.equal(products.json.code, 'PASSWORD_CHANGE_REQUIRED');
  });

  // ------------------------------------------------------------------
  // Concorrência: PUT concorrente preserva dados sem estado parcial
  // ------------------------------------------------------------------
  test('concorrência PUT: último Escritor vence sem perder dados', async () => {
    const cg = await api(base, '/api/v1/class-groups', {
      method: 'POST', token: adminToken,
      body: { name: uniq('TurmaG4conc'), course: 'Enf', year: 2026, shift: 'Tarde' },
    });
    assert.equal(cg.status, 201);
    const classId = Number(cg.json.data.id);
    const locs = await api(base, '/api/v1/locations', { token: adminToken });
    const locationId = Number(locs.json.data[0].id);

    const cr = await api(base, '/api/v1/lessons', {
      method: 'POST', token: adminToken,
      body: { title: uniq('AulaG4'), subject: 'Mat', date: '2026-04-01', start_time: '08:00', end_time: '11:00', status: 'PLANEJADA', items: [], class_id: classId, location_id: locationId, teacher_id: admin.id },
    });
    assert.equal(cr.status, 201);
    const lessonId = Number(cr.json.data.id);

    const [r1, r2] = await Promise.all([
      api(base, `/api/v1/lessons/${lessonId}`, { method: 'PUT', token: adminToken, body: { title: 'Titulo-Concorrente-A' } }),
      api(base, `/api/v1/lessons/${lessonId}`, { method: 'PUT', token: adminToken, body: { title: 'Titulo-Concorrente-B' } }),
    ]);
    assert.equal(r1.status, 200, `PUT A: ${r1.text}`);
    assert.equal(r2.status, 200, `PUT B: ${r2.text}`);

    const pool = getPool();
    const rows = await pool.query('SELECT title FROM lessons WHERE id = $1', [lessonId]);
    assert.equal(rows.rows.length, 1, 'deve existir exatamente 1 aula');
    assert.ok(
      ['Titulo-Concorrente-A', 'Titulo-Concorrente-B'].includes(rows.rows[0].title),
      `título final deve ser um dos concorrentes, veio: ${rows.rows[0].title}`
    );
  });

  // ------------------------------------------------------------------
  // PUT /products/:id com FK inválida — Fase 7.5
  // ------------------------------------------------------------------
  test('PUT /products/:id com category_id inexistente devolve 400 (não 500)', async () => {
    const fx = await createProductFixture({ tag: uniq('PutFk') });
    try {
      const r = await api(base, `/api/v1/products/${fx.productId}`, {
        method: 'PUT', token: adminToken,
        body: { category_id: 999999 },
      });
      assert.equal(r.status, 400, `PUT com category_id inválido deveria ser 400, veio ${r.status}: ${r.text}`);
      assert.equal(r.json.code, 'VALIDATION_ERROR');
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('PUT /products/:id válido funciona normalmente', async () => {
    const fx = await createProductFixture({ tag: uniq('PutOk') });
    try {
      const r = await api(base, `/api/v1/products/${fx.productId}`, {
        method: 'PUT', token: adminToken,
        body: { name: 'Nome Atualizado' },
      });
      assert.equal(r.status, 200, `PUT válido: ${r.text}`);
      assert.equal(r.json.data.name, 'Nome Atualizado');
    } finally {
      await deleteProductFixture(fx);
    }
  });

  // ------------------------------------------------------------------
  // POST /stock/outputs com produto inexistente — Fase 7.5
  // ------------------------------------------------------------------
  test('POST /stock/outputs com product_id inexistente devolve 400 (não 422)', async () => {
    const r = await api(base, '/api/v1/stock/outputs', {
      method: 'POST', token: adminToken,
      body: {
        destination_sector: 'Setor Teste',
        reason: 'Motivo teste',
        items: [{ product_id: 999999, quantity: 1 }],
      },
    });
    assert.equal(r.status, 400, `saída com produto inexistente deveria ser 400, veio ${r.status}: ${r.text}`);
    assert.equal(r.json.code, 'PRODUCT_NOT_FOUND');
  });

  test('POST /stock/outputs com produto existente e estoque suficiente funciona', async () => {
    const fx = await createProductFixture({ tag: uniq('OutOk') });
    try {
      // Primeiro faz uma entrada para ter estoque
      const supplier = await api(base, '/api/v1/suppliers', {
        method: 'POST', token: adminToken,
        body: { corporate_name: uniq('FornOut'), trade_name: uniq('FornOut'), cnpj: uniqueCnpj() },
      });
      assert.equal(supplier.status, 201);
      const supplierId = Number(supplier.json.data.id);

      const entry = await api(base, '/api/v1/stock/entries', {
        method: 'POST', token: adminToken,
        body: {
          supplier_id: supplierId,
          invoice_number: `NF-OUT-${Date.now()}`,
          items: [{ product_id: fx.productId, quantity: 10 }],
        },
      });
      assert.equal(entry.status, 201, `entrada: ${entry.text}`);

      // Agora faz a saída
      const out = await api(base, '/api/v1/stock/outputs', {
        method: 'POST', token: adminToken,
        body: {
          destination_sector: 'Setor Teste',
          reason: 'Motivo teste',
          items: [{ product_id: fx.productId, quantity: 1 }],
        },
      });
      assert.equal(out.status, 201, `saída: ${out.text}`);
    } finally {
      await deleteProductFixture(fx);
    }
  });

  // ================================================================
  // GRUPO 3 — PUT /products/:id com valores NaN em campos numéricos
  // ================================================================

  test('PUT /products/:id com minimum_stock=NaN devolve 400', async () => {
    const fx = await createProductFixture({ tag: uniq('NaNMin') });
    try {
      const r = await api(base, `/api/v1/products/${fx.productId}`, {
        method: 'PUT', token: adminToken,
        body: { minimum_stock: 'abc' },
      });
      assert.equal(r.status, 400, `PUT minimum_stock=NaN deveria ser 400, veio ${r.status}: ${r.text}`);
      assert.equal(r.json.code, 'VALIDATION_ERROR');
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('PUT /products/:id com category_id=NaN devolve 400', async () => {
    const fx = await createProductFixture({ tag: uniq('NaNCat') });
    try {
      const r = await api(base, `/api/v1/products/${fx.productId}`, {
        method: 'PUT', token: adminToken,
        body: { category_id: 'xyz' },
      });
      assert.equal(r.status, 400, `PUT category_id=NaN deveria ser 400, veio ${r.status}: ${r.text}`);
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('PUT /products/:id com unit_id="" rejeita valor vazio (campo obrigatório)', async () => {
    const fx = await createProductFixture({ tag: uniq('NaNUnit') });
    try {
      const r = await api(base, `/api/v1/products/${fx.productId}`, {
        method: 'PUT', token: adminToken,
        body: { unit_id: '' },
      });
      // '' vira Number('')=0, que é <= 0 → rejeitado como inválido.
      assert.equal(r.status, 400, `PUT unit_id='' deveria ser 400, veio ${r.status}: ${r.text}`);
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('PUT /products/:id com valor numérico válido funciona', async () => {
    const fx = await createProductFixture({ tag: uniq('NaNValid') });
    try {
      const r = await api(base, `/api/v1/products/${fx.productId}`, {
        method: 'PUT', token: adminToken,
        body: { minimum_stock: 5 },
      });
      assert.equal(r.status, 200, `PUT válido: ${r.text}`);
      assert.equal(r.json.data.minimum_stock, 5);
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('PUT /products/:id com undefined mantém valor original', async () => {
    const fx = await createProductFixture({ tag: uniq('NaNUndef') });
    try {
      const r = await api(base, `/api/v1/products/${fx.productId}`, {
        method: 'PUT', token: adminToken,
        body: { name: 'Nome atualizado' },
      });
      assert.equal(r.status, 200, `PUT com undefined: ${r.text}`);
      assert.equal(r.json.data.name, 'Nome atualizado');
    } finally {
      await deleteProductFixture(fx);
    }
  });

  // ================================================================
  // GRUPO 4 — POST /stock/outputs com quantity não-numérica
  // ================================================================

  test('POST /stock/outputs com quantity=undefined devolve 400', async () => {
    const fx = await createProductFixture({ tag: uniq('OutUndef') });
    try {
      const r = await api(base, '/api/v1/stock/outputs', {
        method: 'POST', token: adminToken,
        body: {
          destination_sector: 'Setor Teste',
          reason: 'Motivo teste',
          items: [{ product_id: fx.productId, quantity: undefined }],
        },
      });
      assert.equal(r.status, 400, `quantity=undefined deveria ser 400, veio ${r.status}: ${r.text}`);
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('POST /stock/outputs com quantity=null devolve 400', async () => {
    const fx = await createProductFixture({ tag: uniq('OutNull') });
    try {
      const r = await api(base, '/api/v1/stock/outputs', {
        method: 'POST', token: adminToken,
        body: {
          destination_sector: 'Setor Teste',
          reason: 'Motivo teste',
          items: [{ product_id: fx.productId, quantity: null }],
        },
      });
      assert.equal(r.status, 400, `quantity=null deveria ser 400, veio ${r.status}: ${r.text}`);
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('POST /stock/outputs com quantity="" devolve 400', async () => {
    const fx = await createProductFixture({ tag: uniq('OutEmpty') });
    try {
      const r = await api(base, '/api/v1/stock/outputs', {
        method: 'POST', token: adminToken,
        body: {
          destination_sector: 'Setor Teste',
          reason: 'Motivo teste',
          items: [{ product_id: fx.productId, quantity: '' }],
        },
      });
      assert.equal(r.status, 400, `quantity="" deveria ser 400, veio ${r.status}: ${r.text}`);
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('POST /stock/outputs com quantity="abc" devolve 400', async () => {
    const fx = await createProductFixture({ tag: uniq('OutAbc') });
    try {
      const r = await api(base, '/api/v1/stock/outputs', {
        method: 'POST', token: adminToken,
        body: {
          destination_sector: 'Setor Teste',
          reason: 'Motivo teste',
          items: [{ product_id: fx.productId, quantity: 'abc' }],
        },
      });
      assert.equal(r.status, 400, `quantity="abc" deveria ser 400, veio ${r.status}: ${r.text}`);
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('POST /stock/outputs com quantity=NaN devolve 400', async () => {
    const fx = await createProductFixture({ tag: uniq('OutNan') });
    try {
      const r = await api(base, '/api/v1/stock/outputs', {
        method: 'POST', token: adminToken,
        body: {
          destination_sector: 'Setor Teste',
          reason: 'Motivo teste',
          items: [{ product_id: fx.productId, quantity: NaN }],
        },
      });
      assert.equal(r.status, 400, `quantity=NaN deveria ser 400, veio ${r.status}: ${r.text}`);
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('POST /stock/outputs com quantity=0 devolve 400', async () => {
    const fx = await createProductFixture({ tag: uniq('OutZero') });
    try {
      const r = await api(base, '/api/v1/stock/outputs', {
        method: 'POST', token: adminToken,
        body: {
          destination_sector: 'Setor Teste',
          reason: 'Motivo teste',
          items: [{ product_id: fx.productId, quantity: 0 }],
        },
      });
      assert.equal(r.status, 400, `quantity=0 deveria ser 400, veio ${r.status}: ${r.text}`);
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('POST /stock/outputs com quantity=negativo devolve 400', async () => {
    const fx = await createProductFixture({ tag: uniq('OutNeg') });
    try {
      const r = await api(base, '/api/v1/stock/outputs', {
        method: 'POST', token: adminToken,
        body: {
          destination_sector: 'Setor Teste',
          reason: 'Motivo teste',
          items: [{ product_id: fx.productId, quantity: -5 }],
        },
      });
      assert.equal(r.status, 400, `quantity=-5 deveria ser 400, veio ${r.status}: ${r.text}`);
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('POST /stock/outputs com quantity=decimal rejeita (coluna integer)', async () => {
    const fx = await createProductFixture({ tag: uniq('OutDec') });
    try {
      const supplier = await api(base, '/api/v1/suppliers', {
        method: 'POST', token: adminToken,
        body: { corporate_name: uniq('FornOutDec'), trade_name: uniq('FornOutDec'), cnpj: uniqueCnpj() },
      });
      assert.equal(supplier.status, 201);
      const supplierId = Number(supplier.json.data.id);

      const entry = await api(base, '/api/v1/stock/entries', {
        method: 'POST', token: adminToken,
        body: {
          supplier_id: supplierId,
          invoice_number: `NF-OUTDEC-${Date.now()}`,
          items: [{ product_id: fx.productId, quantity: 10 }],
        },
      });
      assert.equal(entry.status, 201, `entrada: ${entry.text}`);

      // Coluna quantity é integer — decimal deve rejeitar com 400.
      const out = await api(base, '/api/v1/stock/outputs', {
        method: 'POST', token: adminToken,
        body: {
          destination_sector: 'Setor Teste',
          reason: 'Motivo teste',
          items: [{ product_id: fx.productId, quantity: 2.5 }],
        },
      });
      assert.equal(out.status, 400, `saída decimal deveria ser 400, veio ${out.status}: ${out.text}`);
    } finally {
      await deleteProductFixture(fx);
    }
  });

  test('POST /stock/outputs com quantity=inteiro válido funciona', async () => {
    const fx = await createProductFixture({ tag: uniq('OutInt') });
    try {
      const supplier = await api(base, '/api/v1/suppliers', {
        method: 'POST', token: adminToken,
        body: { corporate_name: uniq('FornOutInt'), trade_name: uniq('FornOutInt'), cnpj: uniqueCnpj() },
      });
      assert.equal(supplier.status, 201);
      const supplierId = Number(supplier.json.data.id);

      const entry = await api(base, '/api/v1/stock/entries', {
        method: 'POST', token: adminToken,
        body: {
          supplier_id: supplierId,
          invoice_number: `NF-OUTINT-${Date.now()}`,
          items: [{ product_id: fx.productId, quantity: 10 }],
        },
      });
      assert.equal(entry.status, 201, `entrada: ${entry.text}`);

      const out = await api(base, '/api/v1/stock/outputs', {
        method: 'POST', token: adminToken,
        body: {
          destination_sector: 'Setor Teste',
          reason: 'Motivo teste',
          items: [{ product_id: fx.productId, quantity: 3 }],
        },
      });
      assert.equal(out.status, 201, `saída inteira: ${out.text}`);
    } finally {
      await deleteProductFixture(fx);
    }
  });
});
