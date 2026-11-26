import type { Express, Request, Response } from "express";
import { getPool } from "../db/index";
import { insertNewRow } from "../db/ceetStore";
import { transaction, allowed } from "../db/workflows";
import { domainError } from "../shared/stockRules";
const endpoint =
  (fn: (req: Request, res: Response) => Promise<any>) =>
  (req: Request, res: Response, next: any) =>
    Promise.resolve(fn(req, res)).catch(next);
async function check(req: Request, ticketId: number, tx: any = getPool()) {
  const user = (req as any).user,
    ticket = (
      await tx.query("SELECT * FROM support_tickets WHERE id=$1", [ticketId])
    ).rows[0];
  if (!ticket) domainError("Chamado não encontrado.", "NOT_FOUND", 404);
  if (
    Number(ticket.user_id) !== user.id &&
    !["ADMIN", "TECNICO"].includes(user.role)
  )
    domainError("Acesso não permitido.", "FORBIDDEN", 403);
  return { user, ticket };
}
export function registerRemoteRoutes(app: Express) {
  app.get(
    "/api/v1/support/:id/screen",
    endpoint(async (req, res) => {
      await check(req, Number(req.params.id));
      const row = (
        await getPool().query(
          "SELECT * FROM operation_records WHERE kind='remote_session' AND status='Ativo' AND (data->>'ticket_id')::bigint=$1 AND created_at>$2 ORDER BY id DESC LIMIT 1",
          [Number(req.params.id), new Date(Date.now() - 3600000).toISOString()],
        )
      ).rows[0];
      let iceServers = [];
      try {
        iceServers = JSON.parse(process.env.RTC_ICE_SERVERS || "[]");
      } catch {}
      res.json({ success: true, data: { session: row || null, iceServers } });
    }),
  );
  app.post(
    "/api/v1/support/:id/screen",
    endpoint(async (req, res) => {
      const result = await transaction(async (tx) => {
        const { user, ticket } = await check(req, Number(req.params.id), tx);
        if (Number(ticket.user_id) !== user.id)
          domainError(
            "Somente o solicitante pode iniciar o compartilhamento.",
            "FORBIDDEN",
            403,
          );
        const offer = req.body.offer;
        if (
          offer?.type !== "offer" ||
          typeof offer.sdp !== "string" ||
          offer.sdp.length > 100000
        )
          domainError("Oferta de conexão inválida.");
        await tx.query(
          "UPDATE operation_records SET status='Encerrado' WHERE kind='remote_session' AND (data->>'ticket_id')::bigint=$1",
          [ticket.id],
        );
        return insertNewRow(
          "operation_records",
          {
            kind: "remote_session",
            title: "Compartilhamento do chamado #" + ticket.id,
            status: "Ativo",
            data: {
              ticket_id: ticket.id,
              owner_id: user.id,
              offer,
              owner_ice: [],
              viewer_ice: [],
            },
            created_by: user.id,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          tx,
        );
      });
      res.status(201).json({ success: true, data: result });
    }),
  );
  app.put(
    "/api/v1/support/:id/screen/:sessionId",
    endpoint(async (req, res) => {
      const result = await transaction(async (tx) => {
        const { user, ticket } = await check(req, Number(req.params.id), tx);
        const session = (
          await tx.query(
            "SELECT * FROM operation_records WHERE id=$1 AND kind='remote_session' FOR UPDATE",
            [Number(req.params.sessionId)],
          )
        ).rows[0];
        if (
          !session ||
          session.status !== "Ativo" ||
          Number(session.data.ticket_id) !== Number(ticket.id) ||
          session.created_at < new Date(Date.now() - 3600000).toISOString()
        )
          domainError("Compartilhamento encerrado.", "NOT_FOUND", 404);
        const owner = Number(session.data.owner_id) === user.id;
        if (!owner) {
          allowed(user, ["ADMIN", "TECNICO"]);
          if (
            session.data.viewer_id &&
            Number(session.data.viewer_id) !== user.id
          )
            domainError(
              "Outro técnico já está acompanhando.",
              "RESOURCE_CONFLICT",
              409,
            );
          session.data.viewer_id = user.id;
        }
        if (req.body.answer) {
          if (
            owner ||
            req.body.answer.type !== "answer" ||
            typeof req.body.answer.sdp !== "string" ||
            req.body.answer.sdp.length > 100000
          )
            domainError("Resposta inválida.");
          session.data.answer = req.body.answer;
        }
        if (req.body.candidate) {
          const candidate = req.body.candidate;
          if (JSON.stringify(candidate).length > 4000)
            domainError("Candidato inválido.");
          const key = owner ? "owner_ice" : "viewer_ice";
          if (session.data[key].length >= 150)
            domainError("Limite de conexão atingido.");
          session.data[key].push(candidate);
        }
        return (
          await tx.query(
            "UPDATE operation_records SET data=$1,status=$2,updated_at=$3 WHERE id=$4 RETURNING *",
            [
              JSON.stringify(session.data),
              req.body.close ? "Encerrado" : "Ativo",
              new Date().toISOString(),
              session.id,
            ],
          )
        ).rows[0];
      });
      res.json({ success: true, data: result });
    }),
  );
}
