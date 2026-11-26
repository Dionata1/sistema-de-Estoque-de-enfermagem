/**
 * CEET Estoque de Enfermagem - Unicidade do cadastro de fabricantes.
 *
 * Bug corrigido: POST /api/v1/manufacturers não tinha NENHUMA verificação de
 * duplicidade e a tabela `manufacturers` só possuía a PK `id`. O mesmo fabricante
 * podia ser cadastrado quantas vezes o usuário clicasse (inclusive por duplo
 * clique, já que o botão de envio não era desabilitado, ou por duas requisições
 * simultâneas, já que o cache em memória é re-sincronizado a cada request).
 *
 * Aqui ficam travados os seis cenários exigidos:
 *  1. cadastro normal;
 *  2. mesmo nome novamente;
 *  3. mesmo nome com espaços no início/fim;
 *  4. mesmo nome com letras maiúsculas/minúsculas;
 *  5. duas (e mais) requisições simultâneas;
 *  6. o BANCO recusando a duplicidade (INSERT direto, sem passar pela API).
 *
 * Todos os dados usam o prefixo __TEST__ e são removidos no teardown.
 */

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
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
  uniq,
  uniqueCnpj,
} from './helpers';
import { getPool } from '../db/index';
import { findManufacturerByName, insertManufacturerUnique } from '../db/ceetStore';

const DUPLICATE_MESSAGE = 'Fabricante já cadastrado.';

describe('CEET Unicidade de fabricantes', () => {
  let app: any;
  let httpServer: Server;
  let base = '';
  let adminToken = '';
  let admin: { id: number; email: string; password: string };

  /** Nomes normalizados criados por esta suíte, para conferência e limpeza. */
  const createdNames: string[] = [];
  const track = (name: string) => {
    const key = name.trim().toLowerCase();
    if (!createdNames.includes(key)) createdNames.push(key);
    return name;
  };

  const postManufacturer = (body: Record<string, unknown>) =>
    api(base, '/api/v1/manufacturers', { method: 'POST', token: adminToken, body });

  const countInDb = async (name: string) => {
    const r = await getPool().query(
      'SELECT COUNT(*)::int AS c FROM manufacturers WHERE LOWER(BTRIM(name)) = LOWER(BTRIM($1))',
      [name]
    );
    return r.rows[0].c;
  };

  before(async () => {
    app = await getApp();
    httpServer = app.listen(0);
    const addr = httpServer.address();
    base = `http://127.0.0.1:${(addr as any).port}`;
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
      // Remove SOMENTE os fabricantes criados por esta suíte (prefixo __TEST__).
      for (const name of createdNames) {
        await pool
          .query('DELETE FROM manufacturers WHERE LOWER(BTRIM(name)) = LOWER(BTRIM($1))', [name])
          .catch(() => undefined);
      }
      await pool
        .query(`DELETE FROM manufacturers WHERE LOWER(BTRIM(name)) LIKE $1`, [`%${PREFIX.toLowerCase()}%`])
        .catch(() => undefined);
      await deleteDbUser(admin.id);
      await deleteUsersLike('__test__');
      await purgeTestResidue();
    } catch (err) {
      console.error('[CEET-TEST] Limpeza de fabricantes:', err);
    }
    await closeDb();
  });

  test('1. cadastro normal cria o fabricante e persiste no PostgreSQL', async () => {
    const name = track(`${PREFIX}-Fabricante Unico`);
    // CNPJ do fabricante é opcional, mas quando informado precisa ser um documento
    // válido (RN-010): a fixture antiga usava "00.000.000/0001-00", que hoje é
    // recusado com 400. `uniqueCnpj` devolve um CNPJ com DVs corretos e único.
    const res = await postManufacturer({ name, country: 'Brasil', cnpj: uniqueCnpj() });

    assert.equal(res.status, 201, `deveria criar: ${res.text}`);
    assert.equal(res.json.success, true);
    assert.ok(res.json.data?.id, 'deveria retornar o id do fabricante criado');

    // A escrita tem de estar no BANCO, não só no cache em memória.
    const rows = await getPool().query('SELECT * FROM manufacturers WHERE id = $1', [res.json.data.id]);
    assert.equal(rows.rows.length, 1, 'o fabricante deveria existir no banco');
    assert.equal(rows.rows[0].name, name);
  });

  test('2. mesmo nome novamente é recusado com HTTP 409', async () => {
    const name = track(`${PREFIX}-Repetido`);

    const first = await postManufacturer({ name });
    assert.equal(first.status, 201, `primeiro cadastro: ${first.text}`);

    const second = await postManufacturer({ name });
    assert.equal(second.status, 409, `o segundo cadastro deveria ser 409: ${second.text}`);
    assert.equal(second.json.success, false);
    assert.equal(second.json.message, DUPLICATE_MESSAGE);

    assert.equal(await countInDb(name), 1, 'deveria existir apenas 1 registro na tabela');
  });

  test('3. mesmo nome com espaços no início/fim é tratado como o mesmo fabricante', async () => {
    const name = track(`${PREFIX}-Com Espacos`);

    const first = await postManufacturer({ name });
    assert.equal(first.status, 201, `primeiro cadastro: ${first.text}`);

    // " Fabricante Com Espacos " => mesma chave após BTRIM.
    const padded = await postManufacturer({ name: `   ${name}   ` });
    assert.equal(padded.status, 409, `nome com espaços deveria ser 409: ${padded.text}`);
    assert.equal(padded.json.message, DUPLICATE_MESSAGE);

    // Só espaços nas pontas é normalizado para o MESMO id, não cria outro.
    assert.equal(await countInDb(name), 1);
  });

  test('4. mesmo nome com maiúsculas/minúsculas diferentes é o mesmo fabricante', async () => {
    const name = track(`${PREFIX}-Caixa Alta`);

    const first = await postManufacturer({ name });
    assert.equal(first.status, 201, `primeiro cadastro: ${first.text}`);

    const upper = await postManufacturer({ name: name.toUpperCase() });
    assert.equal(upper.status, 409, `maiúsculas deveriam colidir: ${upper.text}`);
    assert.equal(upper.json.message, DUPLICATE_MESSAGE);

    const mixedWithSpaces = await postManufacturer({ name: `  ${name.toUpperCase()}  ` });
    assert.equal(mixedWithSpaces.status, 409, `maiúsculas + espaços deveriam colidir: ${mixedWithSpaces.text}`);

    assert.equal(await countInDb(name), 1);
  });

  test('5. requisições simultâneas (duplo clique) criam apenas UM fabricante', async () => {
    const name = track(`${PREFIX}-Simultaneo`);

    // 5 POSTs realmente concorrentes: no modelo antigo cada um empurrava sua
    // propria linha no cache e acabava inserindo no banco.
    const results = await Promise.all(
      Array.from({ length: 5 }, () => postManufacturer({ name }))
    );

    const created = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 409);

    assert.equal(created.length, 1, `apenas 1 deveria ser criado, vieram ${created.length} com status 201`);
    assert.equal(rejected.length, 4, `as outras 4 deveriam ser 409: ${rejected.map((r) => r.status).join(',')}`);
    for (const r of rejected) {
      assert.equal(r.json.message, DUPLICATE_MESSAGE);
    }
    assert.equal(await countInDb(name), 1, 'o banco deveria ter exatamente 1 linha');

    // Todos os 201 devem apontar para o MESMO id (nenhuma linha duplicata).
    const list = await api(base, '/api/v1/manufacturers', { token: adminToken });
    const sameName = (list.json.data as any[]).filter(
      (m) => String(m.name).trim().toLowerCase() === name.trim().toLowerCase()
    );
    assert.equal(sameName.length, 1, 'a listagem da API também deve devolver uma única linha');
  });

  test('6. o BANCO recusa a duplicidade mesmo sem passar pela API (índice UNIQUE)', async () => {
    const name = track(`${PREFIX}-Constraint Banco`);

    const created = await postManufacturer({ name });
    assert.equal(created.status, 201, `primeiro cadastro: ${created.text}`);

    // INSERT direto, contornando completamente a aplicação: quem tem de recusar
    // é o PostgreSQL (índice UNIQUE em lower(btrim(name))).
    // O id vem da sequence (nextval), não de max(id)+1: além de frágil, o
    // max(id)+1 deixaria a sequence atrás do maior id gravado.
    const nextId = await getPool().query(
      `SELECT nextval(pg_get_serial_sequence('manufacturers', 'id'))::bigint AS nxt`
    );
    await assert.rejects(
      () =>
        getPool().query(
          `INSERT INTO manufacturers (id, name, country, active) VALUES ($1, $2, 'Brasil', true)`,
          [Number(nextId.rows[0].nxt), name.toUpperCase()]
        ),
      (err: any) => {
        assert.equal(err.code, '23505', `esperava unique_violation, veio ${err.code}: ${err.message}`);
        // O campo `constraint` identifica o índice responsável pela recusa.
        assert.equal(
          err.constraint,
          'manufacturers_name_lower_btrim_uidx',
          'a violação deve vir do índice UNIQUE do nome normalizado'
        );
        assert.ok(
          String(err.detail ?? '').toLowerCase().includes('lower(btrim(name))'),
          `detail deve citar a chave normalizada: ${err.detail}`
        );
        return true;
      },
      'o banco deveria recusar o INSERT duplicado por violar o índice UNIQUE'
    );

    // O mesmo vale ignorando espaços/maiúsculas, direto no SQL.
    const nextId2 = await getPool().query(
      `SELECT nextval(pg_get_serial_sequence('manufacturers', 'id'))::bigint AS nxt`
    );
    await assert.rejects(
      () =>
        getPool().query(
          `INSERT INTO manufacturers (id, name, country, active) VALUES ($1, $2, 'Brasil', true)`,
          [Number(nextId2.rows[0].nxt), `   ${name.toLowerCase()}   `]
        ),
      (err: any) => err.code === '23505',
      'espaços + minúsculas também devem violar o índice UNIQUE'
    );

    assert.equal(await countInDb(name), 1);
  });

  test('6b. a camada de persistência devolve "duplicate" em vez de inserir', async () => {
    const name = track(`${PREFIX}-Camada Db`);

    const first = await insertManufacturerUnique({ name });
    assert.equal(first.status, 'inserted');

    const second = await insertManufacturerUnique({ name: `  ${name.toUpperCase()}  ` });
    assert.equal(second.status, 'duplicate', 'a camada de banco deve detectar a duplicata');
    if (second.status === 'duplicate') {
      assert.ok(second.existing, 'deveria devolver o registro existente');
      assert.equal(Number(second.existing.id), Number((first as any).row.id));
    }

    assert.equal(await countInDb(name), 1);
  });

  test('6c. INSERTS simultâneos na CAMADA DE BANCO: só um vence (sem "if existing")', async () => {
    const name = track(`${PREFIX}-Race No Banco`);

    // Esta é a prova de que a garantia está no BANCO e não em um `if (existing)`:
    // as N chamadas partem EXATAMENTE ao mesmo tempo, sem nenhuma verificação
    // prévia, e apenas uma pode vencer a corrida — as demais perdem para o
    // índice UNIQUE e recebem "duplicate".
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        insertManufacturerUnique({
          name: i % 2 === 0 ? name : `  ${name.toUpperCase()}  `,
        })
      )
    );

    const inserted = results.filter((r) => r.status === 'inserted');
    const duplicates = results.filter((r) => r.status === 'duplicate');
    const errors = results.filter((r) => r.status === 'error');

    assert.equal(errors.length, 0, `nenhum insert deveria falhar: ${JSON.stringify(errors)}`);
    assert.equal(inserted.length, 1, `apenas 1 INSERT deveria vencer, vieram ${inserted.length}`);
    assert.equal(duplicates.length, 5, `as outras 5 deveriam ser "duplicate"`);
    assert.equal(await countInDb(name), 1, 'o banco deveria ter exatamente 1 linha');
  });

  test('7. o índice UNIQUE de manufacturers está instalado no banco', async () => {
    const idx = await getPool().query(
      `SELECT indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'manufacturers'
          AND indexname = 'manufacturers_name_lower_btrim_uidx'`
    );
    assert.equal(idx.rows.length, 1, 'o índice UNIQUE deveria existir em manufacturers');
    assert.match(idx.rows[0].indexdef, /CREATE UNIQUE INDEX/i);
    // O PostgreSQL normaliza a definição e omite as aspas de "name".
    assert.match(idx.rows[0].indexdef, /lower\(btrim\((?:"name"|name)\)\)/i);
  });

  test('8. edição para o nome de outro fabricante é bloqueada com 409', async () => {
    const keepName = track(`${PREFIX}-Alvo Edicao`);
    const otherName = track(`${PREFIX}-Outro Fabricante`);

    const keep = await postManufacturer({ name: keepName });
    const other = await postManufacturer({ name: otherName });
    assert.equal(keep.status, 201);
    assert.equal(other.status, 201);

    const res = await api(base, `/api/v1/manufacturers/${other.json.data.id}`, {
      method: 'PUT',
      token: adminToken,
      body: { name: keepName.toUpperCase() },
    });

    assert.equal(res.status, 409, `renomear para nome existente deveria ser 409: ${res.text}`);
    assert.equal(res.json.message, DUPLICATE_MESSAGE);
    assert.equal(await countInDb(keepName), 1);
  });

  test('9. nome em branco é rejeitado com HTTP 400', async () => {
    const res = await postManufacturer({ name: '   ' });
    assert.equal(res.status, 400, `nome em branco deveria ser 400: ${res.text}`);
    assert.equal(res.json.success, false);
  });

  test('10. busca por nome normalizado no banco funciona', async () => {
    const name = track(`${PREFIX}-Busca Normalizada`);
    await postManufacturer({ name });

    const found = await findManufacturerByName(`  ${name.toUpperCase()} `);
    assert.ok(found, 'deveria encontrar ignorando espaços e maiúsculas');
    assert.equal(String(found!.name), name);

    const missing = await findManufacturerByName(`${PREFIX}-Nao Existe`);
    assert.equal(missing, null);
  });
});
