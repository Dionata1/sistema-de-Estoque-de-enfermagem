import { getPool } from "./index";
import { insertNewRow } from "./ceetStore";
import { transaction, allowed, audit, Actor } from "./workflows";
import { domainError, integerQuantity } from "../shared/stockRules";
const kinds = ["products", "patrimonies", "students"];
const norm = (v: any) => String(v ?? "").trim();
function keyFor(kind: string, row: any) {
  return norm(
    kind === "products"
      ? row.code
      : kind === "patrimonies"
        ? row.patrimony_code
        : row.registration_number,
  ).toLowerCase();
}
export async function previewImport(actor: Actor, body: any) {
  allowed(actor, ["ADMIN", "ESTOQUE", "COORDENACAO"]);
  const kind = body.kind;
  if (!kinds.includes(kind)) domainError("Tipo de importação inválido.");
  if (actor.role === "COORDENACAO" && kind !== "students")
    domainError("A coordenação pode importar alunos.", "FORBIDDEN", 403);
  if (!Array.isArray(body.rows) || !body.rows.length || body.rows.length > 500)
    domainError("Envie de 1 a 500 linhas por importação.");
  const existing = (await getPool().query("SELECT * FROM " + kind)).rows;
  const keys = new Set(existing.map((r) => keyFor(kind, r)));
  const seen = new Set<string>();
  const seenBarcodes = new Set<string>();
  const rows = [];
  const defaults = body.defaults || {};
  for (const [index, raw] of body.rows.entries()) {
    let status = "Novo",
      message = "",
      row: any = {};
    try {
      if (kind === "products") {
        row = {
          code: norm(raw.code),
          name: norm(raw.name),
          category_id: Number(raw.category_id || defaults.category_id),
          manufacturer_id: Number(
            raw.manufacturer_id || defaults.manufacturer_id,
          ),
          unit_id: Number(raw.unit_id || defaults.unit_id),
          location_id: Number(raw.location_id || defaults.location_id) || null,
          minimum_stock: integerQuantity(raw.minimum_stock || 0, true),
          current_stock: 0,
          barcode: norm(raw.barcode) || null,
          simulation_only: false,
          active: true,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        if (
          !row.code ||
          !row.name ||
          !row.category_id ||
          !row.manufacturer_id ||
          !row.unit_id
        )
          domainError("Informe código, nome, categoria, fabricante e unidade.");
        for (const [table, id] of [
          ["categories", row.category_id],
          ["manufacturers", row.manufacturer_id],
          ["units", row.unit_id],
          ["locations", row.location_id],
        ] as const)
          if (
            id &&
            !(
              await getPool().query(
                "SELECT id FROM " + table + " WHERE id=$1",
                [id],
              )
            ).rows.length
          )
            domainError("Referência inválida: " + table);
        if (Number(raw.current_stock || 0) !== 0)
          domainError(
            "Importe o cadastro sem saldo; registre os lotes em Entrada ou Inventário.",
          );
        if (row.barcode) {
          const barcode = row.barcode.replace(/\D/g, "");
          if (!barcode) domainError("Código de barras inválido.");
          if (
            existing.some(
              (e) => norm(e.barcode).replace(/\D/g, "") === barcode,
            ) ||
            seenBarcodes.has(barcode)
          )
            domainError("Código de barras repetido.");
          seenBarcodes.add(barcode);
        }
      } else if (kind === "patrimonies") {
        row = {
          patrimony_code: norm(raw.patrimony_code),
          name: norm(raw.name),
          condition: norm(raw.condition) || "Bom",
          status: "Disponível",
          location_id: Number(raw.location_id || defaults.location_id) || null,
          responsible_id: actor.id,
          acquisition_value: Number(raw.acquisition_value || 0),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        if (!row.patrimony_code || !row.name)
          domainError("Informe código patrimonial e nome.");
        if (
          ![
            "Novo",
            "Excelente",
            "Bom",
            "Regular",
            "Danificado",
            "Inservível",
          ].includes(row.condition)
        )
          domainError("Estado de conservação inválido.");
        if (
          !Number.isFinite(row.acquisition_value) ||
          row.acquisition_value < 0
        )
          domainError("Valor de aquisição inválido.");
        if (
          row.location_id &&
          !(
            await getPool().query("SELECT id FROM locations WHERE id=$1", [
              row.location_id,
            ])
          ).rows.length
        )
          domainError("Local inválido.");
      } else {
        row = {
          name: norm(raw.name),
          registration_number: norm(raw.registration_number),
          class_id: Number(raw.class_id || defaults.class_id) || null,
          course: norm(raw.course),
          status: "Ativo",
          created_at: new Date().toISOString(),
        };
        if (!row.name || !row.registration_number)
          domainError("Informe nome e matrícula.");
        if (
          row.class_id &&
          !(
            await getPool().query("SELECT id FROM class_groups WHERE id=$1", [
              row.class_id,
            ])
          ).rows.length
        )
          domainError("Turma inválida.");
      }
      const key = keyFor(kind, row);
      if (keys.has(key)) {
        status = "Duplicado";
        message = "Cadastro existente; será ignorado.";
      } else if (seen.has(key)) {
        status = "Duplicado";
        message = "Repetido na planilha; será ignorado.";
      }
      seen.add(key);
    } catch (e) {
      status = "Inválido";
      message = (e as Error).message;
    }
    rows.push({ line: index + 2, status, message, data: row });
  }
  const expires_at = new Date(Date.now() + 3600000).toISOString();
  const record = await insertNewRow("operation_records", {
    kind: "import_preview",
    title: "Importação " + kind,
    status: "Pendente",
    data: { kind, rows, expires_at },
    created_by: actor.id,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  return {
    id: record!.id,
    rows,
    valid: rows.filter((r) => r.status === "Novo").length,
    invalid: rows.filter((r) => r.status === "Inválido").length,
  };
}
export async function commitImport(actor: Actor, id: number) {
  allowed(actor, ["ADMIN", "ESTOQUE", "COORDENACAO"]);
  return transaction(async (tx) => {
    const record = (
      await tx.query(
        "SELECT * FROM operation_records WHERE id=$1 AND kind='import_preview' FOR UPDATE",
        [id],
      )
    ).rows[0];
    if (
      !record ||
      Number(record.created_by) !== actor.id ||
      record.status !== "Pendente" ||
      record.data.expires_at < new Date().toISOString()
    )
      domainError("Prévia expirada ou já importada.", "IMPORT_EXPIRED", 409);
    if (record.data.rows.some((r: any) => r.status === "Inválido"))
      domainError("Corrija as linhas inválidas antes de confirmar.");
    let count = 0;
    for (const row of record.data.rows) {
      if (row.status !== "Novo") continue;
      await insertNewRow(record.data.kind, row.data, tx);
      count++;
    }
    await tx.query(
      "UPDATE operation_records SET status='Importado',updated_at=$1 WHERE id=$2",
      [new Date().toISOString(), id],
    );
    await audit(
      tx,
      actor,
      "IMPORTAR_PLANILHA",
      "Importação",
      id,
      `${count} registros em ${record.data.kind}`,
    );
    return { imported: count };
  });
}
