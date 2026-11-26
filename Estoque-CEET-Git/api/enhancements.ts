import { registerRemoteRoutes } from "./remote";
import type { Express, Request, Response } from "express";
import crypto from "node:crypto";
import { getPool } from "../db/index";
import { insertNewRow, getFileContent } from "../db/ceetStore";
import { backupSnapshot, restoreSnapshot, checksum } from "../db/backup";
import {
  allowed,
  transaction,
  audit,
  listRecords,
  saveRecord,
  receivePurchase,
  runMaintenancePlans,
  transferBatch,
} from "../db/workflows";
import {
  domainError,
  assertDate,
  integerQuantity,
  businessDay,
} from "../shared/stockRules";
import { previewImport, commitImport } from "../db/importer";
import { alertsFor, dispatchNotifications } from "../db/notifications";

const actor = (req: Request) => (req as any).user;
const endpoint =
  (fn: (req: Request, res: Response) => Promise<any>) =>
  (req: Request, res: Response, next: any) =>
    Promise.resolve(fn(req, res)).catch(next);
export function registerEnhancementRoutes(app: Express) {
  registerRemoteRoutes(app);
  app.get(
    "/api/v1/workflows/:kind",
    endpoint(async (req, res) =>
      res.json({
        success: true,
        data: await listRecords(actor(req), String(req.params.kind)),
      }),
    ),
  );
  app.post(
    "/api/v1/workflows/:kind",
    endpoint(async (req, res) =>
      res
        .status(201)
        .json({
          success: true,
          data: await saveRecord(actor(req), String(req.params.kind), req.body),
        }),
    ),
  );
  app.put(
    "/api/v1/workflows/:kind/:id",
    endpoint(async (req, res) =>
      res.json({
        success: true,
        data: await saveRecord(
          actor(req),
          String(req.params.kind),
          req.body,
          Number(req.params.id),
        ),
      }),
    ),
  );
  app.post(
    "/api/v1/purchase-orders/:id/receive",
    endpoint(async (req, res) =>
      res.json({
        success: true,
        data: await receivePurchase(
          actor(req),
          Number(req.params.id),
          req.body,
        ),
      }),
    ),
  );
  app.post(
    "/api/v1/maintenance-plans/run",
    endpoint(async (req, res) =>
      res.json({ success: true, data: await runMaintenancePlans(actor(req)) }),
    ),
  );
  app.post(
    "/api/v1/stock/transfers",
    endpoint(async (req, res) =>
      res.json({
        success: true,
        data: await transferBatch(actor(req), req.body),
      }),
    ),
  );
  app.get(
    "/api/v1/stock/by-location",
    endpoint(async (req, res) => {
      const rows = (
        await getPool().query(
          `SELECT b.id AS batch_id,b.product_id,p.code,p.name,b.batch_number,b.quantity,b.expiration_date,b.location_id,l.name AS location_name,b.unit_cost,(b.quantity*b.unit_cost) AS stock_value FROM batches b JOIN products p ON p.id=b.product_id LEFT JOIN locations l ON l.id=b.location_id WHERE p.active=true ORDER BY p.name,l.name,b.expiration_date`,
        )
      ).rows;
      res.json({ success: true, data: rows });
    }),
  );
  app.get(
    "/api/v1/analytics/consumption",
    endpoint(async (req, res) => {
      allowed(actor(req), ["ADMIN", "ESTOQUE", "COORDENACAO", "PROFESSOR"]);
      const start = req.query.start ? assertDate(req.query.start) : "",
        end = req.query.end ? assertDate(req.query.end) : "";
      const rows = (
        await getPool().query(
          "SELECT l.*,c.name AS class_name FROM lessons l LEFT JOIN class_groups c ON c.id=l.class_id WHERE l.status='FINALIZADA' ORDER BY l.date DESC",
        )
      ).rows;
      const data = rows
        .filter(
          (l) =>
            (!start || l.date.slice(0, 10) >= start) &&
            (!end || l.date.slice(0, 10) <= end),
        )
        .flatMap((l) =>
          (l.items || [])
            .filter((i: any) => !i.is_patrimony)
            .map((i: any) => ({
              lesson_id: l.id,
              date: l.date,
              class_name: l.class_name,
              subject: l.subject,
              product_id: i.product_id,
              quantity: i.consumed_quantity || 0,
              cost: (i.batch_allocations || []).reduce(
                (n: number, a: any) =>
                  n + Number(a.quantity) * Number(a.unit_cost || 0),
                0,
              ),
            })),
        );
      res.json({ success: true, data });
    }),
  );
  app.put(
    "/api/v1/students/:id",
    endpoint(async (req, res) => {
      allowed(actor(req), ["ADMIN", "ESTOQUE", "COORDENACAO", "PROFESSOR"]);
      const b = req.body || {};
      if (
        !String(b.name || "").trim() ||
        !String(b.registration_number || "").trim() ||
        !["Ativo", "Inativo"].includes(b.status)
      )
        domainError("Preencha nome, matrícula e situação.");
      const row = await transaction(async (tx) => {
        const r = (
          await tx.query(
            "UPDATE students SET name=$1,registration_number=$2,class_id=$3,course=$4,status=$5 WHERE id=$6 RETURNING *",
            [
              String(b.name).trim(),
              String(b.registration_number).trim(),
              b.class_id || null,
              String(b.course || ""),
              b.status,
              Number(req.params.id),
            ],
          )
        ).rows[0];
        if (!r) domainError("Aluno não encontrado.", "NOT_FOUND", 404);
        await audit(tx, actor(req), "ALTERAR_ALUNO", "Aluno", r.id, r.name);
        return r;
      });
      res.json({ success: true, data: row });
    }),
  );
  app.post(
    "/api/v1/imports/preview",
    endpoint(async (req, res) =>
      res.json({
        success: true,
        data: await previewImport(actor(req), req.body),
      }),
    ),
  );
  app.post(
    "/api/v1/imports/:id/commit",
    endpoint(async (req, res) =>
      res.json({
        success: true,
        data: await commitImport(actor(req), Number(req.params.id)),
      }),
    ),
  );
  app.get(
    "/api/v1/notifications",
    endpoint(async (req, res) =>
      res.json({ success: true, data: await alertsFor(actor(req)) }),
    ),
  );
  app.post(
    "/api/v1/notifications/dispatch",
    endpoint(async (req, res) => {
      allowed(actor(req), ["ADMIN"]);
      res.json({
        success: true,
        data: await dispatchNotifications(actor(req)),
      });
    }),
  );
  app.post(
    "/api/v1/jobs/run",
    endpoint(async (req, res) => {
      const token = process.env.JOBS_TOKEN || "",
        given = String(req.headers.authorization || "").replace(/^Bearer /, "");
      const tokenBytes = Buffer.from(token);
      const givenBytes = Buffer.from(given);
      if (
        token.length < 32 ||
        tokenBytes.length !== givenBytes.length ||
        !crypto.timingSafeEqual(givenBytes, tokenBytes)
      )
        domainError("Acesso não autorizado.", "UNAUTHORIZED", 401);
      const user = (
        await getPool().query(
          "SELECT * FROM users WHERE id=$1 AND active=true AND status='Ativo' AND role='ADMIN'",
          [Number(process.env.JOBS_USER_ID)],
        )
      ).rows[0];
      if (!user) domainError("Administrador do agendamento não configurado.");
      res.json({
        success: true,
        data: {
          maintenances: await runMaintenancePlans(user),
          notifications: await dispatchNotifications(user),
        },
      });
    }),
  );
  // Snapshot + binary chunks avoid hosted response size limits. Bytes are checked before import.
  app.get(
    "/api/v1/backup/export",
    endpoint(async (req, res) => {
      allowed(actor(req), ["ADMIN"]);
      res.json({ success: true, data: await backupSnapshot() });
    }),
  );
  app.get(
    "/api/v1/backup/files/:id",
    endpoint(async (req, res) => {
      allowed(actor(req), ["ADMIN"]);
      const file = await getFileContent(Number(req.params.id));
      if (!file) domainError("Anexo não encontrado.", "NOT_FOUND", 404);
      const offset = integerQuantity(req.query.offset ?? 0, true),
        length = Math.min(integerQuantity(req.query.length ?? 131072), 131072);
      res.json({
        success: true,
        data: {
          offset,
          total: file.content.length,
          sha256: checksum(file.content),
          base64: file.content
            .subarray(offset, offset + length)
            .toString("base64"),
        },
      });
    }),
  );
  app.post(
    "/api/v1/backup/restore-session",
    endpoint(async (req, res) => {
      allowed(actor(req), ["ADMIN"]);
      const payload = req.body;
      if (
        payload?.format !== "ceet-backup-v2" ||
        !Array.isArray(payload.database?.files)
      )
        domainError("Backup completo v2 obrigatório.");
      if (JSON.stringify(payload).length > 3_000_000)
        domainError(
          "Para cópias com mais de 3 MB em dados cadastrais, use o restaurador local descrito no README.",
          "BACKUP_TOO_LARGE",
          413,
        );
      const id = crypto.randomUUID();
      const expires = new Date(Date.now() + 3600000).toISOString();
      await getPool().query(
        "DELETE FROM backup_restore_sessions WHERE expires_at<$1",
        [new Date().toISOString()],
      );
      await getPool().query(
        "INSERT INTO backup_restore_sessions(id,user_id,payload,expires_at) VALUES($1,$2,$3,$4)",
        [id, actor(req).id, JSON.stringify(payload), expires],
      );
      res.json({ success: true, data: { id } });
    }),
  );
  app.post(
    "/api/v1/backup/restore-session/:id/chunks",
    endpoint(async (req, res) => {
      allowed(actor(req), ["ADMIN"]);
      const session = (
        await getPool().query(
          "SELECT * FROM backup_restore_sessions WHERE id=$1 AND user_id=$2 AND expires_at>$3",
          [req.params.id, actor(req).id, new Date().toISOString()],
        )
      ).rows[0];
      if (!session)
        domainError("Sessão de restauração expirada.", "NOT_FOUND", 404);
      const b = req.body,
        file = session.payload.database.files.find(
          (f: any) => Number(f.id) === Number(b.file_id),
        );
      const index = integerQuantity(b.chunk_index, true),
        bytes = Buffer.from(String(b.base64 || ""), "base64");
      if (
        !file ||
        bytes.length > 131072 ||
        index > Math.ceil(Number(file.size) / 131072)
      )
        domainError("Bloco de arquivo inválido.");
      await getPool().query(
        "INSERT INTO backup_restore_chunks(session_id,file_id,chunk_index,content) VALUES($1,$2,$3,$4) ON CONFLICT(session_id,file_id,chunk_index) DO UPDATE SET content=excluded.content",
        [req.params.id, b.file_id, index, bytes],
      );
      res.json({ success: true });
    }),
  );
  app.post(
    "/api/v1/backup/restore-session/:id/commit",
    endpoint(async (req, res) => {
      allowed(actor(req), ["ADMIN"]);
      const session = (
        await getPool().query(
          "SELECT * FROM backup_restore_sessions WHERE id=$1 AND user_id=$2 AND expires_at>$3",
          [req.params.id, actor(req).id, new Date().toISOString()],
        )
      ).rows[0];
      if (!session)
        domainError("Sessão de restauração expirada.", "NOT_FOUND", 404);
      for (const file of session.payload.database.files) {
        const rows = (
          await getPool().query(
            "SELECT chunk_index,content FROM backup_restore_chunks WHERE session_id=$1 AND file_id=$2 ORDER BY chunk_index",
            [req.params.id, file.id],
          )
        ).rows;
        if (rows.some((c: any, i: number) => Number(c.chunk_index) !== i))
          domainError("Bloco ausente no anexo.");
        file.content_base64 = Buffer.concat(
          rows.map((r: any) => r.content),
        ).toString("base64");
      }
      res.json({ success: true, data: await restoreSnapshot(session.payload) });
    }),
  );
  app.post(
    "/api/v1/backup/restore",
    endpoint(async (req, res) => {
      allowed(actor(req), ["ADMIN"]);
      res.json({ success: true, data: await restoreSnapshot(req.body) });
    }),
  );
}
