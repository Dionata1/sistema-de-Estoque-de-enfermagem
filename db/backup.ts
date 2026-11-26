import crypto from "node:crypto";
import { getPool } from "./index";
import { withTransaction, upsertRows } from "./ceetStore";
import { domainError } from "../shared/stockRules";
import { OWNER_EMAIL } from "../shared/ownerRules";

export const BACKUP_TABLES = [
  "users",
  "categories",
  "manufacturers",
  "suppliers",
  "units",
  "locations",
  "class_groups",
  "students",
  "products",
  "batches",
  "patrimonies",
  "maintenances",
  "lessons",
  "loans",
  "occurrences",
  "support_tickets",
  "support_messages",
  "remote_access_requests",
  "movements",
  "entries",
  "outputs",
  "inventories",
  "audit_logs",
  "operation_records",
  "notification_deliveries",
] as const;
const q = (s: string) => '"' + s.replaceAll('"', '""') + '"';
export const checksum = (bytes: Buffer) =>
  crypto.createHash("sha256").update(bytes).digest("hex");

export async function backupSnapshot() {
  return withTransaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const database: Record<string, any> = {};
    for (const table of BACKUP_TABLES)
      database[table] = (
        await tx.query(
          `SELECT * FROM ${q(table)} ${table === "operation_records" ? "WHERE kind <> 'remote_session'" : ""} ORDER BY id`,
        )
      ).rows;
    database.settings = (await tx.query("SELECT * FROM settings WHERE id=1"))
      .rows[0] || {
      id: 1,
      institution_name: "CEET Giuseppe Altoé",
      logo: "",
      theme: "light",
      expiration_alert_days: 30,
      backup_retention_days: 30,
      fifo_mode: false,
    };
    database.files = (
      await tx.query("SELECT * FROM files ORDER BY id")
    ).rows.map((f: any) => ({
      id: Number(f.id),
      name: f.name,
      mime_type: f.mime_type,
      size: Number(f.size),
      user_id: Number(f.user_id),
      created_at: f.created_at,
      sha256: checksum(f.content),
    }));
    return {
      format: "ceet-backup-v2",
      version: "2.0.0",
      export_date: new Date().toISOString(),
      database,
    };
  });
}

export async function restoreSnapshot(snapshot: any) {
  if (snapshot?.format !== "ceet-backup-v2" || !snapshot.database)
    domainError(
      "Use uma cópia completa no formato ceet-backup-v2. Arquivos antigos só podem ser convertidos após revisão.",
      "INVALID_BACKUP",
    );
  const database = snapshot.database;
  for (const table of BACKUP_TABLES)
    if (!Array.isArray(database[table]))
      domainError("Tabela ausente no backup: " + table, "INVALID_BACKUP");
  if (
    !database.users.some(
      (u: any) =>
        u.active &&
        u.role === "ADMIN" &&
        u.status === "Ativo" &&
        String(u.password || "").startsWith("$2"),
    )
  )
    domainError(
      "A cópia deve conter um administrador ativo com senha válida.",
      "INVALID_BACKUP",
    );
  const declaredOwners = database.users.filter(
    (u: any) => u.is_owner === true,
  );
  if (declaredOwners.length > 1)
    domainError(
      "Backup inválido: mais de um proprietário declarado.",
      "INVALID_BACKUP",
    );
  if (!Array.isArray(database.files) || !database.settings)
    domainError(
      "Backup incompleto: arquivos e configurações são obrigatórios.",
      "INVALID_BACKUP",
    );
  const ids = new Set();
  for (const file of database.files) {
    if (
      ids.has(Number(file.id)) ||
      typeof file.content_base64 !== "string" ||
      !file.sha256
    )
      domainError(
        "Anexo ausente, repetido ou sem verificação.",
        "INVALID_BACKUP",
      );
    ids.add(Number(file.id));
    const bytes = Buffer.from(file.content_base64, "base64");
    if (bytes.length !== Number(file.size) || checksum(bytes) !== file.sha256)
      domainError(
        "Anexo corrompido: " + String(file.name),
        "BACKUP_CHECKSUM_MISMATCH",
      );
  }
  return withTransaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(742710)");
    const cols = (
      await tx.query(
        "SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public'",
      )
    ).rows;
    const allowed = new Map<string, Set<string>>();
    for (const c of cols) {
      if (!allowed.has(c.table_name)) allowed.set(c.table_name, new Set());
      allowed.get(c.table_name)!.add(c.column_name);
    }
    for (const table of BACKUP_TABLES)
      for (const row of database[table])
        if (
          !row ||
          !Number.isSafeInteger(Number(row.id)) ||
          Object.keys(row).some((k) => !allowed.get(table)?.has(k))
        )
          domainError("Linha incompatível em " + table, "INVALID_BACKUP");
    await tx.query("DELETE FROM backup_restore_chunks");
    await tx.query("DELETE FROM backup_restore_sessions");
    await tx.query("DELETE FROM files");
    for (const table of [...BACKUP_TABLES].reverse())
      await tx.query("DELETE FROM " + q(table));
    for (const table of BACKUP_TABLES)
      await upsertRows(table, database[table], tx);

    // Restauração é operação administrativa e não pode ser usada para promover
    // outro usuário: backups editados, antigos (sem a coluna) ou incompletos
    // nunca substituem o proprietário institucional. Quando a conta existe de
    // forma inequívoca, ela é SEMPRE o OWNER; caso contrário o flag do backup
    // é preservado (o índice parcial impede dois proprietários).
    const institutional = await tx.query(
      `SELECT "id" FROM "users"
        WHERE lower(btrim("email")) = $1
          AND "role" = 'ADMIN' AND "status" = 'Ativo' AND "active" = true
          AND "password" LIKE '$2%'`,
      [OWNER_EMAIL],
    );
    if (institutional.rows.length === 1) {
      const ownerId = Number(institutional.rows[0].id);
      await tx.query(
        'UPDATE "users" SET "is_owner" = false WHERE "is_owner" = true AND "id" <> $1',
        [ownerId],
      );
      await tx.query('UPDATE "users" SET "is_owner" = true WHERE "id" = $1', [
        ownerId,
      ]);
    } else {
      // Sem a conta institucional não há como conferir a identidade do
      // proprietário. Nenhum usuário do backup é promovido: atribuição de
      // OWNER só acontece com admin@ceet.edu.br presente e inequívoca.
      await tx.query('UPDATE "users" SET "is_owner" = false WHERE "is_owner" = true');
      console.warn(
        "[CEET-BACKUP] Restauração sem admin@ceet.edu.br: nenhum OWNER foi atribuído.",
      );
    }
    const oldVersion =
      (await tx.query("SELECT session_version FROM settings WHERE id=1"))
        .rows[0]?.session_version || 0;
    await tx.query("DELETE FROM settings");
    await upsertRows(
      "settings",
      [
        {
          ...database.settings,
          id: 1,
          session_version:
            Math.max(
              Number(oldVersion),
              Number(database.settings.session_version || 0),
            ) + 1,
        },
      ],
      tx,
    );
    for (const f of database.files)
      await tx.query(
        "INSERT INTO files(id,name,mime_type,size,content,user_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          f.id,
          f.name,
          f.mime_type,
          f.size,
          Buffer.from(f.content_base64, "base64"),
          f.user_id,
          f.created_at,
        ],
      );
    for (const table of [...BACKUP_TABLES, "files"]) {
      const seq = (
        await tx.query("SELECT pg_get_serial_sequence($1,'id') AS seq", [table])
      ).rows[0]?.seq;
      if (seq)
        await tx.query(
          `SELECT setval($1, COALESCE((SELECT MAX(id) FROM ${q(table)}),0)+1,false)`,
          [seq],
        );
    }
    for (const [table, column, sequence] of [
      ["loans", "loan_code", "loans_code_seq"],
      ["occurrences", "occurrence_code", "occurrences_code_seq"],
      ["support_tickets", "ticket_number", "support_tickets_code_seq"],
    ])
      await tx.query(
        `SELECT setval($1,COALESCE((SELECT MAX(substring(${q(column)} from '[0-9]+$')::bigint) FROM ${q(table)}),0)+1,false)`,
        [sequence],
      );
    return { restored: true, files_count: database.files.length };
  });
}
