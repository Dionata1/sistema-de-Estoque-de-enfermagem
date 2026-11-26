/**
 * CEET Estoque de Enfermagem - Unicidade das chaves naturais de catálogo.
 *
 * Este arquivo trava os NOVE cenários exigidos para cada entidade de cadastro:
 *  1. cadastro normal cria e persiste no PostgreSQL;
 *  2. duplicidade exata -> HTTP 409 com o código da entidade;
 *  3. duplicidade normalizada (caixa/espaços) -> HTTP 409;
 *  4. duplicidade pela SEGUNDA chave da entidade;
 *  5. chave composta -> mesmo nome com outro componente é outra linha;
 *  6. INSERT direto no banco -> 23505 (a Camada 1 é a autoridade);
 *  7. PUT para um valor já usado por OUTRA linha -> HTTP 409;
 *  8. concorrência (N requisições simultâneas) -> exatamente uma criação;
 *  9. integridade final -> nenhuma chave duplicada entre as linhas de teste.
 *
 * Os cenários 4 e 5 só se aplicam às entidades que realmente têm esses casos:
 * unidades e fornecedores têm uma SEGUNDA chave independente (sigla, CNPJ);
 * localizações e turmas têm chave COMPOSTA. Nenhuma entidade de catálogo tem
 * campo opcional com índice parcial — barcode de produto e série de patrimônio
 * têm suítes próprias, mais abaixo.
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
  createProductFixture,
  deleteDbUser,
  deleteProductFixture,
  deleteUsersLike,
  getApp,
  insertUser,
  login,
  markAuditBaseline,
  nextId,
  purgeAllTestResidue,
  purgeTestResidue,
  uniq,
  uniqueCnpj,
} from './helpers';
import { getPool } from '../db/index';

const pool = () => getPool();

const createdEmails: string[] = [];
const trackEmail = (email: string) => {
  if (!createdEmails.includes(email)) createdEmails.push(email);
  return email;
};

let app: any;
let httpServer: Server;
let base = '';
let adminToken = '';
let adminId = 0;

const post = (path: string, body: Record<string, unknown>) =>
  api(base, path, { method: 'POST', token: adminToken, body });
const put = (path: string, body: Record<string, unknown>) =>
  api(base, path, { method: 'PUT', token: adminToken, body });

/* ------------------------------------------------------------------ */
/* Especificação das entidades de catálogo                              */
/* ------------------------------------------------------------------ */

type UpdateFn = (id: number, body: Record<string, unknown>) => Promise<{ status: number; json: any; text: string }>;

interface EntitySpec {
  label: string;
  table: string;
  path: string;
  /** Payload válido com valores únicos derivados de `tag`. */
  payload: (tag: string) => Record<string, unknown>;
  /** Códigos de 409 aceitáveis quando a chave principal colide. */
  codes: string[];
  /** Chave natural principal e a variante que deve normalizar para ela. */
  primary: { field: string; normalizedVariant: (v: string) => string };
  /** PUT que deve colidir; `null` quando a entidade não tem rota de edição. */
  update: UpdateFn | null;
  /** Segunda chave INDEPENDENTE (a entidade é duplicada por ela, não composta). */
  secondKey: { field: string; code: string } | null;
  /** Chave COMPOSTA: mesmo primeiro campo + segundo campo diferente = outra linha. */
  compound: { field: string; fields: string[]; value2: (tag: string) => unknown } | null;
  /** INSERT direto montando uma linha que colide com `keyValue`. */
  directInsert: (id: number, keyValue: unknown, created: any) => { sql: string; values: unknown[] };
  /** Expressão que identifica uma linha inteira (cenários 8 e 9). */
  keyExpression: string;
  /** Campos de `keyExpression`, na mesma ordem, para montar o filtro do cenário 8. */
  keyFields: string[];
  cleanup: (like: string) => Promise<void>;
}

const ENTITIES: EntitySpec[] = [
  {
    label: 'categoria',
    table: 'categories',
    path: '/api/v1/categories',
    payload: (tag) => ({ name: `${tag}-Categoria`, description: 'teste', color: '#111111', icon: 'Folder' }),
    codes: ['DUPLICATE_CATEGORY'],
    primary: { field: 'name', normalizedVariant: (v) => `  ${v.toUpperCase()}  ` },
    update: (id, body) => put(`/api/v1/categories/${id}`, body),
    secondKey: null,
    compound: null,
    directInsert: (id, keyValue) => ({
      sql: `INSERT INTO categories (id, name, description, color, icon, active, created_at)
            VALUES ($1, $2, 'd', '#000000', 'Folder', true, NOW())`,
      values: [id, keyValue],
    }),
    keyExpression: `LOWER(BTRIM(name))`,
    keyFields: ['name'],
    cleanup: async (like) => {
      await pool().query('DELETE FROM categories WHERE LOWER(name) LIKE $1', [like]).catch(() => undefined);
    },
  },
  {
    label: 'unidade de medida',
    table: 'units',
    path: '/api/v1/units',
    payload: (tag) => ({
      name: `${tag}-Unidade`,
      // Sigla úNICA por run e por fixture: um run interrompido deixava
      // abreviaturas iguais ("-10U") no banco e o índice global bloqueava o run
      // seguinte. Derivar do PREFIX (timestamp do run) impossibilita o choque.
      abbreviation: `U${String(PREFIX).replace(/\D/g, '').slice(-6)}${uniq('sig').replace(/\D/g, '').slice(-3)}`,
    }),
    codes: ['DUPLICATE_UNIT', 'DUPLICATE_UNIT_ABBREVIATION'],
    primary: { field: 'name', normalizedVariant: (v) => `  ${v.toLowerCase()} ` },
    update: (id, body) => put(`/api/v1/units/${id}`, body),
    secondKey: { field: 'abbreviation', code: 'DUPLICATE_UNIT_ABBREVIATION' },
    compound: null,
    directInsert: (id, keyValue) => ({
      sql: `INSERT INTO units (id, name, abbreviation) VALUES ($1, $2, 'XX')`,
      values: [id, keyValue],
    }),
    keyExpression: `LOWER(BTRIM(name))`,
    keyFields: ['name'],
    cleanup: async (like) => {
      await pool().query('DELETE FROM units WHERE LOWER(name) LIKE $1', [like]).catch(() => undefined);
    },
  },
  {
    label: 'fornecedor',
    table: 'suppliers',
    path: '/api/v1/suppliers',
    payload: (tag) => ({ corporate_name: `${tag}-Fornecedor`, trade_name: `${tag}-Fornecedor`, cnpj: uniqueCnpj() }),
    codes: ['DUPLICATE_SUPPLIER', 'DUPLICATE_SUPPLIER_CNPJ'],
    primary: { field: 'corporate_name', normalizedVariant: (v) => ` ${v.toUpperCase()} ` },
    update: (id, body) => put(`/api/v1/suppliers/${id}`, body),
    secondKey: { field: 'cnpj', code: 'DUPLICATE_SUPPLIER_CNPJ' },
    compound: null,
    directInsert: (id, keyValue) => ({
      sql: `INSERT INTO suppliers (id, corporate_name, trade_name, cnpj, active)
            VALUES ($1, $2, $2, $3, true)`,
      values: [id, keyValue, uniqueCnpj()],
    }),
    keyExpression: `LOWER(BTRIM(corporate_name))`,
    keyFields: ['corporate_name'],
    cleanup: async (like) => {
      await pool().query('DELETE FROM suppliers WHERE LOWER(corporate_name) LIKE $1', [like]).catch(() => undefined);
    },
  },
  {
    label: 'localização',
    table: 'locations',
    path: '/api/v1/locations',
    payload: (tag) => ({ name: `${tag}-Sala`, building: `Bloco ${tag.slice(-3)}`, room: '101' }),
    codes: ['DUPLICATE_LOCATION'],
    primary: { field: 'name', normalizedVariant: (v) => `  ${v.toLowerCase()}  ` },
    update: null, // não existe PUT /locations/:id — o número natural não muda
    secondKey: null,
    compound: {
      field: 'name',
      fields: ['building', 'room'],
      value2: (tag) => `Bloco ${tag.slice(-3)}`,
    },
    directInsert: (id, keyValue, created) => ({
      sql: `INSERT INTO locations (id, name, building, room, active) VALUES ($1, $2, $3, $4, true)`,
      // Repete o nome E os demais componentes: s� a chave completa colide.
      values: [id, keyValue, created.building, created.room],
    }),
    keyExpression: `LOWER(BTRIM(name)) || '|' || LOWER(BTRIM(COALESCE(building, ''))) || '|' || LOWER(BTRIM(COALESCE(room, '')))`,
    keyFields: ['name', 'building', 'room'],
    cleanup: async (like) => {
      await pool().query('DELETE FROM locations WHERE LOWER(name) LIKE $1', [like]).catch(() => undefined);
    },
  },
  {
    label: 'estudante',
    table: 'students',
    path: '/api/v1/students',
    payload: (tag) => ({ name: `${tag}-Aluno`, registration_number: `${tag}-MAT` }),
    codes: ['DUPLICATE_STUDENT'],
    primary: { field: 'registration_number', normalizedVariant: (v) => `  ${v.toUpperCase()} ` },
    update: null,
    secondKey: null,
    compound: null,
    directInsert: (id, keyValue) => ({
      sql: `INSERT INTO students (id, name, registration_number, status, created_at)
            VALUES ($1, $2, $3, 'Ativo', NOW())`,
      values: [id, `-Direto`, keyValue],
    }),
    keyExpression: `LOWER(BTRIM(registration_number))`,
    keyFields: ['registration_number'],
    cleanup: async (like) => {
      await pool().query('DELETE FROM students WHERE LOWER(registration_number) LIKE $1', [like]).catch(() => undefined);
    },
  },
  {
    label: 'turma',
    table: 'class_groups',
    path: '/api/v1/class-groups',
    payload: (tag) => ({ name: `${tag}-Turma`, year: 2026, shift: 'Matutino' }),
    codes: ['DUPLICATE_CLASS_GROUP'],
    primary: { field: 'name', normalizedVariant: (v) => ` ${v.toUpperCase()} ` },
    update: null,
    secondKey: null,
    compound: { field: 'name', fields: ['year', 'shift'], value2: () => 2027 },
    directInsert: (id, keyValue) => ({
      sql: `INSERT INTO class_groups (id, name, course, year, shift, status, created_at)
            VALUES ($1, $2, '', 2026, 'Matutino', 'Ativo', NOW())`,
      values: [id, keyValue],
    }),
    keyExpression: `LOWER(BTRIM(name)) || '|' || year || '|' || LOWER(BTRIM(shift))`,
    keyFields: ['name', 'year', 'shift'],
    cleanup: async (like) => {
      await pool().query('DELETE FROM class_groups WHERE LOWER(name) LIKE $1', [like]).catch(() => undefined);
    },
  },
];

/* ------------------------------------------------------------------ */

describe('CEET Unicidade de chaves naturais (catálogo)', () => {
  before(async () => {
    // Um run anterior interrompido pode ter deixado fixtures __TEST__ cujo valor
    // NORMALIZADO (ex.: abreviatura de unidade, barcode, CNPJ) ocupa o índice
    // global da tabela e faria este run colidir sem relação com o que testa.
    // Purga qualquer resíduo __TEST__ ANTES de começar.
    await purgeAllTestResidue();
    app = await getApp();
    httpServer = app.listen(0);
    const addr = httpServer.address();
    base = `http://127.0.0.1:${(addr as any).port}`;
    await markAuditBaseline();
    const admin = await insertUser({ email: `${uniq('admin')}@ceet.test`, role: 'ADMIN', password: 'Admin#Pass123!' });
    trackEmail(admin.email);
    adminId = admin.id;
    adminToken = (await login(base, admin.email, admin.password)).token;
  });

  after(async () => {
    try {
      if (httpServer) httpServer.close();
    } catch {}
    try {
      const like = `%${PREFIX.toLowerCase()}%`;
      for (const spec of ENTITIES) await spec.cleanup(like);
      await deleteDbUser(adminId);
      await deleteUsersLike('__test__');
      await purgeTestResidue();
    } catch (err) {
      console.error('[CEET-TEST] Limpeza:', err);
    }
    await closeDb();
  });

  for (const spec of ENTITIES) {
    describe(spec.label, () => {
      const key = spec.primary.field;

      test('1. cadastro normal cria e persiste no PostgreSQL', async () => {
        const res = await post(spec.path, spec.payload(uniq('x')));
        assert.equal(res.status, 201, `deveria criar: ${res.text}`);
        assert.equal(res.json.success, true);
        assert.ok(res.json.data?.id, 'deveria retornar o id criado');

        const r = await pool().query(`SELECT * FROM ${spec.table} WHERE id = $1`, [res.json.data.id]);
        assert.equal(r.rows.length, 1, `a linha deveria existir em ${spec.table}`);
        assert.equal(String(r.rows[0][key]).trim(), String(res.json.data[key]).trim());
      });

      test('2. duplicidade exata responde 409 com o código da entidade', async () => {
        const body = spec.payload(uniq('x'));
        const first = await post(spec.path, body);
        assert.equal(first.status, 201, `primeiro cadastro: ${first.text}`);

        const second = await post(spec.path, body);
        assert.equal(second.status, 409, `a repetição exata deveria dar 409: ${second.text}`);
        assert.equal(second.json.success, false);
        assert.ok(
          spec.codes.includes(second.json.code),
          `código inesperado: ${second.json.code} (esperado um de ${spec.codes.join('/')})`
        );
      });

      test('3. duplicidade normalizada (caixa/espaços) responde 409', async () => {
        const body = spec.payload(uniq('x'));
        const first = await post(spec.path, body);
        assert.equal(first.status, 201, `primeiro cadastro: ${first.text}`);

        const variant = spec.primary.normalizedVariant(String(body[key]));
        const clash = await post(spec.path, { ...body, [key]: variant });
        assert.equal(clash.status, 409, `"${variant}" deveria colidir com "${body[key]}": ${clash.text}`);
        assert.ok(
          spec.codes.includes(clash.json.code),
          `código inesperado: ${clash.json.code} (esperado um de ${spec.codes.join('/')})`
        );
      });

      test('4. segunda chave independente também bloqueia', async (t) => {
        if (!spec.secondKey) return t.skip(`${spec.label} não tem segunda chave`);
        const body = spec.payload(uniq('x'));
        const first = await post(spec.path, body);
        assert.equal(first.status, 201, `primeiro cadastro: ${first.text}`);

        // Nome totalmente diferente, mas a SEGUNDA chave (sigla/CNPJ) repetida.
        const other = spec.payload(uniq('y'));
        const clash = await post(spec.path, { ...other, [spec.secondKey.field]: body[spec.secondKey.field] });
        assert.equal(clash.status, 409, `repetir ${spec.secondKey.field} deveria dar 409: ${clash.text}`);
        assert.equal(clash.json.code, spec.secondKey.code);
      });

      test('5. chave composta: mesmo nome com outro componente é outra linha', async (t) => {
        if (!spec.compound) return t.skip(`${spec.label} não tem chave composta`);
        const c = spec.compound!;
        const body = spec.payload(uniq('x'));
        const first = await post(spec.path, body);
        assert.equal(first.status, 201, `primeiro cadastro: ${first.text}`);

        // Mesma chave, com UM componente diferente: é outra linha.
        const other = spec.payload(uniq('y'));
        const variant = await post(spec.path, {
          ...other,
          [c.field]: body[c.field],
          [c.fields[0]]: c.value2(uniq('y')),
        });
        assert.equal(variant.status, 201, `mesmo nome em outra combinação é outra linha: ${variant.text}`);

        // Agora com TODOS os componentes iguais: é a mesma entidade.
        const same = await post(spec.path, {
          ...other,
          ...Object.fromEntries(spec.keyFields.map((f) => [f, body[f]])),
        });
        assert.equal(same.status, 409, `componentes iguais precisam colidir: ${same.text}`);
      });

      test('6. INSERT direto no banco é barrado por 23505 (índice é a autoridade)', async () => {
        const created = await post(spec.path, spec.payload(uniq('x')));
        assert.equal(created.status, 201, `primeiro cadastro: ${created.text}`);

        const id = await nextId(spec.table);
        const { sql, values } = spec.directInsert(id, created.json.data[key], created.json.data);
        await assert.rejects(
          () => pool().query(sql, values),
          (err: any) => {
            assert.equal(err.code, '23505', `esperava 23505, veio ${err.code}: ${err.message}`);
            return true;
          }
        );
      });

      test('7. PUT para um valor já usado por OUTRA linha responde 409', async (t) => {
        if (!spec.update) return t.skip(`${spec.label} não tem PUT (chave natural não é editável)`);
        const a = await post(spec.path, spec.payload(uniq('x')));
        const b = await post(spec.path, spec.payload(uniq('y')));
        assert.equal(a.status, 201, `A: ${a.text}`);
        assert.equal(b.status, 201, `B: ${b.text}`);

        // Tenta renomear B para o valor de A.
        const target = String(a.json.data[key]);
        const res = await spec.update!(b.json.data.id, { [key]: target });
        assert.equal(res.status, 409, `renomear B para o valor de A deveria dar 409: ${res.text}`);
        assert.ok(
          spec.codes.includes(res.json.code),
          `código inesperado: ${res.json.code} (esperado um de ${spec.codes.join('/')})`
        );
      });

      test('8. concorrência: N requisições simultâneas criam exatamente uma linha', async () => {
        const body = spec.payload(uniq('x'));
        const results = await Promise.all(Array.from({ length: 5 }, () => post(spec.path, body)));
        const created = results.filter((r) => r.status === 201);
        const rejected = results.filter((r) => r.status === 409);
        assert.equal(created.length, 1, `esperava 1 criação, veio ${created.length}`);
        assert.equal(rejected.length, 4, `esperava 4 recusas 409, veio ${rejected.length}`);

        // E no banco também há apenas uma, com a chave COMPLETA (incluindo os
        // componentes das chaves compostas). Cada campo é comparado na MESMA
        // normalização do índice (lower + btrim) com o valor enviado no corpo.
        const where = spec.keyFields
          .map(
            (f, i) =>
              `lower(btrim(coalesce(${f}::text, ''))) = lower(btrim($${i + 1}::text))`
          )
          .join(' AND ');
        const count = await pool().query(
          `SELECT COUNT(*)::int AS c FROM ${spec.table} WHERE ${where}`,
          spec.keyFields.map((f) => body[f])
        );
        assert.equal(count.rows[0].c, 1, 'o banco deveria ter uma única linha para essa chave');
      });

      test('9. integridade: nenhuma chave duplicada entre as linhas de teste', async () => {
        const r = await pool().query(
          `SELECT ${spec.keyExpression} AS chave, COUNT(*)::int AS c
             FROM ${spec.table}
            WHERE LOWER(COALESCE(${key}::text, '')) LIKE $1
            GROUP BY 1 HAVING COUNT(*) > 1`,
          [`${PREFIX.toLowerCase()}%`]
        );
        assert.equal(r.rows.length, 0, `chaves duplicadas em ${spec.table}: ${JSON.stringify(r.rows)}`);
      });
    });
  }

  /* ---------------------------------------------------------------- */
  /* Produto: código genérico (texto) + código de barras (índice parcial) */
  /* ---------------------------------------------------------------- */
  describe('produto', () => {
    let fx: Awaited<ReturnType<typeof createProductFixture>> | null = null;
    const ensure = async () => (fx = fx ?? (await createProductFixture({ tag: uniq('Prod') })));
    const body = (extra: Record<string, unknown> = {}) => ({
      category_id: 0,
      manufacturer_id: 0,
      unit_id: 0,
      minimum_stock: 0,
      current_stock: 0,
      name: 'Produto de teste',
      ...extra,
    });

    const productBody = async (extra: Record<string, unknown> = {}) => {
      await ensure();
      return body({
        category_id: fx!.categoryId,
        manufacturer_id: fx!.manufacturerId,
        unit_id: fx!.unitId,
        ...extra,
      });
    };

    test('1. cadastro normal cria e persiste', async () => {
      const res = await post('/api/v1/products', await productBody({ code: uniq('COD').toUpperCase() }));
      assert.equal(res.status, 201, `deveria criar: ${res.text}`);
      const r = await pool().query('SELECT * FROM products WHERE id = $1', [res.json.data.id]);
      assert.equal(r.rows.length, 1, 'o produto deveria estar no banco');
    });

    test('2. mesmo código (com caixa diferente) responde 409 DUPLICATE_CODE', async () => {
      const code = uniq('COD').toUpperCase();
      const first = await post('/api/v1/products', await productBody({ code }));
      assert.equal(first.status, 201, `primeiro: ${first.text}`);
      const second = await post('/api/v1/products', await productBody({ code: `  ${code.toLowerCase()}  ` }));
      assert.equal(second.status, 409, `código normalizado deveria colidir: ${second.text}`);
      assert.equal(second.json.code, 'DUPLICATE_CODE');
    });

    test('3. código de barras repetido responde 409 DUPLICATE_BARCODE', async () => {
      // Barcode derivado do run: um valor fixo deixaria o teste acoplado a
      // execuções anteriores (e a dados reais) em vez de testar a normalização.
      // PREFIX + contador do run: único por fixture E por run — um run
      // interrompido não deixa resíduo que bloquee o próximo.
      const barcode = `789${String(PREFIX).replace(/\D/g, '').slice(-7)}${uniq('bar').replace(/\D/g, '').slice(-4).padStart(4, '0')}`;
      const first = await post('/api/v1/products', await productBody({ code: uniq('COD').toUpperCase(), barcode }));
      assert.equal(first.status, 201, `primeiro: ${first.text}`);
      // Mesmo dígito, escrito com máscara: o índice é de DÍGITOS.
      const masked = `${barcode.slice(0, 3)}.${barcode.slice(3, 6)}.${barcode.slice(6, 9)}-${barcode.slice(9)}`;
      const second = await post(
        '/api/v1/products',
        await productBody({ code: uniq('COD').toUpperCase(), barcode: masked })
      );
      assert.equal(second.status, 409, `barcode normalizado deveria colidir: ${second.text}`);
      assert.equal(second.json.code, 'DUPLICATE_BARCODE');
    });

    test('4. dois produtos SEM código de barras convivem (índice parcial)', async () => {
      const a = await post('/api/v1/products', await productBody({ code: uniq('COD').toUpperCase() }));
      const b = await post('/api/v1/products', await productBody({ code: uniq('COD').toUpperCase() }));
      assert.equal(a.status, 201, `A: ${a.text}`);
      assert.equal(b.status, 201, `dois produtos sem barcode convivem: ${b.text}`);
    });

    test('6. INSERT direto com código repetido é barrado por 23505', async () => {
      const code = uniq('COD').toUpperCase();
      const created = await post('/api/v1/products', await productBody({ code }));
      assert.equal(created.status, 201, `primeiro: ${created.text}`);
      const id = await nextId('products');
      await assert.rejects(
        () =>
          pool().query(
            `INSERT INTO products (id, code, name, category_id, manufacturer_id, unit_id,
                                    minimum_stock, current_stock, active, created_at, updated_at)
             VALUES ($1, $2, 'x', $3, $4, $5, 0, 0, true, NOW(), NOW())`,
            [id, code, fx!.categoryId, fx!.manufacturerId, fx!.unitId]
          ),
        (err: any) => {
          assert.equal(err.code, '23505', `esperava 23505, veio ${err.code}`);
          return true;
        }
      );
    });

    test('7. PUT renomeando o código para o de outro produto responde 409', async () => {
      const codeA = uniq('COD').toUpperCase();
      const codeB = uniq('COD').toUpperCase();
      const a = await post('/api/v1/products', await productBody({ code: codeA }));
      const b = await post('/api/v1/products', await productBody({ code: codeB }));
      assert.equal(a.status, 201, `A: ${a.text}`);
      assert.equal(b.status, 201, `B: ${b.text}`);

      const res = await put(`/api/v1/products/${b.json.data.id}`, { code: codeA });
      assert.equal(res.status, 409, `renomear para um código em uso deveria dar 409: ${res.text}`);
      assert.equal(res.json.code, 'DUPLICATE_CODE');
    });

    test('8. concorrência no mesmo código cria apenas um produto', async () => {
      const code = uniq('COD').toUpperCase();
      const results = await Promise.all(
        Array.from({ length: 4 }, async () => post('/api/v1/products', await productBody({ code })))
      );
      assert.equal(results.filter((r) => r.status === 201).length, 1, 'esperava exatamente 1 criação');
    });

    test('9. nenhum código duplicado entre os produtos de teste', async () => {
      const r = await pool().query(
        `SELECT LOWER(BTRIM(code)) AS chave, COUNT(*)::int AS c FROM products
          WHERE LOWER(COALESCE(code, '')) LIKE $1 GROUP BY 1 HAVING COUNT(*) > 1`,
        [`${PREFIX.toLowerCase()}%`]
      );
      assert.equal(r.rows.length, 0, `códigos duplicados: ${JSON.stringify(r.rows)}`);
    });
  });

  /* ---------------------------------------------------------------- */
  /* Patrimônio: plaqueta (texto) + série (índice parcial)               */
  /* ---------------------------------------------------------------- */
  describe('patrimônio', () => {
    const body = (extra: Record<string, unknown> = {}) => ({
      name: 'Bem de teste',
      status: 'Em uso',
      condition: 'Bom',
      ...extra,
    });
    const code = () => `${PREFIX}-PAT-${uniq('p').slice(-6)}`.toUpperCase();

    test('1. cadastro normal cria e persiste', async () => {
      const res = await post('/api/v1/patrimonies', body({ patrimony_code: code() }));
      assert.equal(res.status, 201, `deveria criar: ${res.text}`);
      const r = await pool().query('SELECT * FROM patrimonies WHERE id = $1', [res.json.data.id]);
      assert.equal(r.rows.length, 1, 'o patrimônio deveria estar no banco');
    });

    test('2. plaqueta repetida responde 409 DUPLICATE_PATRIMONY_CODE', async () => {
      const c = code();
      const first = await post('/api/v1/patrimonies', body({ patrimony_code: c }));
      assert.equal(first.status, 201, `primeiro: ${first.text}`);
      const second = await post('/api/v1/patrimonies', body({ patrimony_code: ` ${c.toLowerCase()} ` }));
      assert.equal(second.status, 409, `plaqueta normalizada deveria colidir: ${second.text}`);
      assert.equal(second.json.code, 'DUPLICATE_PATRIMONY_CODE');
    });

    test('3. série repetida responde 409 DUPLICATE_PATRIMONY_SERIAL', async () => {
      const serial = `SN-${uniq('s').slice(-8)}`;
      const first = await post('/api/v1/patrimonies', body({ patrimony_code: code(), serial_number: serial }));
      assert.equal(first.status, 201, `primeiro: ${first.text}`);
      const second = await post(
        '/api/v1/patrimonies',
        body({ patrimony_code: code(), serial_number: `  ${serial.toUpperCase()}  ` })
      );
      assert.equal(second.status, 409, `série normalizada deveria colidir: ${second.text}`);
      assert.equal(second.json.code, 'DUPLICATE_PATRIMONY_SERIAL');
    });

    test('4. dois bens SEM série convivem (índice parcial)', async () => {
      const a = await post('/api/v1/patrimonies', body({ patrimony_code: code() }));
      const b = await post('/api/v1/patrimonies', body({ patrimony_code: code() }));
      assert.equal(a.status, 201, `A: ${a.text}`);
      assert.equal(b.status, 201, `dois bens sem série convivem: ${b.text}`);
    });

    test('6. INSERT direto com a mesma plaqueta é barrado por 23505', async () => {
      const c = code();
      const created = await post('/api/v1/patrimonies', body({ patrimony_code: c }));
      assert.equal(created.status, 201, `primeiro: ${created.text}`);
      const id = await nextId('patrimonies');
      await assert.rejects(
        () =>
          pool().query(
            `INSERT INTO patrimonies (id, patrimony_code, name, condition, status, created_at, updated_at)
             VALUES ($1, $2, 'x', 'Bom', 'Em uso', NOW(), NOW())`,
            [id, c]
          ),
        (err: any) => {
          assert.equal(err.code, '23505', `esperava 23505, veio ${err.code}`);
          return true;
        }
      );
    });

    test('7. PUT trocando a plaqueta pela de outro bem responde 409', async () => {
      const codeA = code();
      const codeB = code();
      const a = await post('/api/v1/patrimonies', body({ patrimony_code: codeA }));
      const b = await post('/api/v1/patrimonies', body({ patrimony_code: codeB }));
      assert.equal(a.status, 201, `A: ${a.text}`);
      assert.equal(b.status, 201, `B: ${b.text}`);
      const res = await put(`/api/v1/patrimonies/${b.json.data.id}`, { patrimony_code: codeA });
      assert.equal(res.status, 409, `trocar a plaqueta deveria dar 409: ${res.text}`);
      assert.equal(res.json.code, 'DUPLICATE_PATRIMONY_CODE');
    });

    test('8. concorrência na mesma plaqueta cria apenas um bem', async () => {
      const c = code();
      const results = await Promise.all(
        Array.from({ length: 4 }, () => post('/api/v1/patrimonies', body({ patrimony_code: c })))
      );
      assert.equal(results.filter((r) => r.status === 201).length, 1, 'esperava exatamente 1 criação');
    });

    test('9. nenhuma plaqueta duplicada entre os bens de teste', async () => {
      const r = await pool().query(
        `SELECT LOWER(BTRIM(patrimony_code)) AS chave, COUNT(*)::int AS c FROM patrimonies
          WHERE LOWER(COALESCE(patrimony_code, '')) LIKE $1 GROUP BY 1 HAVING COUNT(*) > 1`,
        [`${PREFIX.toLowerCase()}%`]
      );
      assert.equal(r.rows.length, 0, `plaquetas duplicadas: ${JSON.stringify(r.rows)}`);
    });
  });

  /* ---------------------------------------------------------------- */
  /* Números de documento gerados pelo servidor                          */
  /* ---------------------------------------------------------------- */
  describe('números de documento (sequence do servidor)', () => {
    const loanBody = () => ({
      responsible_id: adminId,
      loan_date: '2026-01-01',
      expected_return_date: '2026-01-10',
      items: [],
    });

    test('empréstimos simultâneos recebem números EMP- distintos', async () => {
      const results = await Promise.all(Array.from({ length: 6 }, () => post('/api/v1/loans', loanBody())));
      const created = results.filter((r) => r.status === 201);
      assert.equal(created.length, 6, `todos deveriam criar: ${JSON.stringify(results.map((r) => [r.status, r.text]))}`);
      const codes = created.map((r) => r.json.data.loan_code);
      assert.equal(new Set(codes).size, codes.length, `números repetidos: ${codes.join(', ')}`);
      for (const c of codes) assert.match(c, /^EMP-\d{6}$/, `formato inesperado: ${c}`);
    });

    test('empréstimo sem data prevista de devolução responde 400 (não 500)', async () => {
      const res = await post('/api/v1/loans', { responsible_id: adminId, loan_date: '2026-01-01', items: [] });
      assert.equal(res.status, 400, `deveria validar o campo: ${res.text}`);
      assert.equal(res.json.code, 'VALIDATION_ERROR');
    });

    test('ocorrências simultâneas recebem números OCR- distintos', async () => {
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, i) => post('/api/v1/occurrences', { title: `Ocorrência ${PREFIX}-${i}` }))
      );
      const created = results.filter((r) => r.status === 201);
      assert.equal(created.length, 6, `todos deveriam criar: ${JSON.stringify(results.map((r) => r.status))}`);
      const codes = created.map((r) => r.json.data.occurrence_code);
      assert.equal(new Set(codes).size, codes.length, `números repetidos: ${codes.join(', ')}`);
      for (const c of codes) assert.match(c, /^OCR-\d{6}$/, `formato inesperado: ${c}`);
    });

    test('o cliente não consegue forçar o número do empréstimo (imutável)', async () => {
      const created = await post('/api/v1/loans', loanBody());
      assert.equal(created.status, 201, `criação: ${created.text}`);
      const original = created.json.data.loan_code;

      const res = await put(`/api/v1/loans/${created.json.data.id}`, { loan_code: 'EMP-999999', status: 'Ativo' });
      assert.equal(res.status, 200, `PUT simples: ${res.text}`);
      assert.equal(res.json.data.loan_code, original, 'o servidor deve ignorar o loan_code enviado pelo cliente');
    });

    test('o cliente não consegue forçar o número da ocorrência (imutável)', async () => {
      // Título com o marcador __TEST__ para que o teardown (purge) identifique
      // este fixture mesmo se a atribuição de usuário falhar.
      const created = await post('/api/v1/occurrences', { title: `Imutável ${PREFIX}` });
      assert.equal(created.status, 201, `criação: ${created.text}`);
      const original = created.json.data.occurrence_code;

      const res = await put(`/api/v1/occurrences/${created.json.data.id}`, {
        occurrence_code: 'OCR-999999',
        severity: 'Alta',
      });
      assert.equal(res.status, 200, `PUT simples: ${res.text}`);
      assert.equal(res.json.data.occurrence_code, original, 'o servidor deve ignorar o occurrence_code enviado');
    });
  });

  /* ---------------------------------------------------------------- */
  /* Lote: duas entradas do MESMO produto sem lote vão para o mesmo lote   */
  /* ---------------------------------------------------------------- */
  describe('lote de entrada de estoque', () => {
    const runBatch = () => `LOTE-${uniq('b').slice(-6)}`;

    test('lote em branco: cada entrada vira um lote novo, sem 409', async () => {
      const fx = await createProductFixture({ tag: uniq('Lote') });
      const item = (quantity: number, batch_number = '') => ({
        product_id: fx.productId,
        product_name: 'x',
        product_code: fx.code,
        batch_number,
        manufacturing_date: '2026-01-01',
        expiration_date: '2028-01-01',
        quantity,
      });
      const entry = (i: ReturnType<typeof item>) =>
        post('/api/v1/stock/entries', { supplier_id: fx.supplierId, invoice_number: 'S/N', observations: 'teste', items: [i] });
      try {
        // O navegador mandava `L-${Date.now()}` aqui, o que repetia no mesmo
        // milissegundo e, com o índice UNIQUE (produto, lote), derrubaria a
        // transação da entrada. Com o campo em branco, o servidor gera.
        const a = await entry(item(5));
        assert.equal(a.status, 201, `primeira entrada: ${a.text}`);
        const b = await entry(item(7));
        assert.equal(b.status, 201, `segunda entrada não pode falhar por lote repetido: ${b.text}`);

        const rows = await pool().query(
          'SELECT batch_number FROM batches WHERE product_id = $1',
          [fx.productId]
        );
        assert.equal(rows.rows.length, 2, 'cada entrada sem lote deve gerar um lote distinto');
        const numbers = rows.rows.map((r: any) => r.batch_number);
        assert.equal(new Set(numbers).size, 2, `números de lote repetidos: ${numbers.join(', ')}`);
      } finally {
        await deleteProductFixture(fx);
      }
    });

    test('o MESMO número de lote recebido de novo soma quantidade, sem 409', async () => {
      const fx = await createProductFixture({ tag: uniq('Lote') });
      const batch = runBatch();
      const item = (quantity: number) => ({
        product_id: fx.productId,
        product_name: 'x',
        product_code: fx.code,
        batch_number: batch,
        manufacturing_date: '2026-01-01',
        expiration_date: '2028-01-01',
        quantity,
      });
      const entry = (i: ReturnType<typeof item>) =>
        post('/api/v1/stock/entries', { supplier_id: fx.supplierId, invoice_number: 'S/N', observations: 'teste', items: [i] });
      try {
        const a = await entry(item(5));
        assert.equal(a.status, 201, `primeira entrada: ${a.text}`);
        const b = await entry(item(7));
        assert.equal(b.status, 201, `o mesmo lote não é duplicata, é mais quantidade: ${b.text}`);

        const rows = await pool().query(
          'SELECT batch_number, SUM(quantity)::int AS qtd FROM batches WHERE product_id = $1 GROUP BY 1',
          [fx.productId]
        );
        assert.equal(rows.rows.length, 1, 'as duas entradas deveriam ter somado no MESMO lote');
        assert.equal(rows.rows[0].qtd, 12, `quantidade somada incorreta: ${rows.rows[0].qtd}`);
      } finally {
        await deleteProductFixture(fx);
      }
    });
  });

  /* ---------------------------------------------------------------- */
  /* Usuário: e-mail duplicado e NUNCA vazar o hash da senha             */
  /* ---------------------------------------------------------------- */
  describe('usuário', () => {
    const newUser = (email: string, name = 'Servidor Teste') => ({
      name,
      email,
      role: 'PROFESSOR',
      temporary_password: 'Senha#12345',
    });

    test('2. e-mail repetido responde 409 e NÃO devolve o hash da senha', async () => {
      const email = trackEmail(`${uniq('user')}@ceet.test`);
      const first = await post('/api/v1/users', newUser(email));
      assert.equal(first.status, 201, `primeiro: ${first.text}`);
      assert.equal(first.json.data?.password, undefined, 'a criação jamais devolve a senha');

      const second = await post('/api/v1/users', newUser(`  ${email.toUpperCase()} `, 'Outro Nome'));
      assert.equal(second.status, 409, `e-mail normalizado deveria colidir: ${second.text}`);
      assert.equal(second.json.code, 'DUPLICATE_USER_EMAIL');
      assert.equal(second.json.data?.password, undefined, 'o 409 jamais pode devolver o hash da senha');
      assert.equal(second.text.includes('$2'), false, 'o corpo da resposta não pode conter hash bcrypt');
    });

    test('3. e-mail com caixa diferente colide; e-mail distinto cria', async () => {
      const email = trackEmail(`${uniq('user')}@ceet.test`);
      const first = await post('/api/v1/users', newUser(email, 'Servidor A'));
      assert.equal(first.status, 201, `primeiro: ${first.text}`);

      const clash = await post('/api/v1/users', newUser(email.toUpperCase(), 'Servidor B'));
      assert.equal(clash.status, 409, `caixa diferente deveria colidir: ${clash.text}`);

      const other = trackEmail(`${uniq('user')}@ceet.test`);
      const ok = await post('/api/v1/users', newUser(other, 'Servidor C'));
      assert.equal(ok.status, 201, `e-mail distinto deveria criar: ${ok.text}`);
    });

    test('7. PUT trocando o e-mail pelo de outro usuário responde 409 sem vazar hash', async () => {
      const emailA = trackEmail(`${uniq('user')}@ceet.test`);
      const emailB = trackEmail(`${uniq('user')}@ceet.test`);
      const a = await post('/api/v1/users', newUser(emailA, 'Usuário A'));
      const b = await post('/api/v1/users', newUser(emailB, 'Usuário B'));
      assert.equal(a.status, 201, `A: ${a.text}`);
      assert.equal(b.status, 201, `B: ${b.text}`);

      const res = await put(`/api/v1/users/${b.json.data.id}`, { email: emailA });
      assert.equal(res.status, 409, `trocar para um e-mail em uso deveria dar 409: ${res.text}`);
      assert.equal(res.json.code, 'DUPLICATE_USER_EMAIL');
      assert.equal(res.json.data?.password, undefined, 'o 409 jamais pode devolver o hash da senha');
      assert.equal(res.text.includes('$2'), false, 'o corpo da resposta não pode conter hash bcrypt');
    });
  });

  /* ---------------------------------------------------------------- */
  /* Chamado de suporte: número SUP-YYYY-NNNNNN sequencial               */
  /* ---------------------------------------------------------------- */
  describe('chamado de suporte', () => {
    test('chamados simultâneos recebem números distintos', async () => {
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          post('/api/v1/support', {
            title: `Chamado ${PREFIX}-${i}`,
            description: 'Dúvida de teste',
            category: 'Dúvida',
            priority: 'Média',
            attachments: [],
          })
        )
      );
      const created = results.filter((r) => r.status === 201 || r.status === 200);
      assert.equal(created.length, 5, `todos deveriam criar: ${JSON.stringify(results.map((r) => [r.status, r.text]))}`);
      const numbers = created.map((r) => r.json.data.ticket_number);
      assert.equal(new Set(numbers).size, numbers.length, `números repetidos: ${numbers.join(', ')}`);
      for (const n of numbers) assert.match(n, /^SUP-\d{4}-\d{6}$/, `formato inesperado: ${n}`);
    });
  });
});
