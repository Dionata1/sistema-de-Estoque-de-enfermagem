/**
 * CEET Estoque de Enfermagem - Diagnóstico e consolidação de fabricantes duplicados.
 *
 * Uso:
 *   npx tsx scripts/dedupe-manufacturers.mts --dry-run   (só relata, não altera nada)
 *   npx tsx scripts/dedupe-manufacturers.mts             (consolida de fato)
 *
 * Contexto: o POST /api/v1/manufacturers não tinha nenhuma verificação de
 * duplicidade e a tabela `manufacturers` só tinha a PK `id`, então o mesmo
 * fabricante pôde ser cadastrado várias vezes (o DELETE endpoint apenas marca
 * `active = false`, mantendo a linha, e um novo POST criava outra). A
 * constraint definitiva (índice UNIQUE em lower(btrim(name))) só pode ser criada
 * depois que os duplicados existentes forem consolidados.
 *
 * Estratégia (conservadora e auditável):
 * - Agrupa por LOWER(BTRIM(name)) — mesma chave usada pelo índice UNIQUE.
 * - Mantém a linha de MENOR id de cada grupo (preserva o id mais antigo e,
 *   portanto, a continuidade de referências externas).
 * - Antes de apagar, REALOCA (UPDATE) as referências de products/patrimonies
 *   para a linha sobrevivente, para nunca quebrar FK nem perder vínculo.
 * - Se a linha sobrevivente estiver inativa e existir alguma linha ativa no
 *   grupo, reativa a sobrevivente (`--reactivate`, default ligado) para que o
 *   fabricante consolidado continue selecionável no cadastro de produtos.
 * - NUNCA apaga dados de outro grupo: só linhas cujo nome normalizado colide.
 * - Grava um registro em audit_logs descrevendo exatamente o que foi removido.
 */

import 'dotenv/config';
import { getPool, closePool } from '../db/index';
import type pg from 'pg';

interface Args {
  dryRun: boolean;
  reactivate: boolean;
}

function parseArgs(argv: string[]): Args {
  return {
    dryRun: argv.includes('--dry-run') || argv.includes('--report'),
    reactivate: !argv.includes('--no-reactivate'),
  };
}

interface DupGroup {
  key: string;
  ids: number[];
  refs: number;
}

const REF_TABLES: { table: string; column: string }[] = [
  { table: 'products', column: 'manufacturer_id' },
  { table: 'patrimonies', column: 'manufacturer_id' },
];

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const pool = getPool();

  const groups = await pool.query<{ key: string; ids: number[]; c: number }>(
    `SELECT LOWER(BTRIM(name)) AS key,
            ARRAY_AGG(id ORDER BY id) AS ids,
            COUNT(*)::int AS c
       FROM manufacturers
      GROUP BY 1
     HAVING COUNT(*) > 1
      ORDER BY 1`
  );

  const totalRows = await pool.query<{ c: number }>('SELECT COUNT(*)::int AS c FROM manufacturers');

  console.log('[CEET-DEDUPE] Fabricantes na tabela:', totalRows.rows[0].c);
  console.log('[CEET-DEDUPE] Grupos duplicados:', groups.rows.length);

  if (groups.rows.length === 0) {
    console.log('[CEET-DEDUPE] Nenhuma duplicata encontrada. Nada a fazer.');
    await closePool();
    return;
  }

  const dupes: DupGroup[] = [];
  for (const g of groups.rows) {
    const ids = g.ids.map(Number);
    let refs = 0;
    for (const ref of REF_TABLES) {
      const r = await pool.query<{ c: number }>(
        `SELECT COUNT(*)::int AS c FROM "${ref.table}" WHERE "${ref.column}" = ANY($1)`,
        [ids]
      );
      refs += r.rows[0].c;
    }
    dupes.push({ key: g.key, ids, refs });
    console.log(
      `[CEET-DEDUPE]   "${g.key}" -> ${g.c}x | ids: ${ids.join(', ')} | referências (products/patrimonies): ${refs}`
    );
  }

  const rowsToRemove = dupes.reduce((acc, d) => acc + d.ids.length - 1, 0);
  console.log(`[CEET-DEDUPE] Total de linhas redundantes a remover: ${rowsToRemove}`);

  if (args.dryRun) {
    console.log('[CEET-DEDUPE] Modo --dry-run: nenhuma alteração realizada.');
    await closePool();
    return;
  }

  const client: pg.PoolClient = await pool.connect();
  const removedIds: number[] = [];
  const reactivated: number[] = [];
  try {
    await client.query('BEGIN');

    for (const d of dupes) {
      const keepId = d.ids[0];
      const dropIds = d.ids.slice(1);

      // 1. Realoca referências para a linha sobrevivente (nunca quebra FK).
      for (const ref of REF_TABLES) {
        await client.query(
          `UPDATE "${ref.table}" SET "${ref.column}" = $1 WHERE "${ref.column}" = ANY($2)`,
          [keepId, dropIds]
        );
      }

      // 2. Reativa a sobrevivente se havia alguma ativa no grupo.
      if (args.reactivate) {
        const activeExists = await client.query<{ c: number }>(
          `SELECT COUNT(*)::int AS c FROM manufacturers WHERE id = ANY($1) AND active`,
          [d.ids]
        );
        if (activeExists.rows[0].c > 0) {
          const r = await client.query(
            `UPDATE manufacturers SET active = true WHERE id = $1 AND active = false`,
            [keepId]
          );
          if (r.rowCount && r.rowCount > 0) reactivated.push(keepId);
        }
      }

      // 3. Remove apenas as redundantes do próprio grupo.
      await client.query('DELETE FROM manufacturers WHERE id = ANY($1)', [dropIds]);
      removedIds.push(...dropIds);
    }

    // 4. Trilha de auditoria do que foi consolidado.
    // user_id = 0 é a convenção do sistema para ações de script/sistema
    // (audit_logs.user_id é NOT NULL, mas não tem FK para users).
    const now = new Date().toISOString();
    await client.query(
      `INSERT INTO audit_logs
         (id, user_id, user_name, user_role, ip, action, entity, entity_id, details, result, created_at)
       VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM audit_logs), 0, 'script', 'ADMIN', 'localhost',
               'DEDUPE_FABRICANTES', 'manufacturers', NULL, $1, 'SUCESSO', $2)`,
      [
        `Consolidação de fabricantes duplicados por scripts/dedupe-manufacturers.mts: ` +
          `removidos ids [${removedIds.join(', ')}], mantidos/reativados [${reactivated.join(', ')}]. ` +
          `Chave de unicidade: LOWER(BTRIM(name)).`,
        now,
      ]
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    console.error('[CEET-DEDUPE] Falha na consolidação (transação desfeita):', err);
    client.release();
    await closePool().catch(() => undefined);
    process.exit(1);
  }
  client.release();

  const after = await pool.query<{ c: number }>('SELECT COUNT(*)::int AS c FROM manufacturers');
  console.log(`[CEET-DEDUPE] Removidos ${removedIds.length} registro(s) duplicado(s).`);
  console.log(`[CEET-DEDUPE] Reativados (se necessário): ${reactivated.join(', ') || 'nenhum'}`);
  console.log(`[CEET-DEDUPE] Fabricantes restantes: ${after.rows[0].c}`);
  console.log('[CEET-DEDUPE] Agora aplique a constraint: npm run db:migrate');

  await closePool();
}

main().catch(async (err) => {
  console.error('[CEET-DEDUPE] Erro:', err instanceof Error ? err.message : err);
  await closePool().catch(() => undefined);
  process.exit(1);
});
