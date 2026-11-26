import nodemailer from "nodemailer";
import { getPool } from "./index";
import { Actor, allowed } from "./workflows";
import { businessDay, domainError } from "../shared/stockRules";
export interface Notice {
  key: string;
  title: string;
  detail: string;
  type: string;
  target: string;
}
export async function alertsFor(actor: Actor): Promise<Notice[]> {
  const pool = getPool(),
    today = businessDay();
  const cfg = (
    await pool.query("SELECT expiration_alert_days FROM settings WHERE id=1")
  ).rows[0];
  const max = new Date(today + "T12:00:00Z");
  max.setUTCDate(max.getUTCDate() + Number(cfg?.expiration_alert_days || 30));
  const notices: Notice[] = [];
  const products = (
    await pool.query(
      "SELECT id,code,name,current_stock,minimum_stock FROM products WHERE active=true AND current_stock<=minimum_stock",
    )
  ).rows;
  for (const p of products)
    notices.push({
      key: "stock:" + p.id,
      title: p.name,
      detail: `Saldo ${p.current_stock}; mínimo ${p.minimum_stock}`,
      type: "CRITICO",
      target: "products",
    });
  const batches = (
    await pool.query(
      "SELECT b.*,p.name FROM batches b JOIN products p ON p.id=b.product_id WHERE p.active=true AND b.quantity>0 AND b.expiration_date<>$1 AND b.expiration_date<=$2",
      ["", max.toISOString().slice(0, 10)],
    )
  ).rows;
  for (const b of batches)
    notices.push({
      key: "batch:" + b.id,
      title: b.name + " / " + b.batch_number,
      detail: `Validade ${b.expiration_date}; saldo ${b.quantity}`,
      type: b.expiration_date < today ? "VENCIDO" : "A_VENCER",
      target: "products",
    });
  if (["ADMIN", "ESTOQUE", "COORDENACAO", "PROFESSOR"].includes(actor.role)) {
    const loans = (
      await pool.query(
        "SELECT * FROM loans WHERE status NOT IN ('Devolvido','Cancelado') AND expected_return_date<$1",
        [today],
      )
    ).rows;
    for (const l of loans)
      notices.push({
        key: "loan:" + l.id,
        title: l.loan_code,
        detail: "Devolução pendente desde " + l.expected_return_date,
        type: "ATRASO",
        target: "loans",
      });
  }
  if (["ADMIN", "ESTOQUE", "TECNICO"].includes(actor.role)) {
    const orders = (
      await pool.query(
        "SELECT * FROM maintenances WHERE status NOT IN ('Atendido','Cancelado','Sem reparo') AND expected_return_date<$1",
        [today],
      )
    ).rows;
    for (const m of orders)
      notices.push({
        key: "maintenance:" + m.id,
        title: "Manutenção #" + m.id,
        detail: m.reason,
        type: "MANUTENCAO",
        target: "maintenance",
      });
  }
  return notices;
}
export async function dispatchNotifications(actor: Actor) {
  allowed(actor, ["ADMIN"]);
  const cfg = (
    await getPool().query(
      "SELECT * FROM operation_records WHERE kind='notification_settings' ORDER BY id DESC LIMIT 1",
    )
  ).rows[0]?.data;
  if (!cfg?.enabled)
    return { sent: 0, skipped: true, message: "Envio por e-mail desativado." };
  if (!process.env.SMTP_HOST || !process.env.SMTP_FROM)
    domainError(
      "Configure SMTP_HOST e SMTP_FROM antes de ativar o envio.",
      "SMTP_NOT_CONFIGURED",
    );
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === "true",
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD }
      : undefined,
  });
  const users = (
    await getPool().query(
      "SELECT * FROM users WHERE active=true AND status='Ativo' AND role=ANY($1)",
      [cfg.roles || ["ADMIN", "ESTOQUE"]],
    )
  ).rows;
  let sent = 0,
    failed = 0;
  for (const user of users) {
    const alerts = await alertsFor(user);
    if (!alerts.length) continue;
    const key = businessDay() + ":" + user.id;
    const claim = (
      await getPool().query(
        "INSERT INTO notification_deliveries(notification_key,user_id,subject,status,created_at) VALUES($1,$2,$3,'Enviando',$4) ON CONFLICT(notification_key) DO UPDATE SET status='Enviando',error=NULL WHERE notification_deliveries.status='Falhou' RETURNING id",
        [
          key,
          user.id,
          "Resumo de pendências do estoque CEET",
          new Date().toISOString(),
        ],
      )
    ).rows[0];
    if (!claim) continue;
    try {
      await transport.sendMail({
        from: process.env.SMTP_FROM,
        to: user.email,
        subject: "Pendências do estoque CEET",
        text: alerts.map((a) => a.title + "\n" + a.detail).join("\n\n"),
      });
      await getPool().query(
        "UPDATE notification_deliveries SET status='Enviado' WHERE id=$1",
        [claim.id],
      );
      sent++;
    } catch (error) {
      await getPool().query(
        "UPDATE notification_deliveries SET status='Falhou',error=$1 WHERE id=$2",
        [(error as Error).message.slice(0, 300), claim.id],
      );
      failed++;
    }
  }
  return { sent, failed };
}
