/**
 * CEET Estoque de Enfermagem - Suíte da Fase 1.
 *
 * Cobre os nove comportamento que fecham a Fase 1:
 *   1. CNPJ inválido  -> 400 (dígitos verificadores, não só a contagem)
 *   2. CNPJ válido    -> 201
 *   3. CNPJ duplicado -> 409
 *   4. Aula sem turma -> 400 (nunca 500)
 *   5. Aula com turma válida -> 201
 *   6. Cadastro de turma -> 201
 *   7. GET /settings -> 200 com os parâmetros do banco
 *   8. PUT /settings -> 200 e persiste
 *   9. Manutenção sem priority -> 400
 *
 * Regras de.fixture: toda linha criada aqui carrega o prefixo __TEST__ e é
 * removida no teardown por `purgeAllTestResidue`, que apaga SOMENTE registros
 * identificáveis por esse prefixo. Os dados reais (usuários, produtos,
 * fornecedores) não são tocados.
 *
 * `settings` é uma tabela de linha única com dados REAIS: o teste grava, confere
 * e restaura exatamente os valores que estavam antes, para o banco voltar ao
 * estado original mesmo se uma asserção falhar no meio.
 */

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import {
  api,
  closeDb,
  deleteUsersLike,
  getApp,
  insertUser,
  login,
  markAuditBaseline,
  purgeAllTestResidue,
  purgeTestResidue,
  uniq,
  uniqueCnpj,
} from './helpers';
import { getPool } from '../db/index';
import { cnpjWithCheckDigits, formatCnpj, isValidCnpj } from '../shared/cnpj';

describe('CEET Fase 1 (CNPJ, turmas/aulas, configurações e validações HTTP)', () => {
  let app: any;
  let httpServer: Server;
  let base = '';
  let adminToken = '';
  let settingsBefore: Record<string, unknown> = {};

  /** Local e turma próprios: nenhum teste depende de cadastro prévio do banco. */
  let locationId = 0;
  let classId = 0;
  let patrimonyId = 0;

  const trackedUsers: number[] = [];

  before(async () => {
    app = await getApp();
    httpServer = app.listen(0);
    const addr = httpServer.address();
    base = `http://127.0.0.1:${(addr as any).port}`;

    await purgeAllTestResidue();
    await markAuditBaseline();

    const admin = await insertUser({
      email: `${uniq('f1admin')}@ceet.test`,
      role: 'ADMIN',
      password: 'Admin#Pass123!',
    });
    trackedUsers.push(admin.id);
    adminToken = (await login(base, admin.email, admin.password)).token;

    // Fotografia dos parâmetros reais ANTES de qualquer escrita: restaurados no
    // teardown mesmo se uma asserção falhar.
    const current = await api(base, '/api/v1/settings', { token: adminToken });
    assert.equal(current.status, 200, `GET /settings respondeu ${current.status}: ${current.text}`);
    settingsBefore = { ...(current.json.data as Record<string, unknown>) };

    const loc = await api(base, '/api/v1/locations', {
      method: 'POST',
      token: adminToken,
      body: { name: uniq('Local'), building: 'Bloco T', room: 'Sala T' },
    });
    assert.equal(loc.status, 201, JSON.stringify(loc.json));
    locationId = Number(loc.json.data.id);

    const pat = await api(base, '/api/v1/patrimonies', {
      method: 'POST',
      token: adminToken,
      body: { patrimony_code: uniq('PAT').toUpperCase(), name: 'Bens de Teste', condition: 'Bom', status: 'Em uso' },
    });
    assert.equal(pat.status, 201, JSON.stringify(pat.json));
    patrimonyId = Number(pat.json.data.id);
  });

  after(async () => {
    try {
      // Restaura os parâmetros reais de Configurações (mesmo se o teste falhou).
      // Precisa acontecer ANTES de derrubar o servidor: é uma chamada HTTP.
      if (adminToken && Object.keys(settingsBefore).length) {
        const restauro = await api(base, '/api/v1/settings', {
          method: 'PUT',
          token: adminToken,
          body: settingsBefore,
        });
        assert.equal(restauro.status, 200, `não foi possível restaurar as configurações: ${restauro.text}`);
      }
    } catch (err) {
      console.error('[CEET-TEST] Restauração das configurações da Fase 1:', err);
    }

    try {
      if (httpServer) httpServer.close();
    } catch {}

    try {
      await deleteUsersLike('__test__');
      await purgeTestResidue();
    } catch (err) {
      console.error('[CEET-TEST] Limpeza Fase 1:', err);
    }
    await closeDb();
  });

  // -------------------------------------------------------------------------
  // 1. CNPJ
  // -------------------------------------------------------------------------

  test('CNPJ-RN-010: CNPJ inválido (DV errado) devolve 400 e não grava fornecedor', async () => {
    const antes = await api(base, '/api/v1/suppliers', { token: adminToken });
    assert.equal(antes.status, 200);

    // 14 dígitos com dígitos verificadores propositalmente errados.
    const invalido = '12345678000199';
    assert.equal(isValidCnpj(invalido), false, 'a fixture precisa ser inválida de verdade');

    const res = await api(base, '/api/v1/suppliers', {
      method: 'POST',
      token: adminToken,
      body: {
        corporate_name: uniq('Fornecedor'),
        trade_name: uniq('Fantasia'),
        cnpj: invalido,
      },
    });
    assert.equal(res.status, 400, `esperava 400, veio ${res.status}: ${res.text}`);
    assert.equal(res.json.success, false);
    assert.match(res.json.message, /CNPJ/i);

    const depois = await api(base, '/api/v1/suppliers', { token: adminToken });
    assert.equal(
      depois.json.data.length,
      antes.json.data.length,
      'nenhum fornecedor pode ser criado com CNPJ inválido'
    );
  });

  test('CNPJ-RN-010: CNPJ com menos de 14 dígitos devolve 400', async () => {
    const res = await api(base, '/api/v1/suppliers', {
      method: 'POST',
      token: adminToken,
      body: { corporate_name: uniq('Fornecedor'), trade_name: uniq('Fantasia'), cnpj: '12.345.678/0001' },
    });
    assert.equal(res.status, 400, `esperava 400, veio ${res.status}: ${res.text}`);
  });

  test('CNPJ-RN-010: CNPJ válido devolve 201 e grava só os dígitos', async () => {
    const cnpj = uniqueCnpj();
    assert.equal(isValidCnpj(cnpj), true, 'a fixture precisa ser um CNPJ válido');

    const res = await api(base, '/api/v1/suppliers', {
      method: 'POST',
      token: adminToken,
      body: { corporate_name: uniq('Fornecedor'), trade_name: uniq('Fantasia'), cnpj },
    });
    assert.equal(res.status, 201, `esperava 201, veio ${res.status}: ${res.text}`);

    const gravado = res.json.data;
    assert.equal(gravado.cnpj, cnpj, 'o CNPJ é gravado apenas com dígitos');
    assert.equal(isValidCnpj(gravado.cnpj), true, 'o que foi gravado precisa ser um CNPJ válido');
    // O mesmo documento com máscara não é um fornecedor novo: a chave é por dígitos.
    const comMascara = await api(base, '/api/v1/suppliers', {
      method: 'POST',
      token: adminToken,
      body: { corporate_name: uniq('Fornecedor'), trade_name: uniq('Fantasia'), cnpj: formatCnpj(cnpj) },
    });
    assert.equal(comMascara.status, 409, 'máscara não pode gerar um segundo fornecedor');
  });

  test('CNPJ-RN-010: CNPJ duplicado devolve 409', async () => {
    const cnpj = uniqueCnpj();
    const nome = uniq('Fornecedor');

    const primeiro = await api(base, '/api/v1/suppliers', {
      method: 'POST',
      token: adminToken,
      body: { corporate_name: nome, trade_name: uniq('Fantasia'), cnpj },
    });
    assert.equal(primeiro.status, 201, JSON.stringify(primeiro.json));

    const segundo = await api(base, '/api/v1/suppliers', {
      method: 'POST',
      token: adminToken,
      body: { corporate_name: `${nome}-2`, trade_name: uniq('Fantasia'), cnpj },
    });
    assert.equal(segundo.status, 409, `esperava 409, veio ${segundo.status}: ${segundo.text}`);
    assert.equal(segundo.json.success, false);
    assert.equal(segundo.json.code, 'DUPLICATE_SUPPLIER_CNPJ');
  });

  // -------------------------------------------------------------------------
  // 2. TURMAS
  // -------------------------------------------------------------------------

  test('TURMAS: POST /class-groups cadastra uma turma (201) e ela aparece na listagem', async () => {
    const nome = uniq('Turma');
    const res = await api(base, '/api/v1/class-groups', {
      method: 'POST',
      token: adminToken,
      body: { name: nome, course: 'Enfermagem', year: 2026, shift: 'Matutino' },
    });
    assert.equal(res.status, 201, `esperava 201, veio ${res.status}: ${res.text}`);
    classId = Number(res.json.data.id);
    assert.ok(Number.isInteger(classId) && classId > 0, 'a turma precisa de id real do banco');

    const lista = await api(base, '/api/v1/class-groups', { token: adminToken });
    assert.equal(lista.status, 200);
    assert.ok(
      lista.json.data.some((c: any) => Number(c.id) === classId),
      'a turma cadastrada precisa aparecer no GET /class-groups (é a origem do select de aulas)'
    );
  });

  test('TURMAS: class-groups sem nome/ano/turno devolve 400', async () => {
    const res = await api(base, '/api/v1/class-groups', {
      method: 'POST',
      token: adminToken,
      body: { course: 'Enfermagem' },
    });
    assert.equal(res.status, 400, `esperava 400, veio ${res.status}: ${res.text}`);
  });

  // -------------------------------------------------------------------------
  // 3. AULAS
  // -------------------------------------------------------------------------

  test('AULAS: POST /lessons sem class_id devolve 400 (nunca 500)', async () => {
    const res = await api(base, '/api/v1/lessons', {
      method: 'POST',
      token: adminToken,
      body: {
        title: uniq('Aula'),
        subject: 'Fundamentos de Enfermagem',
        date: '2026-03-02',
        start_time: '08:00',
        end_time: '11:30',
        status: 'PLANEJADA',
        items: [],
        location_id: locationId,
        teacher_id: 1,
      },
    });
    assert.equal(res.status, 400, `esperava 400, veio ${res.status}: ${res.text}`);
    assert.notEqual(res.status, 500);
    assert.equal(res.json.code, 'VALIDATION_ERROR');
    assert.match(res.json.message, /turma/i);
  });

  test('AULAS: POST /lessons com turma inexistente devolve 400', async () => {
    const res = await api(base, '/api/v1/lessons', {
      method: 'POST',
      token: adminToken,
      body: {
        title: uniq('Aula'),
        subject: 'Fundamentos de Enfermagem',
        date: '2026-03-02',
        start_time: '08:00',
        end_time: '11:30',
        status: 'PLANEJADA',
        items: [],
        class_id: 99999999,
        location_id: locationId,
        teacher_id: 1,
      },
    });
    assert.equal(res.status, 400, `esperava 400, veio ${res.status}: ${res.text}`);
  });

  test('AULAS: POST /lessons com turma válida devolve 201 e a aula nasce com essa turma', async () => {
    const res = await api(base, '/api/v1/lessons', {
      method: 'POST',
      token: adminToken,
      body: {
        title: uniq('Aula'),
        subject: 'Fundamentos de Enfermagem',
        date: '2026-03-02',
        start_time: '08:00',
        end_time: '11:30',
        status: 'PLANEJADA',
        items: [],
        class_id: classId,
        location_id: locationId,
        teacher_id: 1,
      },
    });
    assert.equal(res.status, 201, `esperava 201, veio ${res.status}: ${res.text}`);
    assert.equal(Number(res.json.data.class_id), classId, 'a aula precisa ficar na turma escolhida');

    const lista = await api(base, '/api/v1/lessons', { token: adminToken });
    assert.ok(
      lista.json.data.some((l: any) => Number(l.class_id) === classId),
      'a aula precisa aparecer na listagem'
    );
  });

  // -------------------------------------------------------------------------
  // 4. CONFIGURAÇÕES
  // -------------------------------------------------------------------------

  test('CONFIG: GET /settings devolve 200 com os parâmetros do banco', async () => {
    const res = await api(base, '/api/v1/settings', { token: adminToken });
    assert.equal(res.status, 200, `esperava 200, veio ${res.status}: ${res.text}`);
    assert.equal(res.json.success, true);

    const s = res.json.data;
    assert.equal(typeof s.institution_name, 'string');
    assert.ok(s.institution_name.length > 0, 'o nome da instituição precisa estar preenchido');
    assert.ok(Number.isInteger(Number(s.expiration_alert_days)), 'alerta de validade precisa ser inteiro');
    assert.ok(['light', 'dark', 'system'].includes(s.theme), `tema inválido no banco: ${s.theme}`);
    assert.equal(typeof s.fifo_mode, 'boolean');
    // O valor legado apontava para "/logo-ceet.png", que não existe no servidor:
    // a leitura não pode devolver uma referência que a interface não renderiza.
    assert.match(String(s.logo ?? ''), /^(|\/api\/v1\/files\/\d+)$/, `logo inesperado: ${s.logo}`);
  });

  test('CONFIG: PUT /settings grava e persiste no banco', async () => {
    const nome = `${settingsBefore.institution_name} __TEST__`;
    const res = await api(base, '/api/v1/settings', {
      method: 'PUT',
      token: adminToken,
      body: {
        institution_name: nome,
        expiration_alert_days: 45,
        theme: 'dark',
        fifo_mode: false,
      },
    });
    assert.equal(res.status, 200, `esperava 200, veio ${res.status}: ${res.text}`);
    assert.equal(res.json.data.institution_name, nome);
    assert.equal(Number(res.json.data.expiration_alert_days), 45);
    assert.equal(res.json.data.theme, 'dark');
    assert.equal(res.json.data.fifo_mode, false);

    // Confirma no BANCO, não só no eco da resposta.
    const lido = await api(base, '/api/v1/settings', { token: adminToken });
    assert.equal(lido.json.data.institution_name, nome);
    assert.equal(Number(lido.json.data.expiration_alert_days), 45);
    assert.equal(lido.json.data.theme, 'dark');
  });

  test('CONFIG: PUT /settings recusa alerta de validade fora do intervalo com 400', async () => {
    const res = await api(base, '/api/v1/settings', {
      method: 'PUT',
      token: adminToken,
      body: { expiration_alert_days: 0 },
    });
    assert.equal(res.status, 400, `esperava 400, veio ${res.status}: ${res.text}`);
  });

  test('CONFIG: PUT /settings recusa logo que não é um anexo existente', async () => {
    const res = await api(base, '/api/v1/settings', {
      method: 'PUT',
      token: adminToken,
      body: { logo: '/logo-ceet.png' },
    });
    assert.equal(res.status, 400, `esperava 400, veio ${res.status}: ${res.text}`);
  });

  test('CONFIG: PUT /settings aceita logo enviado pelo sistema de anexos do servidor', async () => {
    // PNG 1x1: o upload real acontece aqui, pelo mesmo endpoint usado pela tela.
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const up = await api(base, '/api/v1/files', {
      method: 'POST',
      token: adminToken,
      body: { fileName: `${uniq('logo')}.png`, fileType: 'image/png', base64: pngBase64 },
    });
    assert.equal(up.status, 200, `esperava 200 no upload, veio ${up.status}: ${up.text}`);
    const url = String(up.json.data.url);
    assert.match(url, /^\/api\/v1\/files\/\d+$/);

    const res = await api(base, '/api/v1/settings', { method: 'PUT', token: adminToken, body: { logo: url } });
    assert.equal(res.status, 200, `esperava 200, veio ${res.status}: ${res.text}`);
    assert.equal(res.json.data.logo, url);

    // A referência sobrevive à leitura (agora resolve para um arquivo real).
    const lido = await api(base, '/api/v1/settings', { token: adminToken });
    assert.equal(lido.json.data.logo, url);

    // Restaura o logo original para não deixar o parâmetro real alterado.
    await api(base, '/api/v1/settings', {
      method: 'PUT',
      token: adminToken,
      body: { logo: String(settingsBefore.logo ?? '') },
    });
  });

  // -------------------------------------------------------------------------
  // 5. VALIDAÇÕES HTTP (campos NOT NULL)
  // -------------------------------------------------------------------------

  test('MANUTENÇÃO: POST /maintenances sem priority devolve 400 nomeando o campo', async () => {
    const res = await api(base, '/api/v1/maintenances', {
      method: 'POST',
      token: adminToken,
      body: {
        type: 'Corretiva',
        status: 'Agendada',
        reason: uniq('Motivo'),
        send_date: '2026-03-02',
        patrimony_id: patrimonyId,
        responsible_id: trackedUsers[0],
      },
    });
    assert.equal(res.status, 400, `esperava 400, veio ${res.status}: ${res.text}`);
    assert.notEqual(res.status, 500, 'erro de entrada do usuário não pode virar 500');
    assert.match(res.json.message, /prioridade/i);
    assert.equal(res.json.code, 'VALIDATION_ERROR');
  });

  test('MANUTENÇÃO: POST /maintenances com priority e patrimônio válido devolve 201', async () => {
    const res = await api(base, '/api/v1/maintenances', {
      method: 'POST',
      token: adminToken,
      body: {
        type: 'Corretiva',
        priority: 'Média',
        status: 'Agendada',
        reason: uniq('Motivo'),
        send_date: '2026-03-02',
        patrimony_id: patrimonyId,
        responsible_id: trackedUsers[0],
      },
    });
    assert.equal(res.status, 201, `esperava 201, veio ${res.status}: ${res.text}`);
    assert.equal(res.json.data.priority, 'Média');
  });

  test('MANUTENÇÃO: POST /maintenances com patrimônio inexistente devolve 400 (não 500)', async () => {
    const res = await api(base, '/api/v1/maintenances', {
      method: 'POST',
      token: adminToken,
      body: {
        type: 'Corretiva',
        priority: 'Média',
        status: 'Agendada',
        reason: uniq('Motivo'),
        send_date: '2026-03-02',
        patrimony_id: 99999999,
        responsible_id: trackedUsers[0],
      },
    });
    assert.equal(res.status, 400, `esperava 400, veio ${res.status}: ${res.text}`);
  });

  test('CNPJ-SHARED: cnpjWithCheckDigits gera documentos que isValidCnpj aprova', () => {
    for (const base of ['123456780001', '112223330001', '000000000001']) {
      const cnpj = cnpjWithCheckDigits(base);
      assert.equal(cnpj.length, 14);
      assert.equal(isValidCnpj(cnpj), true, `${formatCnpj(cnpj)} deveria ser válido`);
      assert.equal(isValidCnpj(formatCnpj(cnpj)), true, 'a máscara não pode invalidar o documento');
    }
    assert.equal(isValidCnpj('11111111111111'), false, 'dígitos repetidos não são CNPJ válido');
    assert.equal(isValidCnpj('1234567800019'), false, 'faltando um dígito');
  });
});
