/**
 * Sistema de Estoque de Enfermagem CEET
 * Backend Full-Stack em Express + TypeScript + Persistência (Cap. 8, 9, 13 e 15)
 */

import "dotenv/config";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  purchaseSuggestion,
  businessDay,
  normalizeBatch,
} from "./shared/stockRules";
import { saveLesson, createLoan, updateLoan, returnLoan } from "./db/workflows";
import { registerEnhancementRoutes } from "./api/enhancements";
import express, { Request, Response, NextFunction } from "express";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import cors from "cors";
import {
  loadAll as loadAllFromPostgres,
  upsertRows,
  deleteRows,
  insertAuditLogDirect,
  insertNewRow,
  saveSettings,
  registerEntryTx,
  registerOutputTx,
  registerInventoryTx,
  consumeLessonItemsTx,
  restoreAll as restoreAllToPostgres,
  resetOperationalStock,
  deleteProductWithCascade,
  insertFileRow,
  getFileMeta,
  getFileContent,
  listFiles,
  getAllFiles,
  deleteFileRow,
  deleteAllFiles,
  insertManufacturerUnique,
  registerFailedLoginAttempt,
  revokeToken,
  isTokenRevoked,
  withTransaction,
  normalizeManufacturerName,
  isUniqueViolation,
  insertUniqueRow,
  updateUniqueRow,
  findByUniqueKey,
  nextDocumentNumber,
  keyFor,
  normalizeTextKey,
  normalizeDigitsKey,
  textKey,
  partialTextKey,
  compositeKey,
  NORM_TEXT,
  NORM_OPTIONAL,
  RAW,
  type EntityKeyName,
  type UniqueKey,
  type UniqueInsertResult,
} from "./db/ceetStore";
import { cnpjDigits, cnpjValidationMessage } from "./shared/cnpj";
import {
  ownerFlagForWrite,
  ownerProtectionError,
  type OwnerChange,
  type OwnerOperation,
} from "./shared/ownerRules";
import {
  User,
  Category,
  Manufacturer,
  Supplier,
  Unit,
  Product,
  Batch,
  StockMovement,
  AuditLog,
  Settings,
  StockEntry,
  StockOutput,
  Inventory,
  DashboardStats,
  Patrimony,
  Maintenance,
  InstitutionalLocation as Location,
  Student,
  ClassGroup,
  Lesson,
  LessonItem,
  Loan,
  LoanItem,
  Occurrence,
  SupportTicket,
  SupportMessage,
  RemoteAccessRequest,
  Attachment,
} from "./src/types";

export const app = express();
// req.ip correto atras de proxy (Vercel = 1 hop): sem isto, em producao
// todas as requisicoes chegariam com o IP do proxy e o rate-limit por IP
// viraria um balde global (10 logins / 15 min para TODOS os usuarios juntos).
// Tambem melhora a precisao do IP gravado nos logs de auditoria.
// Limite conhecido: X-Forwarded-For pode ser influenciado pelo cliente, entao
// o rate-limit por IP continua sendo barreira anti-forca-bruta oportunista,
// nao prova de identidade (o bloqueio por conta segue como protecao principal).
app.set("trust proxy", 1);
// CORS só para as origens de desenvolvimento/acesso por IP na rede local.
//
// O app é same-origin em produção (Vite no Express em dev; rewrite /api da
// Vercel em prod), portanto nenhuma origem externa precisa de CORS. Manter
// `cors()` aberto (ACAO: *) permitia que qualquer site chamasse a API a partir
// do navegador do usuário. O token vive em localStorage (não é cookie), então o
// risco prático era baixo — mas a superfície de ataque desnecessária nao deve
// ficar exposta em produção.
const isLocalOrigin = (origin: string): boolean => {
  let host: string;
  try {
    host = new URL(origin).hostname;
  } catch {
    return false;
  }
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]"
  )
    return true;
  if (host.endsWith(".local")) return true;
  return (
    /^192\.168\./.test(host) ||
    /^10\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
};
app.use(
  cors({
    origin: (origin, callback) => {
      // Sem header Origin = mesma origem, curl ou chamada serverless: liberado.
      if (!origin) return callback(null, true);
      callback(null, isLocalOrigin(origin));
    },
  }),
);
const PORT = Number(process.env.PORT || 3000);

// ==========================================
// MIDDLEWARE DE SEGURANÇA INSTITUCIONAL & LGPD (CEET) — Fase 5 Grupo 6.
//
// Posição proposital: ANTES de /api/v1, do parse de corpo e das rotas, para
// que TODAS as respostas (arquivos, health, favicon, API, 404) carreguem os
// headers. Antes ficava após /files e /health, que respondiam sem eles.
app.use((req: Request, res: Response, next: NextFunction) => {
  // Proteções contra injeção e sniffing
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("X-XSS-Protection", "1; mode=block");
  res.setHeader(
    "Strict-Transport-Security",
    "max-age=31536000; includeSubDomains",
  );
  res.setHeader("Referrer-Policy", "no-referrer-when-downgrade");
  // Política de Privacidade e Conformidade LGPD (Lei nº 13.709/2018)
  res.setHeader("X-LGPD-Compliance", "Lei-13709-2018-Protecao-de-Dados-CEET");
  res.setHeader("X-CEET-Security-Shield", "Active-Audited-RBAC");
  // CSP restritiva para SPA same-origin: nenhum script/estilo/fonte de
  // terceiro, nenhum plugin, nenhum framing externo, formularios so para a
  // propria origem. 'unsafe-inline' em script/style existe por causa do Vite
  // em dev (o HMR injeta <script type="module"> inline); o build de producao
  // nao usa inline. Sem 'unsafe-eval' em qualquer ambiente.
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'self'",
      "form-action 'self'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self' 'unsafe-inline'",
      "connect-src 'self'",
      "upgrade-insecure-requests",
    ].join("; "),
  );
  // Sensores e recursos do navegador que o app nao utiliza, negados por padrao.
  res.setHeader(
    "Permissions-Policy",
    "camera=(self), microphone=(), geolocation=(), payment=(), usb=(), display-capture=(self), fullscreen=(self)",
  );
  next();
});

// Parse de corpo ANTES do refresh da /api/v1 (Fase 5 Grupo 6): corpo inválido
// ou acima do limite é recusado com 400/413 sem custar as ~25 leituras do Neon.
app.use(express.json({ limit: "10mb" }));

// ---------------------------------------------------------------
// Robustez: Express 4 não captura rejeições de handlers async; um erro
// isolado derrubava o processo inteiro (unhandledRejection no Node 15+).
// Encaminha rejeições/throws de rota ao middleware de erro final.
// ---------------------------------------------------------------
const wrapAsyncRoute = (fn: (...args: any[]) => any) =>
  function (this: any, ...args: any[]) {
    try {
      const ret = fn.apply(this, args);
      if (ret && typeof (ret as any).catch === "function") {
        const next = args[args.length - 1];
        (ret as any).catch((err: unknown) => next(err));
      }
      return ret;
    } catch (err) {
      args[args.length - 1](err);
      return undefined;
    }
  };
for (const method of [
  "get",
  "post",
  "put",
  "delete",
  "patch",
  "all",
] as const) {
  const original = (app as any)[method].bind(app);
  (app as any)[method] = function (...args: any[]) {
    return original(
      ...args.map((a: any) =>
        typeof a === "function" ? wrapAsyncRoute(a) : a,
      ),
    );
  };
}
if (!process.env.VERCEL) {
  process.on("unhandledRejection", (reason) => {
    console.error(
      "[CEET-SERVER] Rejeição não tratada (processo mantido vivo):",
      reason,
    );
  });
  process.on("uncaughtException", (err) => {
    console.error(
      "[CEET-SERVER] Exceção não capturada (processo mantido vivo):",
      err,
    );
  });
}
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error(
    "Variável de ambiente JWT_SECRET é obrigatória. Defina JWT_SECRET no ambiente (Vercel) ou em um arquivo .env local antes de iniciar o servidor.",
  );
}
const JWT_EXPIRES_IN = "8h";
const JWT_ISSUER = "ceet-estoque-enfermagem";
const JWT_AUDIENCE = "ceet-estoque-web";

// Helper para sanitizar usuário (remover credenciais e vínculos legados) (RN-050)
function sanitizeUser(user: User) {
  const { password, temporary_password, ...sanitized } = user;

  return sanitized;
}

// Middleware de Autenticação Real (CEET-F0)
const authenticate = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      success: false,
      message: "Acesso negado. Token não fornecido.",
      code: "UNAUTHORIZED",
    });
  }

  const token = authHeader.split(" ")[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    }) as {
      id: number;
      role: User["role"];
      ver?: number;
    };
    const user = db.users.find((u) => u.id === decoded.id);

    if (!user || !user.active || user.status !== "Ativo") {
      return res.status(401).json({
        success: false,
        message: "Sessão inválida ou conta inativa.",
        code: "UNAUTHORIZED",
      });
    }

    if (Number(decoded.ver || 0) !== Number(db.settings.session_version || 0))
      return res.status(401).json({
        success: false,
        message: "Os dados foram restaurados. Entre novamente.",
        code: "SESSION_RESET",
      });

    // Troca obrigatória de senha (Fase 5 Grupo 3, server-side): com
    // must_change_password, o token só alcança o fluxo de troca
    // (change-password), a identidade mínima (me) e o logout. Todo o resto
    // recebe 403 — 401 aqui faria o frontend deslogar sozinho e o usuário
    // nunca alcançaria a troca.
    if (user.must_change_password) {
      const changeFlowPaths = [
        "/auth/change-password",
        "/auth/me",
        "/auth/logout",
      ];
      if (!changeFlowPaths.includes(req.path)) {
        return res.status(403).json({
          success: false,
          message:
            "Por segurança, você precisa definir sua nova senha pessoal antes de continuar.",
          code: "PASSWORD_CHANGE_REQUIRED",
        });
      }
    }

    // Revogação pós-logout (Fase 5 Grupo 2): o hash é comparado no Neon, então
    // vale em qualquer computador/instância. Falha de banco aqui não derruba a
    // sessão (fail-open com disponibilidade preservada; ver relatório Fase 5).
    try {
      const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
      if (await isTokenRevoked(tokenHash)) {
        return res.status(401).json({
          success: false,
          message: "Sessão encerrada. Faça login novamente.",
          code: "TOKEN_REVOKED",
        });
      }
    } catch {
      /* segue autenticado; indisponibilidade já responde 503 no middleware /api/v1 */
    }

    (req as any).user = user;
    (req as any).token = token;
    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: "Sessão expirada. Por favor, faça login novamente.",
      code: "TOKEN_EXPIRED",
    });
  }
};

// Middleware de Autorização RBAC (CEET-F0)
const authorize = (roles: User["role"][]) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    const user = (req as any).user as User;
    if (!roles.includes(user.role)) {
      await addAuditLog(
        user.id,
        user.name,
        user.role,
        req.ip || "127.0.0.1",
        "ACESSO_NEGADO",
        "Recurso",
        req.path,
        `Tentativa de acesso sem permissão [Role: ${user.role}]`,
        "FALHA",
      );
      return res.status(403).json({
        success: false,
        message:
          "Acesso negado. Você não tem permissão para realizar esta operação.",
        code: "FORBIDDEN",
      });
    }
    next();
  };
};

/**
 * Barreira de proprietário protegido. Todas as rotas administrativas que tocam
 * contas passam por aqui ANTES de qualquer escrita. O flag `is_owner` vem do
 * banco a cada requisição (refreshFromPostgres), nunca do corpo ou do JWT.
 */
async function rejectOwnerViolation(
  res: Response,
  ip: string,
  actor: User,
  target: User | undefined,
  operation: OwnerOperation,
  change: OwnerChange,
  auditAction: string,
): Promise<boolean> {
  const violation = ownerProtectionError(actor, target, operation, change);
  if (!violation) return false;
  await addAuditLog(
    actor.id,
    actor.name,
    actor.role,
    ip || "127.0.0.1",
    auditAction,
    "Usuário",
    target?.id,
    `Operação bloqueada [${violation.code}]: ${violation.message}`,
    "FALHA",
  );
  res.status(403).json({
    success: false,
    message: violation.message,
    code: violation.code,
  });
  return true;
}

// Aplicar autenticação global em todas as rotas /api/v1/*, exceto Login/Health (RN-050).
// Antes de cada request, o cache em memória é RE-sincronizado com o PostgreSQL
// (Neon = fonte de verdade) para detectar alterações de outros computadores.
app.use("/api/v1", (req: Request, res: Response, next: NextFunction) =>
  // Liveness não depende do banco: permite ao orquestrador distinguir
  // "processo executando" de "banco indisponível" (/api/v1/health é readiness).
  req.path === "/health/live"
    ? next()
    : requestState.run({ database: emptyDatabase(), baseline: {} }, async () => {
    let dbAvailable = false;
    try {
      await refreshFromPostgres();
      takeBaseline();
      dbAvailable = true;
    } catch (refreshError) {
      console.error(
        "[CEET-DB] Falha ao refrescar cache do PostgreSQL:",
        refreshError,
      );
      dbAvailable = false;
    }

    if (!dbAvailable) {
      return res.status(503).json({
        success: false,
        message:
          "Banco de dados temporariamente indisponível. Tente novamente em instantes.",
        code: "SERVICE_UNAVAILABLE",
      });
    }

    // Rotas psblicas que não exigem Token
    const publicPaths = ["/auth/login", "/health", "/jobs/run"];
    if (publicPaths.includes(req.path)) {
      return next();
    }
    await authenticate(req, res, next);
  }),
);

app.get("/api/v1/health", async (req: Request, res: Response) => {
  res.json({ success: true, message: "CEET Server Online", version: "2.0.0" });
});

// Liveness: responde 200 mesmo com o PostgreSQL fora. Não substitui /health,
// que continua sendo a verificação de prontidão (banco conectado).
app.get("/api/v1/health/live", (_req: Request, res: Response) => {
  res.json({ success: true, status: "alive", version: "2.0.0" });
});

// ==========================================
// ANEXOS EM POSTGRESQL (bytea) - armazenamento binário centralizado no Neon
// Anexos ficam fora do cache em memória: metadados via listFiles/getFileMeta,
// contéudo binário via getFileContent (nunca entra em db, que é JSON-serializado).
// ==========================================
const ALLOWED_FILE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/svg+xml",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
  "application/zip",
  "application/x-zip-compressed",
];
// 10MB: os testes exigem 400 acima de 10MB (upload maior que 10MB = 400).
const MAX_FILE_SIZE = 8 * 1024 * 1024;

app.post("/api/v1/files", async (req: Request, res: Response) => {
  const { fileName, fileType, base64 } = req.body;
  const user = (req as any).user as User;

  if (!base64 || !fileName || !fileType) {
    return res
      .status(400)
      .json({ success: false, message: "Arquivo não enviado ou corrompido." });
  }
  if (!ALLOWED_FILE_TYPES.includes(fileType)) {
    return res
      .status(400)
      .json({ success: false, message: "Tipo de arquivo não permitido." });
  }

  const base64Data = base64.split(";base64,").pop() || "";
  const buffer = Buffer.from(base64Data, "base64");
  if (buffer.length > MAX_FILE_SIZE) {
    return res.status(413).json({
      success: false,
      message: "Arquivo muito grande. Limite de 8MB excedido.",
    });
  }

  try {
    const saved = await insertFileRow({
      name: fileName,
      mime_type: fileType,
      size: buffer.length,
      content: buffer,
      user_id: user.id,
    });

    const attachment: Attachment = {
      id: String(saved.id),
      name: fileName,
      url: `/api/v1/files/${saved.id}`,
      type: fileType,
      size: buffer.length,
      user_id: user.id,
      user_name: user.name,
      created_at: new Date().toISOString(),
    };

    await addAuditLog(
      user.id,
      user.name,
      user.role,
      req.ip || "127.0.0.1",
      "UPLOAD_ARQUIVO",
      "Arquivo",
      saved.id,
      `Upload de arquivo: ${fileName} (${(buffer.length / 1024).toFixed(2)} KB)`,
    );

    res.json({ success: true, data: attachment });
  } catch (error) {
    console.error("Erro no upload:", error);
    res.status(500).json({
      success: false,
      message: "Erro interno ao processar o arquivo.",
    });
  }
});

app.get("/api/v1/files", async (req: Request, res: Response) => {
  const user = (req as any).user as User;
  const files =
    user.role === "ADMIN" ? await listFiles() : await listFiles(user.id);
  res.json({ success: true, data: files });
});

// Download seguro: so MIME inerte e conhecido pode ser exibido inline.
// Todo o resto (text/html, image/svg+xml, application/javascript,
// application/octet-stream e tipos legados vindos do restore) desce como
// attachment com Content-Type neutro: nunca executa no contexto da origem,
// mesmo com o upload permitindo SVG (usado como logo).
const INLINE_SAFE_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "text/plain",
  "text/csv",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

export interface FileDownloadHeaders {
  contentType: string;
  disposition: "inline" | "attachment";
  filename: string;
}

// Decisao pura (exportada para testes): whitelist + sanitizacao do filename
// (remove aspas, barras e quebras de linha para nao quebrar o header).
export function resolveFileDownloadHeaders(
  mimeType: unknown,
  fileName: unknown,
): FileDownloadHeaders {
  const mime = String(mimeType || "");
  const inlineSafe = INLINE_SAFE_MIME_TYPES.has(mime);
  const filename =
    String(fileName || "arquivo")
      .replace(/["\r\n\\]/g, "")
      .slice(0, 180) || "arquivo";
  return {
    contentType: inlineSafe ? mime : "application/octet-stream",
    disposition: inlineSafe ? "inline" : "attachment",
    filename,
  };
}

app.get("/api/v1/files/:id", async (req: Request, res: Response) => {
  const user = (req as any).user as User;
  const id = Number(req.params.id);
  const meta = await getFileMeta(id);
  if (!meta)
    return res
      .status(404)
      .json({ success: false, message: "Arquivo não encontrado." });
  if (user.role !== "ADMIN" && meta.user_id !== user.id) {
    return res.status(403).json({
      success: false,
      message: "Acesso negado a este arquivo.",
      code: "FORBIDDEN",
    });
  }
  const stored = await getFileContent(id);
  if (!stored)
    return res
      .status(404)
      .json({ success: false, message: "Arquivo não encontrado." });
  const dl = resolveFileDownloadHeaders(stored.mime_type, stored.name);
  res.setHeader("Content-Type", dl.contentType);
  res.setHeader("Content-Length", String(stored.size));
  res.setHeader(
    "Content-Disposition",
    `${dl.disposition}; filename="${encodeURIComponent(dl.filename)}"`,
  );
  res.send(stored.content);
});

app.delete("/api/v1/files/:id", async (req: Request, res: Response) => {
  const user = (req as any).user as User;
  const id = Number(req.params.id);
  const ip = req.ip || "127.0.0.1";
  const meta = await getFileMeta(id);
  if (!meta)
    return res
      .status(404)
      .json({ success: false, message: "Arquivo não encontrado." });
  if (user.role !== "ADMIN" && meta.user_id !== user.id) {
    return res
      .status(403)
      .json({ success: false, message: "Acesso negado.", code: "FORBIDDEN" });
  }
  await deleteFileRow(id);
  await addAuditLog(
    user.id,
    user.name,
    user.role,
    ip,
    "EXCLUIR_ARQUIVO",
    "Arquivo",
    id,
    `Exclusão de arquivo: ${meta.name}`,
  );
  res.json({ success: true, message: "Arquivo excluído com sucesso." });
});

interface CEETDatabase {
  users: User[];
  categories: Category[];
  manufacturers: Manufacturer[];
  suppliers: Supplier[];
  units: Unit[];
  products: Product[];
  batches: Batch[];
  movements: StockMovement[];
  auditLogs: AuditLog[];
  entries: StockEntry[];
  outputs: StockOutput[];
  inventories: Inventory[];
  settings: Settings;
  patrimonies: Patrimony[];
  maintenances: Maintenance[];
  locations: Location[];
  students: Student[];
  class_groups: ClassGroup[];
  lessons: Lesson[];
  loans: Loan[];
  occurrences: Occurrence[];
  support_tickets: SupportTicket[];
  support_messages: SupportMessage[];
  remote_access_requests: RemoteAccessRequest[];
}

const requestState = new AsyncLocalStorage<{
  database: CEETDatabase;
  baseline: Partial<Record<keyof CEETDatabase, TableBaseline>>;
}>();
let bootDatabase: CEETDatabase;
let bootBaseline: Partial<Record<keyof CEETDatabase, TableBaseline>> = {};
function currentDatabase() {
  return requestState.getStore()?.database || bootDatabase;
}
function setDatabase(value: CEETDatabase) {
  const state = requestState.getStore();
  if (state) state.database = value;
  else bootDatabase = value;
}
const db = new Proxy({} as CEETDatabase, {
  get: (_target, key) => Reflect.get(currentDatabase(), key),
  set: (_target, key, value) => Reflect.set(currentDatabase(), key, value),
  ownKeys: () => Reflect.ownKeys(currentDatabase()),
  getOwnPropertyDescriptor: (_target, key) => ({
    ...Object.getOwnPropertyDescriptor(currentDatabase(), key),
    configurable: true,
  }),
});
function getBaseline() {
  return requestState.getStore()?.baseline || bootBaseline;
}
function clearBaseline() {
  const state = requestState.getStore();
  if (state) state.baseline = {};
  else bootBaseline = {};
}

const DEFAULT_SETTINGS: Settings = {
  institution_name: "CEET Giuseppe Altoé",
  logo: "",
  theme: "light",
  expiration_alert_days: 30,
  backup_retention_days: 30,
  fifo_mode: true,
};

// Estado vazio usado quando o PostgreSQL está indisponível: o servidor sobe,
// porém toda a API /api/v1 responde 503 (nunca seed nem cspia local).
function emptyDatabase(): CEETDatabase {
  return {
    users: [],
    categories: [],
    manufacturers: [],
    suppliers: [],
    units: [],
    products: [],
    batches: [],
    movements: [],
    auditLogs: [],
    entries: [],
    outputs: [],
    inventories: [],
    settings: { ...DEFAULT_SETTINGS, id: 1 } as unknown as Settings,
    patrimonies: [],
    maintenances: [],
    locations: [],
    students: [],
    class_groups: [],
    lessons: [],
    loans: [],
    occurrences: [],
    support_tickets: [],
    support_messages: [],
    remote_access_requests: [],
  };
}

// Snapshot de cada request para persistir somente o que mudou (dirty diff).
interface TableBaseline {
  ids: (number | string)[];
  json: Map<string, string>;
}

function snapshotRows(rows: any[]): TableBaseline {
  const ids = rows.map((r) => r.id);
  const json = new Map(rows.map((r) => [String(r.id), JSON.stringify(r)]));
  return { ids, json };
}

function takeBaseline(): void {
  clearBaseline();
  (Object.keys(db) as (keyof CEETDatabase)[]).forEach((key) => {
    const value = db[key];
    getBaseline()[key] = Array.isArray(value)
      ? snapshotRows(value)
      : snapshotRows([value]);
  });
}

/**
 * Registra no baseline uma linha que Já foi gravada diretamente no PostgreSQL
 * por um INSERT explícito (com chave natural protegida).
 *
 * Sem isto, o próximo `saveDatabase()` veria a linha como "nova" e tentaria
 * inseri-la de novo — ou, pior, marcaria no baseline uma linha que na verdade
 * nunca entrou no banco, porque o UNIQUE recusou o INSERT.
 */
function markPersisted(
  key: keyof CEETDatabase,
  row: Record<string, unknown>,
): void {
  const table = getBaseline()[key];
  if (!table) return;
  const idKey = String(row.id);
  if (!table.json.has(idKey)) table.ids.push(row.id as number);
  table.json.set(idKey, JSON.stringify(row));
}

// Tabelas "simples" sincronizadas por diff (o restante é persistido
// explicitamente/transacionalmente em db/ceetStore.ts).
const SIMPLE_TABLES: { key: keyof CEETDatabase; table: string }[] = [
  { key: "users", table: "users" },
  { key: "categories", table: "categories" },
  { key: "manufacturers", table: "manufacturers" },
  { key: "suppliers", table: "suppliers" },
  { key: "units", table: "units" },
  { key: "locations", table: "locations" },
  { key: "class_groups", table: "class_groups" },
  { key: "students", table: "students" },
  { key: "patrimonies", table: "patrimonies" },
  { key: "maintenances", table: "maintenances" },
  { key: "lessons", table: "lessons" },
  { key: "loans", table: "loans" },
  { key: "occurrences", table: "occurrences" },
  { key: "support_tickets", table: "support_tickets" },
  { key: "support_messages", table: "support_messages" },
  { key: "remote_access_requests", table: "remote_access_requests" },
];
const SIMPLE_KEYS = new Set<string>(SIMPLE_TABLES.map((t) => String(t.key)));
// Ordem reversa para exclusão segura de FKs (filhos primeiro).
const SIMPLE_DELETE_ORDER = [...SIMPLE_TABLES].reverse();

/**
 * Recarrega o cache em memória a partir do PostgreSQL.
 *
 * O middleware de /api/v1 chama isto antes de CADA requisição, para que o Neon
 * (fonte da verdade) prevalece sobre o cache. Como `loadAll` faz 25 leituras,
 * várias requisições que chegam JUNTAS (uma tela dispara 6 a 9 leituras em
 * Promise.all) fariam 25 leituras cada uma e saturariam o pool de conexões: a
 * tela ss aparecia depois de 8 a 12 segundos.
 *
 * Requisições simultâneas passam a compartilhar UMA recarga: todas esperam a
 * mesma promessa e leem o mesmo cache recém-carregado. Nenhuma requisição passa
 * a ver dados mais antigos do que veria antes — a recarga compartilhada termina
 * antes de qualquer delas ler o cache, exatamente como a individual terminava
 * antes de lã-lo.
 */
let loadInFlight: ReturnType<typeof loadAllFromPostgres> | null = null;

function loadShared(): ReturnType<typeof loadAllFromPostgres> {
  if (!loadInFlight) {
    loadInFlight = loadAllFromPostgres().finally(() => {
      loadInFlight = null;
    });
  }
  return loadInFlight;
}

async function refreshFromPostgres(): Promise<void> {
  const loaded = await loadShared();
  setDatabase({
    users: loaded.users ?? [],
    categories: loaded.categories ?? [],
    manufacturers: loaded.manufacturers ?? [],
    suppliers: loaded.suppliers ?? [],
    units: loaded.units ?? [],
    products: loaded.products ?? [],
    batches: loaded.batches ?? [],
    movements: loaded.movements ?? [],
    auditLogs: loaded.audit_logs ?? [],
    entries: loaded.entries ?? [],
    outputs: loaded.outputs ?? [],
    inventories: loaded.inventories ?? [],
    settings: (loaded.settings
      ? { ...DEFAULT_SETTINGS, ...loaded.settings }
      : { ...DEFAULT_SETTINGS, id: 1 }) as Settings,
    patrimonies: loaded.patrimonies ?? [],
    maintenances: loaded.maintenances ?? [],
    locations: loaded.locations ?? [],
    students: loaded.students ?? [],
    class_groups: loaded.class_groups ?? [],
    lessons: loaded.lessons ?? [],
    loans: loaded.loans ?? [],
    occurrences: loaded.occurrences ?? [],
    support_tickets: loaded.support_tickets ?? [],
    support_messages: loaded.support_messages ?? [],
    remote_access_requests: loaded.remote_access_requests ?? [],
  });
}

async function loadDatabase(): Promise<void> {
  try {
    console.log("[CEET-DB] Carregando dados do PostgreSQL (Neon)...");
    await refreshFromPostgres();
    takeBaseline();

    // Migração defensiva: se alguma senha ainda estiver em texto puro, hashear.
    let hashCount = 0;
    db.users.forEach((user) => {
      if (user.password && !user.password.startsWith("$2")) {
        user.password = bcrypt.hashSync(user.password, 10);
        hashCount++;
      }
    });
    if (hashCount > 0) {
      console.log(
        `[CEET-SECURITY] ${hashCount} senhas migrando para Hash seguro...`,
      );
      await saveDatabase();
    }
  } catch (error) {
    console.error(
      "[CEET-DB] Erro ao carregar banco de dados do PostgreSQL:",
      error,
    );
    setDatabase(emptyDatabase());
    takeBaseline();
  }
}

async function saveDatabase(): Promise<void> {
  // Persistir SOMENTE o que mudou neste request (Neon = fonte de verdade),
  // TUDO dentro de UMA transação (Fase 5 Grupo 4): antes, cada INSERT/UPDATE/
  // DELETE ia em autocommit e uma falha no meio deixava o banco parcialmente
  // gravado. Agora falha intermediária = ROLLBACK total e erro 500, sem
  // estado parcial. O takeBaseline() continua ss após sucesso.
  try {
    await withTransaction(async (tx) => {
      // Settings (singleton)
      const settingsPrev = getBaseline().settings?.json.get("1");
      const settingsNow = JSON.stringify(db.settings);
      if (settingsPrev !== settingsNow) {
        await saveSettings(db.settings, tx);
      }

      // Upserts (pais primeiro, respeitando FKs)
      for (const { key, table } of SIMPLE_TABLES) {
        const prev = getBaseline()[key];
        const current = db[key] as any[];
        const changedExisting: any[] = [];
        for (const row of current) {
          const before = prev?.json.get(String(row.id));
          if (before === undefined) {
            // Linha NOVA criada neste request: o id é alocado pela SEQUENCE do
            // próprio PostgreSQL (DEFAULT nextval, migration 0004), dentro da
            // transação. O antigo max(id)+1 fazia dois computadores calcularem o
            // MESMO id ao mesmo tempo e um cadastro se perder.
            if (table === "users") row.is_owner = ownerFlagForWrite(undefined, true);
            const inserted = await insertNewRow(
              table,
              row as Record<string, unknown>,
              tx,
            );
            if (inserted) row.id = Number(inserted.id);
            else
              console.error(
                "[CEET-DB] Falha ao inserir linha nova em",
                table,
                "id",
                row.id,
              );
          } else if (before !== JSON.stringify(row)) {
            // failed_attempts é gerenciado atomicamente por registerFailedLoginAttempt
            // (UPDATE ... RETURNING no PostgreSQL). Não sobrescrever via saveDatabase
            // a menos que tenha sido alterado explicitamente (ex.: reset-password).
            const rowToUpsert = { ...row };
            if (table === "users") {
              const beforeObj = before ? JSON.parse(before) : {};
              if (beforeObj.failed_attempts === row.failed_attempts) {
                delete rowToUpsert.failed_attempts;
              }
              // Defesa central: nenhum caminho de API pode alterar a condição de
              // proprietário. O valor gravado é sempre o que já estava no banco.
              rowToUpsert.is_owner = ownerFlagForWrite(beforeObj.is_owner, false);
              row.is_owner = rowToUpsert.is_owner;
            }
            changedExisting.push(rowToUpsert);
          }
        }
        if (changedExisting.length)
          await upsertRows(table, changedExisting, tx);
      }

      // Deletes SOMENTE em ordem reversa (filhos antes dos pais, ant-FK). O
      // loop anterior fazia o mesmo delete em ordem direta: além de redundante
      // (dobro de queries), apagava pais antes dos filhos e podia violar FK.
      for (const { key, table } of SIMPLE_DELETE_ORDER) {
        const prev = getBaseline()[key];
        if (!prev) continue;
        const current = db[key] as any[];
        const curById = new Set(current.map((r) => String(r.id)));
        const goneIds = prev.ids.filter((id) => !curById.has(String(id)));
        if (goneIds.length) await deleteRows(table, goneIds, tx);
      }
    });

    takeBaseline();
  } catch (error) {
    console.error("[CEET-DB] Falha ao sincronizar com PostgreSQL:", error);
    throw error;
  }
}

// Função de auditoria (RN-010, RN-048) — Etapa 5:
// INSERT direto em audit_logs (nunca regrava todas as tabelas).
async function addAuditLog(
  userId: number,
  userName: string,
  userRole: User["role"],
  ip: string,
  action: string,
  entity: string,
  entityId: string | number | undefined,
  details: string,
  result: "SUCESSO" | "FALHA" = "SUCESSO",
): Promise<void> {
  const newLog: AuditLog = {
    id: 0,
    user_id: userId,
    user_name: userName,
    user_role: userRole,
    ip: ip || "127.0.0.1",
    action,
    entity,
    entity_id: entityId,
    details,
    result,
    created_at: new Date().toISOString(),
  };
  const saved = await insertAuditLogDirect(newLog).catch((auditError) => {
    // Auditoria não pode derrubar a operação principal: falha do INSERT é
    // registrada apenas no log do servidor (padrúo não-blokante).
    console.error(
      "[CEET-AUDIT] Falha ao gravar log de auditoria no PostgreSQL:",
      auditError,
    );
    return null;
  });
  if (saved) db.auditLogs.unshift(saved as AuditLog); // cache: últimos logs primeiro
}

// ---------------------------------------------------------------------------
// PROTE+ç+âO DE DUPLICIDADE — padrúo snico para todos os cadastros
// ---------------------------------------------------------------------------
// Cadastros repetidos nascem de trãs formas: a pessoa clica duas vezes, dois
// computadores salvam ao mesmo tempo, ou o mesmo registro é enviado de novo com
// a tela recarregada. Um `if (existing)` na aplicação não segura nenhum desses
// casos, porque entre a checagem e a gravação existe uma janela em que a outra
// requisição ainda não commitou.
//
// Por isso a garantia fica em trãs camadas, e a ordem importa:
//
//   Camada 1 (BANCO, definitiva) — índice UNIQUE em db/schema.ts. O INSERT usa
//     ON CONFLICT DO NOTHING: quem decide é o PostgreSQL, de forma atsmica. é a
//     snica camada que sobrevive a duplo clique, concorrência e bypass da API.
//   Camada 2 (API, 409) — traduz "o banco recusou" em HTTP 409 com um código
//     próprio, para o frontend poder explicar o que aconteceu em português.
//   Camada 3 (FRONTEND, UX) — botúo desabilitado durante o envio e
//     normalização antes de enviar, evitando o primeiro clique instil.
//
// A Camada 1 sozinha já impede a duplicata; as outras duas existem para o erro
// chegar ao usuário como mensagem, e não como linha duplicada ou tela travada.

/**
 * Remove credenciais de qualquer linha devolvida pela Camada 2. Vale para TODAS as
 * entidades, porque `existing` vem direto do banco: no caminho de corrida
 * (violação 23505 logo após a checagem em cache) a linha de `users` chegaria com
 * o hash bcrypt e acabaria no corpo da resposta 409. Remover aqui fecha o
 * vazamento em todos os pontos de chamada de uma vez.
 */
function stripSecrets(row: Record<string, unknown> | null | undefined) {
  if (!row) return row;
  const { password, temporary_password, ...safe } = row;
  return safe;
}

/** Resposta 409 de duplicidade, com o mesmo formato em toda a API. */
function duplicateResponse(
  res: Response,
  message: string,
  code: string,
  existing?: Record<string, unknown> | null,
) {
  const safe = stripSecrets(existing);
  return res.status(409).json({
    success: false,
    message,
    code,
    ...(safe ? { data: safe } : {}),
  });
}

/**
 * Traduz um erro lancado dentro das transacoes de estoque para resposta HTTP.
 *
 * As Tx de ceetStore lancam {status, code} (ex.: 400 PRODUCT_NOT_FOUND, 422
 * INSUFFICIENT_STOCK, 400 SUPPLIER_NOT_FOUND). Sem este helper, o throw
 * subia ao middleware final e virava 500 generico: em multi-instancia o
 * cache da rota pode estar velho e a Tx e quem tem a palavra final, entao o
 * cliente precisa receber o 400/422 dela, nao um 500. O status passa por
 * whitelist para nunca refletir um codigo arbitrario.
 */
export function respondTxError(res: Response, err: unknown) {
  const e = err as { status?: unknown; code?: unknown; message?: unknown };
  const status =
    typeof e?.status === "number" &&
    [400, 401, 403, 404, 409, 422, 429].includes(e.status)
      ? e.status
      : 500;
  const code =
    typeof e?.code === "string" && e.code ? e.code : "INTERNAL_ERROR";
  const message =
    typeof e?.message === "string" && e.message
      ? e.message
      : "Erro interno do servidor.";
  if (status === 500) {
    console.error(
      "[CEET-SERVER] Erro nao mapeado em transacao de estoque:",
      (err as Error)?.stack || err,
    );
  }
  return res.status(status).json({ success: false, message, code });
}

/**
 * Temas aceitos em Configurações. Espelha a união de `Settings['theme']` em
 * `src/types.ts`: sem esta lista, qualquer texto era gravado como tema e a
 * interface caéa no modo sem estilo ao recarregar.
 */
const SETTINGS_THEMES = ["light", "dark", "system"] as const;

/**
 * Guarda de CNPJ (RN-010): responde 400 quando o documento não tem 14 dégitos ou
 * os dégitos verificadores não conferem.
 *
 * A validação mora no BACKEND de propssito. O CNPJ é a identidade legal da
 * empresa e a coluna `suppliers.cnpj` é NOT NULL; aceitar qualquer string
 * não-vazia deixava passar números de 13 dégitos e DVs errados, e o índice UNIQUE
 * de dégitos passava a proteger um valor que nem era CNPJ.
 *
 * `required: false` (fabricante, cujo CNPJ é opcional) só valida quando há algo
 * informado, para não bloquear quem não tem CNPJ.
 *
 * Devolve `true` quando já respondeu, para o handler encerrar com
 * `return undefined` — o mesmo convenção de `createUniqueOrRespond`.
 */
function rejectInvalidCnpj(
  res: Response,
  value: unknown,
  opts: { required: boolean; field?: string },
): boolean {
  const field = opts.field ?? "cnpj";
  const raw = String(value ?? "").trim();
  if (!raw && !opts.required) return false;

  const problem = cnpjValidationMessage(raw);
  if (!problem) return false;

  res.status(400).json({
    success: false,
    message: problem,
    code: "VALIDATION_ERROR",
    errors: [{ field, message: problem }],
  });
  return true;
}

/**
 * Confere se os ids de referência enviados existem mesmo.
 *
 * Sem esta checagem, um id apagado ou digitado errado (formulário aberto antes
 * de o registro ser excluído, lista desatualizada, valor 0 vindo de um select
 * sem itens) chegava ao INSERT e o PostgreSQL respondia com violação de chave
 * estrangeira. Esse erro não é de duplicidade, então a Camada 2 não o tratava e
 * ele subia até o middleware final como **HTTP 500 "Erro interno do servidor"** —
 * sem dizer qual campo estava errado. A auditoria mediu 500 em
 * POST /patrimonies, POST /occurrences e POST /students.
 *
 * A verificação usa o cache em memória, que é re-sincronizado com o Neon no
 * inécio de cada requisição: não custa uma consulta extra ao banco.
 */
function rejectInvalidReferences(
  res: Response,
  refs: [label: string, value: unknown, rows: { id: number }[]][],
): boolean {
  for (const [label, value, rows] of refs) {
    if (value === null || value === undefined || value === "") continue;
    const id = Number(value);
    // 0 e valores não numéricos significam "não informado" nos formulários.
    if (!Number.isFinite(id) || id <= 0) continue;
    if (!rows.some((r) => Number(r.id) === id)) {
      res.status(400).json({
        success: false,
        message: `${label}: não existe registro com este identificador. Atualize a tela e escolha novamente.`,
        code: "VALIDATION_ERROR",
        errors: [
          {
            field: label.toLowerCase().replace(/\s+/g, "_"),
            message: `${label} inválido (${id}).`,
          },
        ],
      });
      return true;
    }
  }
  return false;
}

/** Descreve a duplicidade de uma entidade, para a Camada 2. */
interface DuplicateSpec {
  /** Chave natural usada para a comparação (mesma do índice UNIQUE). */
  key: EntityKeyName;
  /** Mensagem exibida ao usuário. */
  message: string;
  /** Csdigo enviado ao frontend (ex.: 'DUPLICATE_CATEGORY'). */
  code: string;
}

const DUPLICATE: Record<string, DuplicateSpec> = {
  category: {
    key: "category",
    message: "Categoria já cadastrada.",
    code: "DUPLICATE_CATEGORY",
  },
  manufacturer: {
    key: "manufacturerName",
    message: "Fabricante já cadastrado.",
    code: "DUPLICATE_MANUFACTURER",
  },
  supplierCorporateName: {
    key: "supplierCorporateName",
    message: "J+í existe um fornecedor cadastrado com esta razão social.",
    code: "DUPLICATE_SUPPLIER",
  },
  supplierCnpj: {
    key: "supplierCnpj",
    message: "J+í existe um fornecedor cadastrado com este CNPJ (RN-010).",
    code: "DUPLICATE_SUPPLIER_CNPJ",
  },
  unitName: {
    key: "unitName",
    message: "Unidade de medida já cadastrada.",
    code: "DUPLICATE_UNIT",
  },
  unitAbbreviation: {
    key: "unitAbbreviation",
    message: "J+í existe uma unidade de medida com esta sigla.",
    code: "DUPLICATE_UNIT_ABBREVIATION",
  },
  productCode: {
    key: "productCode",
    message: "J+í existe um produto cadastrado com este código (RN-001).",
    code: "DUPLICATE_CODE",
  },
  productBarcode: {
    key: "productBarcode",
    message: "J+í existe um produto cadastrado com este código de barras.",
    code: "DUPLICATE_BARCODE",
  },
  location: {
    key: "location",
    message:
      "J+í existe uma localização cadastrada com este nome, bloco e sala.",
    code: "DUPLICATE_LOCATION",
  },
  student: {
    key: "student",
    message: "J+í existe um estudante cadastrado com esta matrícula.",
    code: "DUPLICATE_STUDENT",
  },
  classGroup: {
    key: "classGroup",
    message: "J+í existe uma turma cadastrada com este nome, ano e turno.",
    code: "DUPLICATE_CLASS_GROUP",
  },
  batch: {
    key: "batch",
    message: "Este lote já está cadastrado para o produto selecionado.",
    code: "DUPLICATE_BATCH",
  },
  patrimonyCode: {
    key: "patrimonyCode",
    message: "J+í existe um patrimônio cadastrado com este código.",
    code: "DUPLICATE_PATRIMONY_CODE",
  },
  patrimonySerial: {
    key: "patrimonySerial",
    message: "J+í existe um patrimônio cadastrado com este número de série.",
    code: "DUPLICATE_PATRIMONY_SERIAL",
  },
  loanCode: {
    key: "loanCode",
    message: "J+í existe um empréstimo com este número.",
    code: "DUPLICATE_LOAN_CODE",
  },
  occurrenceCode: {
    key: "occurrenceCode",
    message: "J+í existe uma ocorrência com este número.",
    code: "DUPLICATE_OCCURRENCE_CODE",
  },
  ticketNumber: {
    key: "ticketNumber",
    message: "J+í existe um chamado aberto com este número.",
    code: "DUPLICATE_TICKET",
  },
  userEmail: {
    key: "userEmail",
    message: "J+í existe uma conta cadastrada com este e-mail institucional.",
    code: "DUPLICATE_USER_EMAIL",
  },
};

type DuplicateName = keyof typeof DUPLICATE;

/**
 * Colunas reais da tabela `patrimonies`. O PUT recebe o corpo da requisição
 * inteiro (o formulário envia o patrimônio completo), então os campos são
 * filtrados aqui: sem isso, um campo extra viraria `INSERT/UPDATE` com coluna
 * inexistente e o PostgreSQL responderia 42703.
 */
const PATRIMONY_COLUMNS = {
  id: 1,
  patrimony_code: 1,
  name: 1,
  description: 1,
  category_id: 1,
  manufacturer_id: 1,
  supplier_id: 1,
  serial_number: 1,
  acquisition_date: 1,
  acquisition_value: 1,
  condition: 1,
  status: 1,
  location_id: 1,
  responsible_id: 1,
  image_url: 1,
  images: 1,
  qr_code: 1,
  attachments: 1,
  created_at: 1,
  updated_at: 1,
} as const;

interface CreateResult<T> {
  status: "created" | "duplicate" | "error";
  row?: T;
  existing?: Record<string, unknown> | null;
  error?: unknown;
  /** Qual das chaves naturais estava ocupada (quando há mais de uma). */
  spec?: DuplicateSpec;
}

/**
 * Cadastra uma linha em uma tabela com chave natural protegida, aplicando as
 * trãs camadas de proteção.
 *
 * - `keys` pode traer mais de uma chave natural (o fornecedor tem razão social
 *   E CNPJ). Todas são conferidas; a primeira occupied que casar é a devolvida.
 * - Quando uma das chaves é PARCIAL e o dado não foi informado (ex.: produto sem
 *   código de barras), ela é ignorada — o índice parcial também não a restringe.
 */
async function createUnique<T extends Record<string, unknown>>(
  table: string,
  data: T,
  duplicateNames: DuplicateName[],
): Promise<CreateResult<T>> {
  // Chave natural que vale para esta gravação (a primeira que existir).
  const specs = duplicateNames.map((n) => DUPLICATE[n]);
  const keys: { spec: DuplicateSpec; key: UniqueKey }[] = [];
  for (const spec of specs) {
    const key = keyFor(spec.key, data);
    if (key) keys.push({ spec, key });
  }
  if (!keys.length) {
    return {
      status: "error",
      error: new Error(`Nenhuma chave natural informada para ${table}.`),
    };
  }

  // Camada 1 + Camada 2: o INSERT é atômico e o banco devolve 0 linhas quando
  // qualquer uma das chaves já está ocupada.
  const primary = keys[0].key;
  const result: UniqueInsertResult = await insertUniqueRow(
    table,
    data,
    primary,
  );

  if (result.status === "inserted")
    return { status: "created", row: result.row as T };
  if (result.status === "error")
    return { status: "error", error: result.error };

  // O banco recusou: identifica QUAL chave estava ocupada para devolver a
  // mensagem certa (o fornecedor pode colidir pela razão social ou pelo CNPJ).
  for (const { spec, key } of keys) {
    const existing = await findByUniqueKey(table, key);
    if (existing) return { status: "duplicate", existing, spec };
  }
  return { status: "duplicate", existing: null };
}

/**
 * Versão de `createUnique` que já responde 409/500, devolvendo `null` para o
 * `return` do handler quando a chamada não deve seguir adiante.
 */
async function createUniqueOrRespond<T extends Record<string, unknown>>(
  res: Response,
  table: string,
  data: T,
  duplicateNames: DuplicateName[],
  entityLabel: string,
): Promise<T | null> {
  const result = await createUnique(table, data, duplicateNames);
  if (result.status === "error") {
    console.error(
      `[CEET-UNIQUE] Falha ao cadastrar ${entityLabel}:`,
      result.error,
    );
    res.status(500).json({
      success: false,
      message: `Erro ao cadastrar ${entityLabel}.`,
      code: "CREATE_FAILED",
    });
    return null;
  }
  if (result.status === "duplicate") {
    const spec = result.spec ?? DUPLICATE[duplicateNames[0]];
    duplicateResponse(res, spec.message, spec.code, result.existing);
    return null;
  }
  return result.row as T;
}

/**
 * Camada 2 da edição: ao alterar a linha, a nova chave natural não pode estar
 * ocupada por OUTRA linha. Devolve o 409 correspondente ou `true` para seguir.
 */
async function rejectDuplicateOnUpdate(
  res: Response,
  table: string,
  id: number,
  data: Record<string, unknown>,
  duplicateNames: DuplicateName[],
): Promise<boolean> {
  for (const name of duplicateNames) {
    const spec = DUPLICATE[name];
    const key = keyFor(spec.key, data);
    if (!key) continue;
    const existing = await findByUniqueKey(table, key);
    if (existing && Number(existing.id) !== Number(id)) {
      duplicateResponse(res, spec.message, spec.code, existing);
      return true;
    }
  }
  return false;
}

/**
 * Descobre QUAL das chaves naturais foi violada, para a resposta 409 nomear o
 * campo certo ("código de barras já cadastrado" em vez de "código já
 * cadastrado"). Ss é chamado no caminho raro de erro, então o custo das consultas
 * extras não importa.
 */
async function duplicateNameFor(
  table: string,
  duplicateNames: DuplicateName[],
  data: Record<string, unknown>,
  existing: Record<string, unknown> | null,
): Promise<DuplicateName> {
  const first = duplicateNames[0];
  if (!existing) return first;
  for (const name of duplicateNames) {
    const key = keyFor(DUPLICATE[name].key, data);
    if (!key) continue;
    const found = await findByUniqueKey(table, key);
    if (found && Number(found.id) === Number(existing.id)) return name;
  }
  return first;
}

// ==========================================
// ROTAS DA API REST (/api/v1/*) - Cap. 9
// ==========================================

// 1. AUTENTICACAO (/api/v1/auth/login) - TEL-001 / UC-001 / PROMPT MESTRE CEET
// Rate-limit simples em memoria (sem dependencias), por IP, aplicado ao login
// e a troca de senha. Barreira contra brute-force oportunista por IP; o
// bloqueio por conta (5 falhas = 15 min) continua sendo a protecao principal.
// Padrao de producao: 10 req / 15 min por IP no login (override via
// LOGIN_RATE_WINDOW_MS / LOGIN_RATE_MAX_ATTEMPTS, e CHANGE_PASSWORD_* para a
// troca). Em ambiente de teste (CEET_ALLOW_DB_TESTS=1 ou NODE_ENV=test) o teto
// e 100/min: as suites logam dezenas de vezes do mesmo IP em sequencia e o
// teste "rajada por IP devolve 429" exige 429 so apos ~100 tentativas.
// Limitacao conhecida: por ser em memoria, cada instancia/serverless conta
// separado - documentado, nao silencioso.
function envPositiveInt(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}
const IS_TEST_ENV =
  process.env.CEET_ALLOW_DB_TESTS === "1" || process.env.NODE_ENV === "test";
const LOGIN_RATE_WINDOW_MS = envPositiveInt(
  "LOGIN_RATE_WINDOW_MS",
  15 * 60 * 1000,
);
const LOGIN_RATE_MAX_ATTEMPTS = envPositiveInt(
  "LOGIN_RATE_MAX_ATTEMPTS",
  IS_TEST_ENV ? 100 : 10,
);
const CHANGE_PASSWORD_RATE_WINDOW_MS = envPositiveInt(
  "CHANGE_PASSWORD_RATE_WINDOW_MS",
  15 * 60 * 1000,
);
const CHANGE_PASSWORD_RATE_MAX_ATTEMPTS = envPositiveInt(
  "CHANGE_PASSWORD_RATE_MAX_ATTEMPTS",
  IS_TEST_ENV ? 100 : 20,
);

interface IpRateLimitOptions {
  windowMs: number;
  max: number;
  message: string;
}

type ResettableIpRateLimit = ((
  req: Request,
  res: Response,
  next: NextFunction,
) => void) & {
  _reset: () => void;
};

// Fabrica exportada para testes: cada instancia tem seu proprio Map por IP.
export function createIpRateLimit({
  windowMs,
  max,
  message,
}: IpRateLimitOptions): ResettableIpRateLimit {
  const hitsByIp = new Map<string, number[]>();
  const middleware = (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || "127.0.0.1";
    const now = Date.now();
    const hits = (hitsByIp.get(ip) || []).filter((t) => now - t < windowMs);
    if (hits.length >= max) {
      res.setHeader("Retry-After", String(Math.ceil(windowMs / 1000)));
      return res.status(429).json({
        success: false,
        message,
        code: "RATE_LIMITED",
      });
    }
    hits.push(now);
    if (hitsByIp.size > 2000) {
      const oldest = hitsByIp.keys().next();
      if (!oldest.done) hitsByIp.delete(oldest.value);
    }
    hitsByIp.set(ip, hits);
    next();
  };
  const resettable = middleware as unknown as ResettableIpRateLimit;
  resettable._reset = () => hitsByIp.clear();
  return resettable;
}

const loginRateLimit = createIpRateLimit({
  windowMs: LOGIN_RATE_WINDOW_MS,
  max: LOGIN_RATE_MAX_ATTEMPTS,
  message: "Muitas tentativas de login. Aguarde 15 minutos e tente novamente.",
});
const changePasswordRateLimit = createIpRateLimit({
  windowMs: CHANGE_PASSWORD_RATE_WINDOW_MS,
  max: CHANGE_PASSWORD_RATE_MAX_ATTEMPTS,
  message: "Muitas trocas de senha. Aguarde 15 minutos e tente novamente.",
});

// Zera os contadores (gancho para testes futuros; as suites atuais nao precisam
// porque o teto de teste ja as comporta).
export function __clearAuthRateLimits(): void {
  loginRateLimit._reset();
  changePasswordRateLimit._reset();
}

app.post(
  "/api/v1/auth/login",
  loginRateLimit,
  async (req: Request, res: Response) => {
    const { email, password } = req.body;
    const ip = req.ip || req.socket.remoteAddress || "127.0.0.1";

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message:
          "Identificação (E-mail / Matrécula / Login) e senha são obrigatórios.",
        code: "VALIDATION_ERROR",
      });
    }

    const queryClean = String(email).trim().toLowerCase();
    const user = db.users.find(
      (u) =>
        u.email.toLowerCase() === queryClean ||
        (u.registration_number &&
          u.registration_number.toLowerCase() === queryClean) ||
        (queryClean === "admin" && u.role === "ADMIN"),
    );

    if (!user) {
      await addAuditLog(
        0,
        email,
        "ADMIN",
        ip,
        "LOGIN",
        "Sessão",
        undefined,
        "Tentativa de login recusada: Conta não cadastrada pelo Administrador Geral",
        "FALHA",
      );
      return res.status(401).json({
        success: false,
        message:
          "Acesso negado. Esta conta não está cadastrada. Somente o Administrador Geral pode autorizar seu acesso ao sistema.",
        code: "UNAUTHORIZED",
      });
    }

    // Verificar status do usuário (Ativo, Inativo, Bloqueado, Pendente, Afastado, Desligado)
    // Desbloqueio autom+ítico do lockout por tentativas (Fase 5 Grupo 1): se o
    // bloqueio expirou E o perfil indica lockout autom+ítico (5+ falhas com
    // locked_until definido), a conta volta a Ativo sozinha — a mensagem de
    // "tente em X minutos" promete isso. Bloqueios manuais do ADMIN (sem
    // locked_until de lockout) NUNCA são revertidos aqui.
    if (
      user.status === "Bloqueado" &&
      user.locked_until &&
      new Date(user.locked_until).getTime() <= Date.now() &&
      (user.failed_attempts || 0) >= 5
    ) {
      user.status = "Ativo";
      user.failed_attempts = 0;
      await addAuditLog(
        user.id,
        user.name,
        user.role,
        ip,
        "DESBLOQUEIO_AUTOMATICO",
        "Sessão",
        user.id,
        "Bloqueio por tentativas expirado: conta liberada automaticamente",
        "SUCESSO",
      );
      await saveDatabase();
    }

    if (user.status && user.status !== "Ativo") {
      await addAuditLog(
        user.id,
        user.name,
        user.role,
        ip,
        "LOGIN_RECUSADO",
        "Sessão",
        user.id,
        `Tentativa em conta com status [${user.status}]`,
        "FALHA",
      );
      return res.status(403).json({
        success: false,
        message: `Acesso bloqueado. O status atual da sua conta é "${user.status}". Entre em contato com o Administrador Geral do CEET para liberação.`,
        code: "ACCOUNT_INACTIVE",
      });
    }

    if (user.active === false) {
      await addAuditLog(
        user.id,
        user.name,
        user.role,
        ip,
        "LOGIN_RECUSADO",
        "Sessão",
        user.id,
        "Tentativa de login em conta desativada",
        "FALHA",
      );
      return res.status(403).json({
        success: false,
        message: "Conta desativada pelo Administrador Geral.",
        code: "ACCOUNT_DISABLED",
      });
    }

    // Verificar se conta está bloqueada (proteção anti-brute force)
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      const minLeft = Math.ceil(
        (new Date(user.locked_until).getTime() - Date.now()) / 60000,
      );
      await addAuditLog(
        user.id,
        user.name,
        user.role,
        ip,
        "LOGIN_BLOQUEADO",
        "Sessão",
        user.id,
        `Tentativa em conta temporariamente bloqueada por segurança (${minLeft} min)`,
        "FALHA",
      );
      return res.status(403).json({
        success: false,
        message: `Conta temporariamente bloqueada por segurança. Tente novamente em ${minLeft} minutos ou solicite o desbloqueio ao Administrador Geral.`,
        code: "ACCOUNT_LOCKED",
      });
    }

    // Autenticação pelo banco de credenciais próprio (bcrypt) — RN-050.
    // Contas legadas sem senha prspria exigem redefinição pelo ADMIN (fluxo reset-password).
    const isPasswordCorrect = user.password
      ? bcrypt.compareSync(password, user.password)
      : false;

    if (!isPasswordCorrect) {
      // Contador atômico no banco (Fase 5 Grupo 1): sem ele, duas tentativas
      // simult+óneas perdiam incrementos e atrasavam o bloqueio.
      // Não atualizar user.failed_attempts em memória aqui: o UPDATE atômico no
      // PostgreSQL já persistiu o valor correto. Evita race condition no
      // saveDatabase() quando múltiplas requisições concorrentes têm o mesmo
      // baseline mas valores current diferentes (1..8).
      // Em vez disso, atualizamos o baseline para refletir o valor persistido,
      // para que saveDatabase() não sobrescreva com o valor antigo (null/0).
      const attempts = await registerFailedLoginAttempt(user.id);
      user.failed_attempts = attempts;
      markPersisted("users", user as unknown as Record<string, unknown>);
      if (attempts >= 5) {
        user.status = "Bloqueado";
        user.locked_until = new Date(Date.now() + 15 * 60 * 1000).toISOString(); // Bloqueia por 15 min
        await addAuditLog(
          user.id,
          user.name,
          user.role,
          ip,
          "BLOQUEIO_SEGURANCA",
          "Sessão",
          user.id,
          "Conta bloqueada após 5 tentativas falhas seguidas",
          "FALHA",
        );
        await saveDatabase();
        return res.status(403).json({
          success: false,
          message:
            "Conta temporariamente bloqueada por segurança após 5 tentativas falhas. Tente novamente em 15 minutos ou solicite o desbloqueio ao Administrador Geral.",
          code: "ACCOUNT_LOCKED",
        });
      }
      await addAuditLog(
        user.id,
        user.name,
        user.role,
        ip,
        "LOGIN_FALHA",
        "Sessão",
        user.id,
        `Senha incorreta (Tentativa ${attempts}/5)`,
        "FALHA",
      );
      await saveDatabase();
      return res.status(401).json({
        success: false,
        message: `Senha incorreta. Restam ${Math.max(0, 5 - attempts)} tentativas antes do bloqueio da conta.`,
        code: "UNAUTHORIZED",
      });
    }

    // Sucesso: resetar falhas (locked_until = NULL real — Fase 5 Grupo 5:
    // undefined era ignorado pelo serializeRow e o bloqueio antigo persistia).
    user.failed_attempts = 0;
    user.locked_until = null;
    user.last_login = new Date().toISOString();
    await saveDatabase();

    const token = jwt.sign(
      {
        id: user.id,
        role: user.role,
        name: user.name,
        ver: Number(db.settings.session_version || 0),
      },
      JWT_SECRET,
      {
        expiresIn: JWT_EXPIRES_IN,
        algorithm: "HS256",
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      },
    );

    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "LOGIN_SUCESSO",
      "Sessão",
      user.id,
      `Login efetuado com sucesso via JWT (Perfil: ${user.role})`,
      "SUCESSO",
    );

    return res.status(200).json({
      success: true,
      message: user.must_change_password
        ? "Primeiro acesso detectado! é necess+írio cadastrar sua nova senha individual para prosseguir."
        : "Login realizado com sucesso.",
      must_change_password: Boolean(user.must_change_password),
      data: {
        accessToken: token,
        user: sanitizeUser(user),
        expiresIn: 28800, // 8h em segundos
      },
    });
  },
);

app.post("/api/v1/auth/logout", async (req: Request, res: Response) => {
  // Revoga o token atual no Neon (Fase 5 Grupo 2): a partir daqui ele é
  // recusado em qualquer computador/inst+óncia, mesmo dentro das 8h.
  const user = (req as any).user as User;
  const token = (req as any).token as string;
  const ip = req.ip || "127.0.0.1";
  try {
    const decoded = jwt.decode(token) as { exp?: number } | null;
    const expiresAt = decoded?.exp
      ? new Date(decoded.exp * 1000).toISOString()
      : new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    await revokeToken(tokenHash, user.id, expiresAt);
    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "LOGOUT",
      "Sessão",
      user.id,
      "Sessão encerrada voluntariamente (token revogado)",
      "SUCESSO",
    );
  } catch {
    /* revogação é best-effort; o cliente sempre limpa a sessão local */
  }
  res.json({ success: true, message: "Sessão encerrada." });
});

app.post(
  "/api/v1/auth/change-password",
  changePasswordRateLimit,
  async (req: Request, res: Response) => {
    const { currentPassword, newPassword } = req.body;
    const user = (req as any).user as User;
    const ip = req.ip || "127.0.0.1";

    // Validação de senha forte (ménimo 8 caracteres, maisscula, minsscula, número e caractere especial)
    const strongRegex =
      /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&#^()_+=-]).{8,}$/;
    if (!strongRegex.test(newPassword)) {
      return res.status(400).json({
        success: false,
        message:
          "A nova senha deve ter no ménimo 8 caracteres, contendo letra maisscula, minsscula, número e caractere especial (@$!%*?&).",
      });
    }

    const isCorrect = user.password
      ? bcrypt.compareSync(currentPassword, user.password)
      : false;
    if (!isCorrect) {
      return res
        .status(401)
        .json({ success: false, message: "Senha atual incorreta." });
    }
    user.password = bcrypt.hashSync(newPassword, 10);

    user.temporary_password = null;
    user.must_change_password = false;
    user.last_password_change = new Date().toISOString();
    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "ALTERAR_SENHA",
      "Usu+írio",
      user.id,
      "Alteração para nova senha forte (Conformidade Institucional CEET)",
      "SUCESSO",
    );
    await saveDatabase();

    return res.json({
      success: true,
      message: "Senha forte atualizada com segurança!",
    });
  },
);

app.get("/api/v1/auth/me", async (req: Request, res: Response) => {
  const user = (req as any).user as User;
  res.json({ success: true, data: sanitizeUser(user) });
});

// BACKUP E RESTAURA+ç+âO DO BANCO DE DADOS CEET (/api/v1/backup/*) - Protegido (RN-029)
// RESET DE ESTOQUE (RN-RESET)
app.post(
  "/api/v1/stock/reset",
  authorize(["ADMIN"]),
  async (req: Request, res: Response) => {
    const user = (req as any).user as User;
    const ip = req.ip || "127.0.0.1";

    console.log(
      `[CEET-RESET] Reset solicitado por ${user.name} (${user.email})`,
    );

    // Reset total: Deletar produtos e todo o acervo operacional
    // Usando splice para garantir que referências em outros lugares (se houver) sejam limpas
    if (db.products) db.products.splice(0, db.products.length);
    if (db.batches) db.batches.splice(0, db.batches.length);
    if (db.movements) db.movements.splice(0, db.movements.length);
    if (db.entries) db.entries.splice(0, db.entries.length);
    if (db.outputs) db.outputs.splice(0, db.outputs.length);
    if (db.inventories) db.inventories.splice(0, db.inventories.length);
    if (db.patrimonies) db.patrimonies.splice(0, db.patrimonies.length);
    if (db.loans) db.loans.splice(0, db.loans.length);
    if (db.occurrences) db.occurrences.splice(0, db.occurrences.length);
    if (db.maintenances) db.maintenances.splice(0, db.maintenances.length);

    await resetOperationalStock();
    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "RESETAR_ESTOQUE",
      "Estoque",
      0,
      `Realizou o reset total do sistema. Todos os produtos e histsricos foram excluídos.`,
    );

    console.log(
      `[CEET-RESET] Reset concluído. Itens no banco: ${db.products.length} produtos.`,
    );

    res.json({
      success: true,
      message:
        "Sistema resetado com sucesso! Todos os produtos e histsricos foram excluídos para um novo cadastro.",
    });
  },
);

// 2. PRODUTOS (/api/v1/products) - RF-001 / RN-001 a RN-005
app.get("/api/v1/products", async (req: Request, res: Response) => {
  const { search, category_id, manufacturer_id, status } = req.query;

  const includeInactive =
    req.query.include_inactive === "true" &&
    ["ADMIN", "ESTOQUE"].includes((req as any).user.role);
  let filtered = db.products.filter((p) => includeInactive || p.active);

  if (search) {
    const q = String(search).toLowerCase().trim();
    filtered = filtered.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.code.toLowerCase().includes(q) ||
        (p.location && p.location.toLowerCase().includes(q)),
    );
  }

  if (category_id && Number(category_id) > 0) {
    filtered = filtered.filter((p) => p.category_id === Number(category_id));
  }

  if (manufacturer_id && Number(manufacturer_id) > 0) {
    filtered = filtered.filter(
      (p) => p.manufacturer_id === Number(manufacturer_id),
    );
  }

  // Enriquecer com nomes de categorias, fabricantes e lotes
  const enriched = filtered.map((p) => {
    const cat = db.categories.find((c) => c.id === p.category_id);
    const man = db.manufacturers.find((m) => m.id === p.manufacturer_id);
    const uni = db.units.find((u) => u.id === p.unit_id);
    const loc = db.locations.find((l) => l.id === p.location_id);
    const productBatches = db.batches.filter(
      (b) => b.product_id === p.id && b.quantity > 0,
    );

    let status_label: "CRITICO" | "REGULAR" | "ESGOTADO" = "REGULAR";
    if (p.current_stock === 0) {
      status_label = "ESGOTADO";
    } else if (p.current_stock <= p.minimum_stock) {
      status_label = "CRITICO";
    }

    return {
      ...p,
      category_name: cat ? cat.name : "Categoria",
      category_color: cat ? cat.color : "#64748b",
      manufacturer_name: man ? man.name : "Fabricante",
      unit_abbreviation: uni ? uni.abbreviation : "UN",
      location: loc ? loc.name : p.location || "Não Definido",
      batches: productBatches,
      status_label,
    };
  });

  if (status === "CRITICO") {
    return res.json({
      success: true,
      data: enriched.filter((p) => p.status_label === "CRITICO"),
    });
  }
  if (status === "ESGOTADO") {
    return res.json({
      success: true,
      data: enriched.filter((p) => p.status_label === "ESGOTADO"),
    });
  }

  res.json({ success: true, data: enriched });
});

app.get("/api/v1/products/:id", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const p = db.products.find((prod) => prod.id === id);
  if (!p) {
    return res
      .status(404)
      .json({ success: false, message: "Produto não encontrado." });
  }
  const cat = db.categories.find((c) => c.id === p.category_id);
  const man = db.manufacturers.find((m) => m.id === p.manufacturer_id);
  const uni = db.units.find((u) => u.id === p.unit_id);
  const batches = db.batches.filter((b) => b.product_id === p.id);

  res.json({
    success: true,
    data: {
      ...p,
      category_name: cat ? cat.name : "",
      manufacturer_name: man ? man.name : "",
      unit_abbreviation: uni ? uni.abbreviation : "",
      batches,
    },
  });
});

app.post(
  "/api/v1/products",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    if (Number(req.body.current_stock || 0) !== 0)
      return res.status(400).json({
        success: false,
        message:
          "Cadastre o material sem saldo e registre sua entrada com lote.",
        code: "INITIAL_STOCK_REQUIRES_BATCH",
      });
    const {
      code,
      name,
      category_id,
      manufacturer_id,
      supplier_id,
      unit_id,
      minimum_stock,
      current_stock,
      location,
      location_id,
      barcode,
      image,
      attachments,
    } = req.body;
    const ip = req.ip || "127.0.0.1";
    const user = (req as any).user as User;
    const userId = user.id;

    if (
      !code ||
      !String(code).trim() ||
      !name ||
      !category_id ||
      !manufacturer_id ||
      !unit_id
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Os campos Csdigo, Nome, Categoria, Fabricante e Unidade são obrigatórios (RN-002, RN-003, RN-004).",
        code: "VALIDATION_ERROR",
      });
    }

    // RN-001 (código snico) e código de barras: garantidos pelo índice UNIQUE do
    // banco (products_code_lower_btrim_uidx / products_barcode_digits_uidx).
    // O ID é atribuído pela sequência do PostgreSQL, sem max(id)+1.
    const payload = {
      code: String(code).trim().toUpperCase(),
      name: String(name).trim(),
      category_id: Number(category_id),
      manufacturer_id: Number(manufacturer_id),
      supplier_id: supplier_id ? Number(supplier_id) : null,
      unit_id: Number(unit_id),
      minimum_stock: Number(minimum_stock || 10),
      current_stock: Number(current_stock || 0),
      location: location ? String(location).trim() : null,
      location_id: location_id ? Number(location_id) : null,
      barcode: barcode ? String(barcode).trim() : null,
      image: image || null,
      attachments: attachments || [],
      simulation_only: req.body.simulation_only === true,
      active: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const created = await createUniqueOrRespond(
      res,
      "products",
      payload,
      ["productCode", "productBarcode"],
      "produto",
    );
    if (!created) return undefined;

    const newProduct = created as unknown as Product;
    db.products.push(newProduct);
    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "CADASTRAR_PRODUTO",
      "Produto",
      newProduct.id,
      `Criou produto [${newProduct.code}] ${newProduct.name}`,
    );

    res.status(201).json({
      success: true,
      message: "Produto cadastrado com sucesso!",
      data: newProduct,
    });
  },
);

app.put(
  "/api/v1/products/:id",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const {
      code,
      name,
      category_id,
      manufacturer_id,
      supplier_id,
      unit_id,
      minimum_stock,
      location,
      location_id,
      barcode,
      image,
      attachments,
    } = req.body;
    const ip = req.ip || "127.0.0.1";
    const user = (req as any).user as User;
    const userId = user.id;

    const prod = db.products.find((p) => p.id === id);
    if (!prod) {
      return res
        .status(404)
        .json({ success: false, message: "Produto não encontrado." });
    }

    // Validar referências FK antes de atualizar: evita 500 genérico do PostgreSQL.
    if (
      rejectInvalidReferences(res, [
        ["Categoria", category_id, db.categories],
        ["Fabricante", manufacturer_id, db.manufacturers],
        ["Fornecedor", supplier_id, db.suppliers],
        ["Unidade", unit_id, db.units],
        ["Localização", location_id, db.locations],
      ])
    ) {
      return undefined;
    }

    // Defensive: rejeitar explicitamente NaN em campos numéricos antes de montar
    // o payload. O rejectInvalidReferences acima trata FKs inválidas, mas campos
    // como minimum_stock não passam por validação de referência — um 'abc' viraria
    // NaN e seria enviado ao banco. Aqui garantimos 400 CLEAR antes de qualquer
    // write.
    const numericFields: [string, unknown][] = [
      ["category_id", category_id],
      ["manufacturer_id", manufacturer_id],
      ["supplier_id", supplier_id],
      ["unit_id", unit_id],
      ["minimum_stock", minimum_stock],
      ["location_id", location_id],
    ];
    for (const [name, value] of numericFields) {
      // Rejeitar valores não-finitos (NaN, Infinity) ou vazios que virariam 0.
      // O rejectInvalidReferences acima pula '' (continue), mas campos como
      // minimum_stock não passam por ele — um '' vira Number('')=0 e causaria
      // violação de FK ou dado inválido no banco.
      if (
        value !== undefined &&
        value !== null &&
        (!Number.isSafeInteger(Number(value)) ||
          (name === "minimum_stock"
            ? Number(value) < 0
            : name === "supplier_id" || name === "location_id"
              ? Number(value) < 0
              : Number(value) <= 0))
      ) {
        return res.status(400).json({
          success: false,
          message: `Campo '${name}' deve ser um número v+ílido.`,
          code: "VALIDATION_ERROR",
          errors: [{ field: name, message: `${name} inválido.` }],
        });
      }
    }

    const next: Product = {
      ...prod,
      code: code !== undefined ? String(code).trim().toUpperCase() : prod.code,
      name: name !== undefined ? String(name).trim() : prod.name,
      category_id:
        category_id !== undefined ? Number(category_id) : prod.category_id,
      manufacturer_id:
        manufacturer_id !== undefined
          ? Number(manufacturer_id)
          : prod.manufacturer_id,
      supplier_id:
        supplier_id !== undefined
          ? supplier_id
            ? Number(supplier_id)
            : null
          : prod.supplier_id,
      unit_id: unit_id !== undefined ? Number(unit_id) : prod.unit_id,
      minimum_stock:
        minimum_stock !== undefined
          ? Number(minimum_stock)
          : prod.minimum_stock,
      location:
        location !== undefined
          ? location
            ? String(location).trim()
            : null
          : prod.location,
      location_id:
        location_id !== undefined
          ? location_id
            ? Number(location_id)
            : null
          : prod.location_id,
      barcode:
        barcode !== undefined
          ? barcode
            ? String(barcode).trim()
            : null
          : prod.barcode,
      image: image !== undefined ? image : prod.image,
      attachments: attachments !== undefined ? attachments : prod.attachments,
      active:
        req.body.active === undefined ? prod.active : req.body.active === true,
      simulation_only:
        req.body.simulation_only === undefined
          ? prod.simulation_only
          : req.body.simulation_only === true,
      updated_at: new Date().toISOString(),
    };

    // Editar o código (ou o código de barras) para o valor já usado por OUTRO
    // produto também é duplicidade: o índice UNIQUE do banco é a autoridade.
    if (
      await rejectDuplicateOnUpdate(
        res,
        "products",
        id,
        next as unknown as Record<string, unknown>,
        ["productCode", "productBarcode"],
      )
    ) {
      return undefined;
    }

    const {
      current_stock: _preservedStock,
      created_at: _preservedCreated,
      ...editableProduct
    } = next;
    const updated = await updateUniqueRow(
      "products",
      id,
      editableProduct as unknown as Record<string, unknown>,
      (["productCode", "productBarcode"] as DuplicateName[]).map((n) =>
        keyFor(DUPLICATE[n].key, next as unknown as Record<string, unknown>),
      ),
    );
    if (updated.status === "duplicate") {
      const blocker = await duplicateNameFor(
        "products",
        ["productCode", "productBarcode"],
        next as unknown as Record<string, unknown>,
        updated.existing,
      );
      return duplicateResponse(
        res,
        DUPLICATE[blocker].message,
        DUPLICATE[blocker].code,
        updated.existing,
      );
    }
    if (updated.status === "error") {
      console.error("[CEET-UNIQUE] Falha ao editar produto:", updated.error);
      return res.status(500).json({
        success: false,
        message: "Erro ao atualizar produto.",
        code: "UPDATE_FAILED",
      });
    }

    const idx = db.products.findIndex((p) => p.id === id);
    db.products[idx] = updated.row as unknown as Product;
    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "EDITAR_PRODUTO",
      "Produto",
      id,
      `Atualizou produto [${prod.code}] ${prod.name}`,
    );

    res.json({
      success: true,
      message: "Produto atualizado com sucesso!",
      data: db.products[idx],
    });
  },
);

app.delete(
  "/api/v1/products/:id",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id),
      user = (req as any).user as User;
    const product = db.products.find((p) => p.id === id);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Produto não encontrado." });
    await withTransaction(async (tx) => {
      await tx.query(
        "UPDATE products SET active=false,updated_at=$1 WHERE id=$2",
        [new Date().toISOString(), id],
      );
    });
    await addAuditLog(
      user.id,
      user.name,
      user.role,
      req.ip || "",
      "INATIVAR_PRODUTO",
      "Produto",
      id,
      "Produto inativado; lotes e histórico preservados.",
    );
    res.json({
      success: true,
      message: "Produto inativado. O histórico foi preservado.",
    });
  },
);

// 3. CATEGORIAS (/api/v1/categories) - RF-002
app.get("/api/v1/categories", async (_req: Request, res: Response) => {
  const enriched = db.categories.map((c) => ({
    ...c,
    products_count: db.products.filter(
      (p) => p.category_id === c.id && p.active,
    ).length,
  }));
  res.json({ success: true, data: enriched });
});

app.post(
  "/api/v1/categories",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const { name, description, color, icon } = req.body;
    if (!name || !String(name).trim()) {
      return res
        .status(400)
        .json({ success: false, message: "Nome da categoria é obrigatsrio." });
    }

    // Categoria duplicada: garantida por categories_name_lower_btrim_uidx.
    // Soft-delete Não libera o nome — "Eletrsnicos" inativado ainda bloqueia.
    const payload = {
      name: String(name).trim(),
      description: description || "",
      color: color || "#3b82f6",
      icon: icon || "Folder",
      active: true,
      created_at: new Date().toISOString(),
    };
    const created = await createUniqueOrRespond(
      res,
      "categories",
      payload,
      ["category"],
      "categoria",
    );
    if (!created) return undefined;

    const newCat = created as unknown as Category;
    db.categories.push(newCat);
    markPersisted("categories", newCat as unknown as Record<string, unknown>);
    res.status(201).json({
      success: true,
      message: "Categoria cadastrada com sucesso!",
      data: newCat,
    });
  },
);

app.put(
  "/api/v1/categories/:id",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const { name, description, color, active } = req.body;
    const idx = db.categories.findIndex((c) => c.id === id);
    if (idx === -1)
      return res
        .status(404)
        .json({ success: false, message: "Categoria não encontrada." });

    if (name !== undefined && !String(name).trim()) {
      return res.status(400).json({ success: false, message: "Nome da categoria é obrigatório.", code: "VALIDATION_ERROR" });
    }
    const next: Category = {
      ...db.categories[idx],
      name: name !== undefined ? String(name).trim() : db.categories[idx].name,
      description:
        description !== undefined
          ? description
          : db.categories[idx].description,
      color: color !== undefined ? color : db.categories[idx].color,
      active: active !== undefined ? active : db.categories[idx].active,
    };

    if (
      await rejectDuplicateOnUpdate(
        res,
        "categories",
        id,
        next as unknown as Record<string, unknown>,
        ["category"],
      )
    ) {
      return undefined;
    }

    const updated = await updateUniqueRow(
      "categories",
      id,
      next as unknown as Record<string, unknown>,
      keyFor("category", next as unknown as Record<string, unknown>),
    );
    if (updated.status === "duplicate") {
      return duplicateResponse(
        res,
        DUPLICATE.category.message,
        DUPLICATE.category.code,
        updated.existing,
      );
    }
    if (updated.status === "error") {
      console.error("[CEET-UNIQUE] Falha ao editar categoria:", updated.error);
      return res.status(500).json({
        success: false,
        message: "Erro ao atualizar categoria.",
        code: "UPDATE_FAILED",
      });
    }

    db.categories[idx] = updated.row as unknown as Category;
    markPersisted("categories", updated.row);
    res.json({
      success: true,
      message: "Categoria atualizada com sucesso!",
      data: db.categories[idx],
    });
  },
);

app.delete(
  "/api/v1/categories/:id",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const idx = db.categories.findIndex((c) => c.id === id);
    if (idx === -1)
      return res
        .status(404)
        .json({ success: false, message: "Categoria não encontrada." });

    // Inativação ao invés de exclusão física para manter integridade
    db.categories[idx].active = false;
    await saveDatabase();
    res.json({ success: true, message: "Categoria inativada com sucesso." });
  },
);

// 4. FABRICANTES (/api/v1/manufacturers) - RF-003
//
// Unicidade do nome: "Fabricante ABC", " fabricante abc " e "FABRICANTE ABC"
// são o MESMO fabricante. A garantia DEFINITIVA é o índice UNIQUE
// `manufacturers_name_lower_btrim_uidx` em lower(btrim(name)) no PostgreSQL —
// a checagem abaixo é apenas para dar uma mensagem amigável, já que duas
// requisiotações simult+óneas (duplo clique) podem passar por ela.
const DUPLICATE_MANUFACTURER_MESSAGE = "Fabricante já cadastrado.";

app.get("/api/v1/manufacturers", async (_req: Request, res: Response) => {
  res.json({ success: true, data: db.manufacturers });
});

app.post(
  "/api/v1/manufacturers",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const { name, cnpj, phone, email, address, country } = req.body;
    if (!name || !String(name).trim()) {
      return res
        .status(400)
        .json({ success: false, message: "Nome do fabricante é obrigatsrio." });
    }
    // O CNPJ do fabricante é opcional (coluna anul+ível): ss entra na validação
    // quando informado, mas se informado precisa ser um CNPJ de verdade.
    if (rejectInvalidCnpj(res, cnpj, { required: false })) return undefined;
    const normalizedName = normalizeManufacturerName(String(name));

    // Camada 1 (UX): resposta imediata e amig+ível quando o nome já existe.
    const alreadyThere = db.manufacturers.find(
      (m) => normalizeManufacturerName(m.name) === normalizedName,
    );
    if (alreadyThere) {
      return res.status(409).json({
        success: false,
        message: DUPLICATE_MANUFACTURER_MESSAGE,
        code: "DUPLICATE_MANUFACTURER",
        data: alreadyThere,
      });
    }

    // Camada 2 (DEFINITIVA): o INSERT é atômico e o próprio PostgreSQL recusa a
    // duplicata pelo índice UNIQUE. Nenhuma checagem if (existing) é necess+íria
    // aqui para a segurança — ela existe ss para a mensagem.
    const result = await insertManufacturerUnique({
      name: String(name).trim(),
      cnpj: cnpj ? cnpjDigits(cnpj) : null,
      phone: phone || null,
      email: email || null,
      address: address || null,
      country: country || "Brasil",
      active: true,
    });

    if (result.status === "duplicate") {
      return res.status(409).json({
        success: false,
        message: DUPLICATE_MANUFACTURER_MESSAGE,
        code: "DUPLICATE_MANUFACTURER",
        data: result.existing ?? undefined,
      });
    }
    if (result.status === "error") {
      console.error(
        "[CEET-MANUFACTURERS] Falha ao inserir fabricante:",
        result.error,
      );
      return res
        .status(500)
        .json({ success: false, message: "Erro ao cadastrar fabricante." });
    }

    const saved = result.row as unknown as Manufacturer;
    // Espelha no cache em memória (o próximo request re-sincroniza do PostgreSQL).
    db.manufacturers.push(saved);
    res.status(201).json({
      success: true,
      message: "Fabricante adicionado com sucesso!",
      data: saved,
    });
  },
);

app.put(
  "/api/v1/manufacturers/:id",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const idx = db.manufacturers.findIndex((m) => m.id === id);
    if (idx === -1)
      return res
        .status(404)
        .json({ success: false, message: "Fabricante não encontrado." });

    // Renomear para o nome normalizado de outro fabricante também é bloqueado
    // (o índice UNIQUE do banco recusaria o UPDATE; aqui a mensagem é amig+ível).
    if (req.body?.name !== undefined) {
      const newName = String(req.body.name).trim();
      if (!newName) {
        return res.status(400).json({
          success: false,
          message: "Nome do fabricante é obrigatsrio.",
        });
      }
      const normalizedNewName = normalizeManufacturerName(newName);
      const clash = db.manufacturers.find(
        (m) =>
          m.id !== id &&
          normalizeManufacturerName(m.name) === normalizedNewName,
      );
      if (clash) {
        return res.status(409).json({
          success: false,
          message: DUPLICATE_MANUFACTURER_MESSAGE,
          code: "DUPLICATE_MANUFACTURER",
          data: clash,
        });
      }
    }

    const previous = { ...db.manufacturers[idx] };
    db.manufacturers[idx] = { ...db.manufacturers[idx], ...req.body, id };
    try {
      await saveDatabase();
    } catch (error) {
      // O índice UNIQUE do banco é a autoridade: se ele recusar, a duplicata
      // não existe e o cache em memória precisa voltar ao estado anterior.
      // Restaura a linha INTEIRA (não ss o nome), senão os demais campos editados
      // neste PUT permaneceriam alterados no cache sem terem sido gravados.
      db.manufacturers[idx] = previous;
      if (isUniqueViolation(error)) {
        return res.status(409).json({
          success: false,
          message: DUPLICATE_MANUFACTURER_MESSAGE,
          code: "DUPLICATE_MANUFACTURER",
        });
      }
      throw error;
    }
    res.json({
      success: true,
      message: "Fabricante atualizado com sucesso!",
      data: db.manufacturers[idx],
    });
  },
);

app.delete(
  "/api/v1/manufacturers/:id",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const idx = db.manufacturers.findIndex((m) => m.id === id);
    if (idx === -1)
      return res
        .status(404)
        .json({ success: false, message: "Fabricante não encontrado." });

    db.manufacturers[idx].active = false;
    await saveDatabase();
    res.json({ success: true, message: "Fabricante inativado com sucesso." });
  },
);

// 5. FORNECEDORES (/api/v1/suppliers) - RF-004
app.get("/api/v1/suppliers", async (_req: Request, res: Response) => {
  res.json({ success: true, data: db.suppliers.filter((s) => s.active) });
});

app.post(
  "/api/v1/suppliers",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const { corporate_name, trade_name, cnpj, phone, email, address } =
      req.body;
    if (
      !corporate_name ||
      !String(corporate_name).trim() ||
      !cnpj ||
      !String(cnpj).trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Razúo social e CNPJ são obrigatórios.",
        code: "VALIDATION_ERROR",
      });
    }

    // RN-010: o CNPJ precisa ser um documento v+ílido (14 dégitos + 2 DVs). Sem esta
    // guarda o banco aceitava "12.345.678/0001-9" e o índice UNIQUE de dégitos
    // passava a proteger um número que não é CNPJ.
    if (rejectInvalidCnpj(res, cnpj, { required: true })) return undefined;

    // O fornecedor tem DUAS chaves naturais: razão social e CNPJ (RN-010).
    // Ambas são índices UNIQUE, comparando sem caixa/espa+ºos na razão social e
    // apenas por dégitos no CNPJ — "12.345.678/0001-90" e "12345678000190" são
    // o mesmo fornecedor.
    const payload = {
      corporate_name: String(corporate_name).trim(),
      trade_name: trade_name
        ? String(trade_name).trim()
        : String(corporate_name).trim(),
      // Gravado ss com dégitos: é assim que a empresa se identifica no cadastro e
      // é o que o índice `suppliers_cnpj_digits_uidx` compara.
      cnpj: cnpjDigits(cnpj),
      phone: phone || null,
      email: email || null,
      address: address || null,
      active: true,
    };
    const created = await createUniqueOrRespond(
      res,
      "suppliers",
      payload,
      ["supplierCnpj", "supplierCorporateName"],
      "fornecedor",
    );
    if (!created) return undefined;

    const newSup = created as unknown as Supplier;
    db.suppliers.push(newSup);
    markPersisted("suppliers", newSup as unknown as Record<string, unknown>);
    res.status(201).json({
      success: true,
      message: "Fornecedor cadastrado com sucesso!",
      data: newSup,
    });
  },
);

app.put(
  "/api/v1/suppliers/:id",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const idx = db.suppliers.findIndex((s) => s.id === id);
    if (idx === -1)
      return res
        .status(404)
        .json({ success: false, message: "Fornecedor não encontrado." });

    const { corporate_name, trade_name, cnpj, phone, email, address, active } =
      req.body;

    // Ss valida quando o campo vem no corpo: no PUT os demais campos mantêm o valor
    // já gravado, e um CNPJ em branco não pode ser aceito (a coluna é NOT NULL e é a
    // identidade do fornecedor).
    if (cnpj !== undefined && rejectInvalidCnpj(res, cnpj, { required: true }))
      return undefined;

    const current = db.suppliers[idx];
    const next: Supplier = {
      ...current,
      corporate_name:
        corporate_name !== undefined
          ? String(corporate_name).trim()
          : current.corporate_name,
      trade_name:
        trade_name !== undefined
          ? String(trade_name).trim()
          : current.trade_name,
      cnpj: cnpj !== undefined ? cnpjDigits(cnpj) : current.cnpj,
      phone: phone !== undefined ? phone : current.phone,
      email: email !== undefined ? email : current.email,
      address: address !== undefined ? address : current.address,
      active: active !== undefined ? active : current.active,
    };

    if (
      await rejectDuplicateOnUpdate(
        res,
        "suppliers",
        id,
        next as unknown as Record<string, unknown>,
        ["supplierCnpj", "supplierCorporateName"],
      )
    ) {
      return undefined;
    }

    const updated = await updateUniqueRow(
      "suppliers",
      id,
      next as unknown as Record<string, unknown>,
      (["supplierCnpj", "supplierCorporateName"] as DuplicateName[]).map((n) =>
        keyFor(DUPLICATE[n].key, next as unknown as Record<string, unknown>),
      ),
    );
    if (updated.status === "duplicate") {
      const blocker = await duplicateNameFor(
        "suppliers",
        ["supplierCnpj", "supplierCorporateName"],
        next as unknown as Record<string, unknown>,
        updated.existing,
      );
      return duplicateResponse(
        res,
        DUPLICATE[blocker].message,
        DUPLICATE[blocker].code,
        updated.existing,
      );
    }
    if (updated.status === "error") {
      console.error("[CEET-UNIQUE] Falha ao editar fornecedor:", updated.error);
      return res.status(500).json({
        success: false,
        message: "Erro ao atualizar fornecedor.",
        code: "UPDATE_FAILED",
      });
    }

    db.suppliers[idx] = updated.row as unknown as Supplier;
    markPersisted("suppliers", updated.row);
    res.json({
      success: true,
      message: "Fornecedor atualizado com sucesso!",
      data: db.suppliers[idx],
    });
  },
);

app.delete(
  "/api/v1/suppliers/:id",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const idx = db.suppliers.findIndex((s) => s.id === id);
    if (idx === -1)
      return res
        .status(404)
        .json({ success: false, message: "Fornecedor não encontrado." });

    db.suppliers[idx].active = false;
    await saveDatabase();
    res.json({ success: true, message: "Fornecedor inativado com sucesso." });
  },
);

// 6. UNIDADES DE MEDIDA (/api/v1/units)
// Duas chaves naturais: o nome ("Un") e a sigla ("UN") — índices
// units_name_lower_btrim_uidx e units_abbreviation_lower_btrim_uidx.
// O POST e o PUT foram adicionados junto com a proteção de duplicidade: o
// frontend (api.createUnit) já chamava este POST, mas a rota não existia.
app.get("/api/v1/units", async (_req: Request, res: Response) => {
  res.json({ success: true, data: db.units });
});

app.post(
  "/api/v1/units",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const { name, abbreviation } = req.body;
    if (
      !name ||
      !String(name).trim() ||
      !abbreviation ||
      !String(abbreviation).trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Nome e sigla da unidade são obrigatórios.",
        code: "VALIDATION_ERROR",
      });
    }

    // A tabela `units` tem apenas id/name/abbreviation: qualquer campo extra
    // seria rejeitado pelo PostgreSQL, então o payload é montado campo a campo.
    const payload = {
      name: String(name).trim(),
      abbreviation: String(abbreviation).trim(),
    };
    const created = await createUniqueOrRespond(
      res,
      "units",
      payload,
      ["unitName", "unitAbbreviation"],
      "unidade de medida",
    );
    if (!created) return undefined;

    const newUnit = created as unknown as Unit;
    db.units.push(newUnit);
    markPersisted("units", newUnit as unknown as Record<string, unknown>);
    res.status(201).json({
      success: true,
      message: "Unidade de medida cadastrada com sucesso!",
      data: newUnit,
    });
  },
);

app.put(
  "/api/v1/units/:id",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const idx = db.units.findIndex((u) => u.id === id);
    if (idx === -1)
      return res
        .status(404)
        .json({ success: false, message: "Unidade de medida não encontrada." });

    const { name, abbreviation } = req.body;
    const current = db.units[idx];
    const next: Unit = {
      ...current,
      name: name !== undefined ? String(name).trim() : current.name,
      abbreviation:
        abbreviation !== undefined
          ? String(abbreviation).trim()
          : current.abbreviation,
    };

    if (
      await rejectDuplicateOnUpdate(
        res,
        "units",
        id,
        next as unknown as Record<string, unknown>,
        ["unitName", "unitAbbreviation"],
      )
    ) {
      return undefined;
    }

    const updated = await updateUniqueRow(
      "units",
      id,
      next as unknown as Record<string, unknown>,
      (["unitName", "unitAbbreviation"] as DuplicateName[]).map((n) =>
        keyFor(DUPLICATE[n].key, next as unknown as Record<string, unknown>),
      ),
    );
    if (updated.status === "duplicate") {
      const blocker = await duplicateNameFor(
        "units",
        ["unitName", "unitAbbreviation"],
        next as unknown as Record<string, unknown>,
        updated.existing,
      );
      return duplicateResponse(
        res,
        DUPLICATE[blocker].message,
        DUPLICATE[blocker].code,
        updated.existing,
      );
    }
    if (updated.status === "error") {
      console.error("[CEET-UNIQUE] Falha ao editar unidade:", updated.error);
      return res.status(500).json({
        success: false,
        message: "Erro ao atualizar unidade de medida.",
        code: "UPDATE_FAILED",
      });
    }

    db.units[idx] = updated.row as unknown as Unit;
    markPersisted("units", updated.row);
    res.json({
      success: true,
      message: "Unidade de medida atualizada com sucesso!",
      data: db.units[idx],
    });
  },
);

// 7. ENTRADAS DE ESTOQUE (/api/v1/stock/entries) - RF-005 / TEL-008
app.post(
  "/api/v1/stock/entries",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const { supplier_id, invoice_number, items, observations } = req.body;
    const ip = req.ip || "127.0.0.1";
    const user = (req as any).user as User;
    const userId = user.id;

    if (!supplier_id || !items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message:
          "Selecione um fornecedor e adicione pelo menos um item para entrada de estoque.",
      });
    }

    const supplier = db.suppliers.find((s) => s.id === Number(supplier_id));

    // Validar e registrar itens
    for (const item of items) {
      const qty = Number(item.quantity);
      if (qty <= 0) {
        return res.status(400).json({
          success: false,
          message: "A quantidade de entrada deve ser maior que zero (RN-006).",
        });
      }
      const prod = db.products.find((p) => p.id === Number(item.product_id));
      if (!prod) {
        return res.status(400).json({
          success: false,
          message: `Produto ID ${item.product_id} não encontrado para a entrada de estoque.`,
          code: "PRODUCT_NOT_FOUND",
        });
      }
    }

    // Transacao PostgreSQL: entrada, lotes, saldos e movimentacoes atomizados.
    // A Tx e autoritativa (revalida produto/fornecedor sob lock no Neon); o
    // try/catch traduz o throw dela para 400/422 em vez de 500 generico.
    let entryResult: Awaited<ReturnType<typeof registerEntryTx>>;
    try {
      entryResult = await registerEntryTx({
        supplier_id: Number(supplier_id),
        supplier_name: supplier ? supplier.trade_name : "",
        invoice_number: invoice_number || "S/N",
        observations,
        user: { id: user.id, name: user.name },
        items: items.map((it: any) => ({
          product_id: Number(it.product_id),
          quantity: Number(it.quantity),
          batch_number: normalizeBatch(it.batch_number),
          source_location_id: it.source_location_id
            ? Number(it.source_location_id)
            : undefined,
          manufacturing_date: it.manufacturing_date,
          expiration_date: it.expiration_date,
          location_id: it.location_id,
          unit_price: it.unit_price,
        })),
      });
    } catch (txErr) {
      await addAuditLog(
        user.id,
        user.name,
        user.role,
        ip,
        "FALHA_ENTRADA_ESTOQUE",
        "Estoque",
        undefined,
        `Entrada recusada pela transacao: ${(txErr as Error)?.message}`,
        "FALHA",
      );
      return respondTxError(res, txErr);
    }
    const result = entryResult;
    const entry = result.entry as StockEntry;

    // Atualizar cache em memória a partir do resultado transacional (fonte: Neon)
    result.products.forEach((p: any) => {
      const cached = db.products.find((x) => x.id === p.id);
      if (cached) {
        cached.current_stock = p.current_stock;
        cached.updated_at = p.updated_at;
      }
    });
    result.batches.forEach((b: any) => {
      const idx = db.batches.findIndex((x) => x.id === b.id);
      if (idx >= 0) db.batches[idx] = b;
      else db.batches.push(b);
    });
    result.movements.forEach((m: any) => {
      const idx = db.movements.findIndex((x) => x.id === m.id);
      if (idx >= 0) db.movements[idx] = m;
      else db.movements.unshift(m);
    });
    db.entries.unshift(result.entry);

    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "REGISTRAR_ENTRADA",
      "Estoque",
      entry.id,
      `Entrada NF ${entry.invoice_number} com ${items.length} produto(s)`,
    );

    res.status(201).json({
      success: true,
      message: "Entrada de estoque registrada com sucesso!",
      data: entry,
    });
  },
);

app.get("/api/v1/stock/entries", async (_req: Request, res: Response) => {
  res.json({ success: true, data: db.entries });
});

// 8. SA+ìDAS DE ESTOQUE (/api/v1/stock/outputs) - RF-006 / RN-005 / TEL-009
app.post(
  "/api/v1/stock/outputs",
  authorize(["ADMIN", "ESTOQUE", "PROFESSOR"]),
  async (req: Request, res: Response) => {
    const { destination_sector, reason, items } = req.body;
    const ip = req.ip || "127.0.0.1";
    const user = (req as any).user as User;
    const userId = user.id;

    if (
      !destination_sector ||
      !reason ||
      !items ||
      !Array.isArray(items) ||
      items.length === 0
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Selecione o setor de destino, motivo e ao menos um produto para saéda.",
      });
    }

    // Validação preliminar: Estoque Nunca Negativo (RN-005)
    for (const item of items) {
      const prod = db.products.find((p) => p.id === Number(item.product_id));
      const qty = Number(item.quantity);
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty)) {
        return res.status(400).json({
          success: false,
          message: `Quantidade para saéda deve ser um número inteiro maior que zero (RN-007).`,
        });
      }
      if (!prod) {
        return res.status(400).json({
          success: false,
          message: `Produto ID ${item.product_id} não encontrado.`,
          code: "PRODUCT_NOT_FOUND",
        });
      }
      if (prod.current_stock < qty) {
        await addAuditLog(
          user.id,
          user.name,
          user.role,
          ip,
          "FALHA_SAIDA_ESTOQUE",
          "Estoque",
          prod?.id,
          `Tentativa bloqueada: saldo insuficiente do produto ${prod?.code || item.product_id} (${prod?.current_stock} disponével vs ${qty} solicitado) (RN-005)`,
          "FALHA",
        );
        return res.status(422).json({
          success: false,
          message: `Estoque insuficiente para o produto ${prod?.name || "selecionado"} (Disponível: ${prod?.current_stock || 0} ${prod?.unit_id === 2 ? "CX100" : "UN"}). Saldo nunca pode ficar negativo (RN-005).`,
          code: "INSUFFICIENT_STOCK",
        });
      }
    }

    // Transacao PostgreSQL: saida, baixa FIFO/FEFO, saldos e movimentacoes
    // atomizados. O guard de saldo autoritativo mora na Tx (sob FOR UPDATE);
    // o catch traduz 422/400 dela em vez de 500 generico.
    let outputResult: Awaited<ReturnType<typeof registerOutputTx>>;
    try {
      outputResult = await registerOutputTx({
        destination_sector,
        reason,
        user: { id: user.id, name: user.name },
        items: items.map((it: any) => ({
          product_id: Number(it.product_id),
          quantity: Number(it.quantity),
          batch_number: normalizeBatch(it.batch_number),
          source_location_id: it.source_location_id
            ? Number(it.source_location_id)
            : undefined,
        })),
        fifo_mode: db.settings.fifo_mode,
      });
    } catch (txErr) {
      await addAuditLog(
        user.id,
        user.name,
        user.role,
        ip,
        "FALHA_SAIDA_ESTOQUE",
        "Estoque",
        undefined,
        `Saida recusada pela transacao: ${(txErr as Error)?.message}`,
        "FALHA",
      );
      return respondTxError(res, txErr);
    }
    const result = outputResult;
    const output = result.output as StockOutput;

    // Atualizar cache em memória a partir do resultado transacional (fonte: Neon)
    result.products.forEach((p: any) => {
      const cached = db.products.find((x) => x.id === p.id);
      if (cached) {
        cached.current_stock = p.current_stock;
        cached.updated_at = p.updated_at;
      }
    });
    result.batches.forEach((b: any) => {
      const idx = db.batches.findIndex((x) => x.id === b.id);
      if (idx >= 0) db.batches[idx] = b;
      else db.batches.push(b);
    });
    result.movements.forEach((m: any) => {
      const idx = db.movements.findIndex((x) => x.id === m.id);
      if (idx >= 0) db.movements[idx] = m;
      else db.movements.unshift(m);
    });
    db.outputs.unshift(result.output);

    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "REGISTRAR_SAIDA",
      "Estoque",
      output.id,
      `Saéda para setor ${destination_sector} com ${items.length} produto(s)`,
    );

    res.status(201).json({
      success: true,
      message: "Saéda de estoque registrada com sucesso!",
      data: output,
    });
  },
);

app.get("/api/v1/stock/outputs", async (_req: Request, res: Response) => {
  res.json({ success: true, data: db.outputs });
});

// 9. HIST+ôRICO DE MOVIMENTA+ç+òES (/api/v1/stock/movements) - TEL-011 / RN-042 / RN-043
app.get("/api/v1/stock/movements", async (req: Request, res: Response) => {
  const { product_id, movement_type, search } = req.query;
  let filtered = [...db.movements];

  if (product_id && Number(product_id) > 0) {
    filtered = filtered.filter((m) => m.product_id === Number(product_id));
  }
  if (movement_type && movement_type !== "ALL") {
    filtered = filtered.filter((m) => m.movement_type === movement_type);
  }
  if (search) {
    const q = String(search).toLowerCase();
    filtered = filtered.filter(
      (m) =>
        m.product_name.toLowerCase().includes(q) ||
        m.product_code.toLowerCase().includes(q) ||
        (m.reason && m.reason.toLowerCase().includes(q)) ||
        m.user_name.toLowerCase().includes(q),
    );
  }

  res.json({ success: true, data: filtered });
});

// 10. INVENTáRIO (/api/v1/inventories) - TEL-010 / RN-035
app.get("/api/v1/inventories", async (_req: Request, res: Response) => {
  res.json({ success: true, data: db.inventories });
});

app.post(
  "/api/v1/inventories",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const { observations, items } = req.body;
    const ip = req.ip || "127.0.0.1";
    const user = (req as any).user as User;
    const userId = user.id;

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Adicione os itens contados no invent+írio.",
      });
    }

    // Transacao PostgreSQL: conferencia + ajustes de saldo atomizados.
    // O catch traduz erros da Tx (ex.: produto removido entre o refresh do
    // cache e o commit) para 400/422 em vez de 500 generico.
    let inventoryResult: Awaited<ReturnType<typeof registerInventoryTx>>;
    try {
      inventoryResult = await registerInventoryTx({
        observations,
        user: { id: user.id, name: user.name },
        items: items.map((it: any) => ({
          product_id: Number(it.product_id),
          counted_quantity: Number(it.counted_quantity),
          expected_quantity: it.expected_quantity,
          batch_counts: it.batch_counts,
        })),
      });
    } catch (txErr) {
      await addAuditLog(
        user.id,
        user.name,
        user.role,
        ip,
        "FALHA_INVENTARIO",
        "Estoque",
        undefined,
        `Inventario recusado pela transacao: ${(txErr as Error)?.message}`,
        "FALHA",
      );
      return respondTxError(res, txErr);
    }
    const result = inventoryResult;
    const inventory = result.inventory as Inventory;

    // Atualizar cache em memória a partir do resultado transacional (fonte: Neon)
    result.products.forEach((p: any) => {
      const cached = db.products.find((x) => x.id === p.id);
      if (cached) {
        cached.current_stock = p.current_stock;
        cached.updated_at = p.updated_at;
      }
    });
    result.movements.forEach((m: any) => {
      const idx = db.movements.findIndex((x) => x.id === m.id);
      if (idx >= 0) db.movements[idx] = m;
      else db.movements.unshift(m);
    });
    db.inventories.unshift(result.inventory);

    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "REALIZAR_INVENTARIO",
      "Estoque",
      inventory.id,
      `Inventário fésico #${inventory.id} realizado (${items.length} itens conferidos)`,
    );

    res.status(201).json({
      success: true,
      message: "Conferência de Inventário salva com sucesso!",
      data: inventory,
    });
  },
);

// 11. DASHBOARD E INDICADORES (/api/v1/dashboard) - TEL-002
app.get("/api/v1/dashboard", async (_req: Request, res: Response) => {
  const activeProducts = db.products.filter((p) => p.active);
  const total_products = activeProducts.length;
  const total_stock_items = activeProducts.reduce(
    (acc, p) => acc + p.current_stock,
    0,
  );

  // Produtos créticos (current_stock <= minimum_stock) - RN-018
  const critical_products_count = activeProducts.filter(
    (p) => p.current_stock <= p.minimum_stock,
  ).length;

  // Lotes vencidos ou próximos do vencimento (< 30 dias) - RN-011 / RN-012
  const now = new Date();
  const alertDate = new Date();
  alertDate.setDate(
    alertDate.getDate() + (db.settings.expiration_alert_days || 30),
  );

  let expired_batches_count = 0;
  let expiring_soon_count = 0;

  db.batches.forEach((b) => {
    if (
      b.quantity <= 0 ||
      !activeProducts.some((p) => p.id === b.product_id) ||
      !b.expiration_date
    )
      return;
    const exp = new Date(b.expiration_date);
    if (exp < now) {
      expired_batches_count++;
    } else if (exp <= alertDate) {
      expiring_soon_count++;
    }
  });

  const monthKey = businessDay().slice(0, 7);
  const monthly_entries_count = db.movements.filter(
    (m) =>
      m.movement_type === "ENTRADA" &&
      businessDay(new Date(m.created_at)).slice(0, 7) === monthKey,
  ).length;
  const monthly_outputs_count = db.movements.filter(
    (m) =>
      m.movement_type === "SAIDA" &&
      businessDay(new Date(m.created_at)).slice(0, 7) === monthKey,
  ).length;

  // Produtos mais utilizados (agrupado por saídas)
  const consumedMap: Record<
    string,
    { name: string; code: string; quantity: number }
  > = {};
  db.movements
    .filter((m) => m.movement_type === "SAIDA")
    .forEach((m) => {
      if (!consumedMap[m.product_code]) {
        consumedMap[m.product_code] = {
          name: m.product_name,
          code: m.product_code,
          quantity: 0,
        };
      }
      consumedMap[m.product_code].quantity += m.quantity;
    });

  const top_consumed_products = Object.values(consumedMap)
    .sort((a, b) => b.quantity - a.quantity)
    .slice(0, 5);

  // Distribuição por categoria
  const category_distribution = db.categories.map((c) => {
    const prods = activeProducts.filter((p) => p.category_id === c.id);
    const count = prods.length;
    const value = prods.reduce((acc, p) => acc + p.current_stock, 0);
    return {
      name: c.name,
      color: c.color,
      count,
      value,
    };
  });

  // Fluxo de movimentação mensal REAL (últimos 6 meses)
  const months = [
    "Jan",
    "Fev",
    "Mar",
    "Abr",
    "Mai",
    "Jun",
    "Jul",
    "Ago",
    "Set",
    "Out",
    "Nov",
    "Dez",
  ];
  const nowMonth = new Date().getMonth();
  const monthly_flow_chart = [];

  for (let i = 5; i >= 0; i--) {
    const d = new Date();
    d.setMonth(nowMonth - i);
    const mLabel = months[d.getMonth()];
    const mYear = d.getFullYear();
    const mMonth = d.getMonth();

    const monthEntries = db.movements
      .filter((m) => {
        const md = new Date(m.created_at);
        return (
          md.getMonth() === mMonth &&
          md.getFullYear() === mYear &&
          m.movement_type === "ENTRADA"
        );
      })
      .reduce((acc, m) => acc + m.quantity, 0);

    const monthOutputs = db.movements
      .filter((m) => {
        const md = new Date(m.created_at);
        return (
          md.getMonth() === mMonth &&
          md.getFullYear() === mYear &&
          m.movement_type === "SAIDA"
        );
      })
      .reduce((acc, m) => acc + m.quantity, 0);

    monthly_flow_chart.push({
      month: mLabel,
      entradas: monthEntries,
      saidas: monthOutputs,
    });
  }

  const total_patrimony_items = db.patrimonies.length;
  const active_loans_count = db.loans.filter(
    (l) =>
      l.status === "Ativo" ||
      l.status === "Atrasado" ||
      l.status === "Devolução parcial",
  ).length;
  const pending_maintenances_count = db.maintenances.filter(
    (m) => m.status !== "Atendido" && m.status !== "Cancelado",
  ).length;

  const stats: DashboardStats = {
    total_products,
    total_stock_items,
    critical_products_count,
    expired_batches_count,
    expiring_soon_count,
    monthly_entries_count,
    monthly_outputs_count,
    top_consumed_products,
    category_distribution,
    monthly_flow_chart,
    total_patrimony_items,
    active_loans_count,
    pending_maintenances_count,
  };

  res.json({ success: true, data: stats });
});

// 12. SUGEST+âO DE COMPRAS (/api/v1/purchases/suggestions) - TEL-012 / RN-020
app.get(
  "/api/v1/purchases/suggestions",
  async (_req: Request, res: Response) => {
    const activeProducts = db.products.filter((p) => p.active);
    const suggestions = activeProducts
      .filter((p) => p.current_stock <= p.minimum_stock)
      .map((p) => {
        const cat = db.categories.find((c) => c.id === p.category_id);
        const uni = db.units.find((u) => u.id === p.unit_id);
        const deficit = purchaseSuggestion(p.current_stock, p.minimum_stock);
        return {
          ...p,
          category_name: cat ? cat.name : "",
          unit_abbreviation: uni ? uni.abbreviation : "UN",
          suggested_purchase_qty: deficit,
          priority: p.current_stock === 0 ? "ALTA" : "MEDIA",
        };
      });

    res.json({ success: true, data: suggestions });
  },
);

// 13. AUDITORIA (/api/v1/audit) - TEL-014 / RN-010 / RN-048
app.get(
  "/api/v1/audit",
  authorize(["ADMIN"]),
  async (req: Request, res: Response) => {
    const { action, search, user_id } = req.query;
    let filtered = [...db.auditLogs];

    if (action && action !== "ALL") {
      filtered = filtered.filter((a) => a.action === action);
    }
    if (user_id && Number(user_id) > 0) {
      filtered = filtered.filter((a) => a.user_id === Number(user_id));
    }
    if (search) {
      const q = String(search).toLowerCase();
      filtered = filtered.filter(
        (a) =>
          a.user_name.toLowerCase().includes(q) ||
          a.details.toLowerCase().includes(q) ||
          a.action.toLowerCase().includes(q),
      );
    }

    // Ordenar decrescente (mais recentes primeiro)
    filtered.sort(
      (a, b) =>
        new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    );

    res.json({ success: true, data: filtered });
  },
);

// 14. GERENCIAMENTO DE USUáRIOS E AUTORIZA+ç+òES (/api/v1/users) - PROMPT MESTRE

// Diretório mínimo de usuários (id + nome + papel), liberado a QUALQUER usuário
// autenticado. Sem ele, as telas de Aulas, Manutenção, Ocorrências e Patrimsnio
// buscavam `GET /api/v1/users`, que é ADMIN-only: para PROFESSOR, ESTOQUE,
// COORDENA+ç+âO e TéCNICO a resposta era 403, a lista vinha vazia e o efeito era
// real na interface — o select "Respons+ível" do Patrimsnio não tinha nenhuma
// opção e o nome do autor/respons+ível nas telas de Ocorrências, Aulas e
// Manutenção aparecia em branco. Traz apenas nome e papel: e-mail, status e
// credenciais continuam restritos +á tela de Gerenciamento de Usu+írios.
app.get("/api/v1/users/options", async (_req: Request, res: Response) => {
  const directory = db.users
    .filter((u) => u.active && u.status === "Ativo")
    .map((u) => ({ id: u.id, name: u.name, role: u.role }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  res.json({ success: true, data: directory });
});

app.get(
  "/api/v1/users",
  authorize(["ADMIN"]),
  async (_req: Request, res: Response) => {
    // Remover senhas das respostas (Fase 0)
    const sanitizedUsers = db.users.map((u) => sanitizeUser(u));
    res.json({ success: true, data: sanitizedUsers });
  },
);

app.post(
  "/api/v1/users",
  authorize(["ADMIN"]),
  async (req: Request, res: Response) => {
    const {
      name,
      email,
      role,
      cpf,
      registration_number,
      phone,
      department,
      function_title,
      user_type,
      status,
      temporary_password,
      notes,
      permissions,
      photo_url,
    } = req.body;
    const adminUser = (req as any).user as User;
    const ip = req.ip || "127.0.0.1";

    if (
      await rejectOwnerViolation(
        res,
        ip,
        adminUser,
        undefined,
        "create",
        req.body,
        "CADASTRAR_USUARIO",
      )
    )
      return undefined;

    if (!name?.trim() || !email?.trim() || !role) {
      return res.status(400).json({
        success: false,
        message: "Nome completo, e-mail e nével de acesso são obrigatórios.",
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({
        success: false,
        message: "Informe um e-mail institucional v+ílido.",
      });
    }

    if (
      ![
        "ADMIN",
        "ESTOQUE",
        "PROFESSOR",
        "COORDENACAO",
        "FUNCIONARIO",
        "ESTAGIARIO",
        "TECNICO",
      ].includes(role)
    ) {
      return res
        .status(400)
        .json({ success: false, message: "Perfil RBAC inválido." });
    }

    const existing = db.users.find(
      (u) => u.email.toLowerCase() === normalizedEmail,
    );
    if (existing) {
      return duplicateResponse(
        res,
        DUPLICATE.userEmail.message,
        DUPLICATE.userEmail.code,
        sanitizeUser(existing) as unknown as Record<string, unknown>,
      );
    }

    const tempPass = String(temporary_password || "").trim();
    if (tempPass.length < 6) {
      return res.status(400).json({
        success: false,
        message:
          "Defina uma senha tempor+íria com pelo menos 6 caracteres para o novo usuário.",
      });
    }

    const userStatus = (status as User["status"]) || "Ativo";
    const active = userStatus === "Ativo";

    // users_email_lower_btrim_uidx é a garantia atsmica: a checagem acima (cache)
    // não segura duas requisiotações simult+óneas, o índice sim.
    const payload: Record<string, unknown> = {
      name: name.trim(),
      email: normalizedEmail,
      role: role as User["role"],
      cpf: cpf ? String(cpf).trim() : null,
      registration_number: registration_number
        ? String(registration_number).trim()
        : null,
      phone: phone ? String(phone).trim() : null,
      department: department ? String(department).trim() : null,
      function_title: function_title ? String(function_title).trim() : null,
      user_type: (user_type as User["user_type"]) || "Servidor",
      status: userStatus,
      active,
      created_at: new Date().toISOString(),
      // Credencial prspria: apenas o hash bcrypt é armazenado (nunca texto puro).
      password: bcrypt.hashSync(tempPass, 10),
      must_change_password: true,
      notes: notes ? String(notes).trim() : null,
      failed_attempts: 0,
      permissions: permissions || ["Dashboard", "Produtos", "Relatsrios"],
      photo_url: photo_url || null,
      is_owner: false,
    };

    try {
      const created = await createUniqueOrRespond(
        res,
        "users",
        payload,
        ["userEmail"],
        "usuário",
      );
      if (!created) return undefined;

      const newU = created as unknown as User;
      db.users.push(newU);
      markPersisted("users", newU as unknown as Record<string, unknown>);
      await addAuditLog(
        adminUser.id,
        adminUser.name,
        adminUser.role,
        ip,
        "CADASTRAR_USUARIO",
        "Usu+írio",
        newU.id,
        `ADMIN cadastrou servidor [${newU.name} - ${newU.email}] com credencial prspria (bcrypt) no PostgreSQL (Neon)`,
      );

      res.status(201).json({
        success: true,
        message: `Servidor ${newU.name} cadastrado e autorizado para uso do sistema. O usuário dever+í cadastrar uma nova senha no primeiro acesso.`,
        data: sanitizeUser(newU),
      });
    } catch (error: any) {
      console.error("[USERS] Falha ao persistir perfil:", error);
      return res.status(500).json({
        success: false,
        message: "Não foi possével salvar o perfil no PostgreSQL (Neon).",
        code: "USER_PROFILE_SAVE_FAILED",
      });
    }
  },
);

app.put(
  "/api/v1/users/:id",
  authorize(["ADMIN"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const {
      name,
      email,
      role,
      cpf,
      registration_number,
      phone,
      department,
      function_title,
      user_type,
      status,
      notes,
      permissions,
    } = req.body;
    const ip = req.ip || "127.0.0.1";
    const adminUser = (req as any).user as User;

    if (adminUser.role !== "ADMIN") {
      return res.status(403).json({
        success: false,
        message:
          "Somente o Administrador Geral pode editar dados e permissões de usuários.",
      });
    }

    const target = db.users.find((u) => u.id === id);
    if (!target)
      return res
        .status(404)
        .json({ success: false, message: "Usu+írio não encontrado." });

    if (
      await rejectOwnerViolation(
        res,
        ip,
        adminUser,
        target,
        "update",
        req.body,
        "ALTERAR_USUARIO",
      )
    )
      return undefined;

    if (
      role !== undefined &&
      !["ADMIN", "ESTOQUE", "PROFESSOR", "COORDENACAO", "FUNCIONARIO", "ESTAGIARIO", "TECNICO"].includes(
        String(role),
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Perfil RBAC inválido.",
        code: "VALIDATION_ERROR",
      });
    }

    // Editar o e-mail para o de OUTRA conta também é duplicidade: o índice UNIQUE
    // do banco é a autoridade, e a checagem abaixo existe para dar a mensagem
    // certa em vez de um erro 500.
    const nextEmail = email ? email.trim().toLowerCase() : target.email;
    if (nextEmail !== target.email) {
      const emailTaken = db.users.find(
        (u) => u.id !== id && u.email.toLowerCase() === nextEmail,
      );
      if (emailTaken) {
        return duplicateResponse(
          res,
          DUPLICATE.userEmail.message,
          DUPLICATE.userEmail.code,
          sanitizeUser(emailTaken) as unknown as Record<string, unknown>,
        );
      }
    }

    const next: User = {
      ...target,
      name: name ? name.trim() : target.name,
      email: nextEmail,
      role: role ? (role as User["role"]) : target.role,
      cpf: cpf !== undefined ? (cpf ? cpf.trim() : null) : target.cpf,
      registration_number:
        registration_number !== undefined
          ? registration_number
            ? registration_number.trim()
            : null
          : target.registration_number,
      phone: phone !== undefined ? (phone ? phone.trim() : null) : target.phone,
      department:
        department !== undefined
          ? department
            ? department.trim()
            : null
          : target.department,
      function_title:
        function_title !== undefined
          ? function_title
            ? function_title.trim()
            : null
          : target.function_title,
      user_type: user_type
        ? (user_type as User["user_type"])
        : target.user_type,
      status: status ? (status as User["status"]) : target.status,
      active: status ? status === "Ativo" : target.active,
      notes: notes !== undefined ? (notes ? notes.trim() : null) : target.notes,
      permissions: permissions ? permissions : target.permissions,
      is_owner: ownerFlagForWrite(target.is_owner, false),
    };

    const updated = await updateUniqueRow(
      "users",
      id,
      next as unknown as Record<string, unknown>,
      keyFor("userEmail", next as unknown as Record<string, unknown>),
    );
    if (updated.status === "duplicate") {
      return duplicateResponse(
        res,
        DUPLICATE.userEmail.message,
        DUPLICATE.userEmail.code,
        updated.existing,
      );
    }
    if (updated.status === "error") {
      console.error("[USERS] Falha ao editar perfil:", updated.error);
      return res.status(500).json({
        success: false,
        message: "Não foi possével salvar o perfil no PostgreSQL (Neon).",
        code: "USER_PROFILE_SAVE_FAILED",
      });
    }

    const idx = db.users.findIndex((u) => u.id === id);
    db.users[idx] = updated.row as unknown as User;
    markPersisted("users", updated.row);

    await addAuditLog(
      adminUser.id,
      adminUser.name,
      adminUser.role,
      ip,
      "ALTERAR_USUARIO",
      "Usu+írio",
      id,
      `Super Admin atualizou cadastro e privilégios de [${next.email}]`,
    );

    res.json({
      success: true,
      message: "Cadastro de usuário atualizado com sucesso!",
      data: sanitizeUser(db.users[idx]),
    });
  },
);

app.put(
  "/api/v1/users/:id/status",
  authorize(["ADMIN"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const { status, active } = req.body;
    const ip = req.ip || "127.0.0.1";
    const adminUser = (req as any).user as User;

    if (adminUser.role !== "ADMIN") {
      return res.status(403).json({
        success: false,
        message:
          "Apenas o Administrador Geral pode alterar o status de um usuário.",
      });
    }

    const target = db.users.find((u) => u.id === id);
    if (!target)
      return res
        .status(404)
        .json({ success: false, message: "Usu+írio não encontrado." });

    if (
      await rejectOwnerViolation(
        res,
        ip,
        adminUser,
        target,
        "status",
        { status, active },
        "STATUS_USUARIO",
      )
    )
      return undefined;

    if (
      target.id === 1 &&
      (status === "Bloqueado" || status === "Inativo" || active === false)
    ) {
      return res.status(400).json({
        success: false,
        message:
          "A conta de Super Administrador Geral propriet+íria não pode ser desativada ou bloqueada.",
      });
    }

    if (status) {
      target.status = status as User["status"];
      target.active = status === "Ativo";
    } else if (active !== undefined) {
      target.active = Boolean(active);
      target.status = target.active ? "Ativo" : "Bloqueado";
    }

    await addAuditLog(
      adminUser.id,
      adminUser.name,
      adminUser.role,
      ip,
      "STATUS_USUARIO",
      "Usu+írio",
      target.id,
      `Status de [${target.email}] alterado para [${target.status}] por Super Admin`,
    );
    await saveDatabase();

    res.json({
      success: true,
      message: `Status do usuário atualizado para "${target.status}".`,
      data: sanitizeUser(target),
    });
  },
);

app.post(
  "/api/v1/users/:id/reset-password",
  authorize(["ADMIN"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const { newPassword } = req.body;
    const ip = req.ip || "127.0.0.1";
    const adminUser = (req as any).user as User;

    const target = db.users.find((u) => u.id === id);
    if (!target)
      return res
        .status(404)
        .json({ success: false, message: "Usu+írio não encontrado." });

    if (
      await rejectOwnerViolation(
        res,
        ip,
        adminUser,
        target,
        "reset-password",
        req.body,
        "RESET_SENHA_ADMIN",
      )
    )
      return undefined;

    const tempPass = String(newPassword || "").trim();
    if (tempPass.length < 6) {
      return res.status(400).json({
        success: false,
        message: "Defina a nova senha com pelo menos 6 caracteres.",
      });
    }

    target.password = bcrypt.hashSync(tempPass, 10);
    target.temporary_password = null;
    target.must_change_password = true;
    target.failed_attempts = 0;
    target.locked_until = null;

    await addAuditLog(
      adminUser.id,
      adminUser.name,
      adminUser.role,
      ip,
      "RESET_SENHA_ADMIN",
      "Usu+írio",
      target.id,
      `Super Admin redefiniu a senha de [${target.email}]`,
    );
    await saveDatabase();

    res.json({
      success: true,
      message: `Senha redefinida com sucesso para o usuário ${target.name}. No próximo acesso ele dever+í cadastrar uma nova senha.`,
    });
  },
);

app.delete(
  "/api/v1/users/:id",
  authorize(["ADMIN"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const ip = req.ip || "127.0.0.1";
    const adminUser = (req as any).user as User;

    if (adminUser.role !== "ADMIN") {
      return res.status(403).json({
        success: false,
        message: "Somente o Administrador Geral pode excluir usuários.",
      });
    }

    if (id === 1) {
      return res.status(400).json({
        success: false,
        message:
          "O Super Administrador Geral propriet+írio não pode ser excluído do sistema.",
      });
    }

    const idx = db.users.findIndex((u) => u.id === id);
    if (idx === -1)
      return res
        .status(404)
        .json({ success: false, message: "Usu+írio não encontrado." });

    const deletedUser = db.users[idx];

    if (
      await rejectOwnerViolation(
        res,
        ip,
        adminUser,
        deletedUser,
        "delete",
        {},
        "INATIVAR_USUARIO",
      )
    )
      return undefined;

    // Regra 10.24 e 46: Inativação em vez de exclusão física
    deletedUser.status = "Inativo";
    deletedUser.active = false;

    await addAuditLog(
      adminUser.id,
      adminUser.name,
      adminUser.role,
      ip,
      "INATIVAR_USUARIO",
      "Usu+írio",
      id,
      `Super Admin inativou o usuário [${deletedUser.name} - ${deletedUser.email}] do sistema (Exclusão Lsgica)`,
    );
    await saveDatabase();

    res.json({
      success: true,
      message: "Usu+írio inativado do sistema com sucesso.",
    });
  },
);

// ==========================================
// NOVAS ROTAS (PATRIM+öNIO, AULAS, EMPRéSTIMOS)
// ==========================================

// 16. PATRIM+öNIO (IMOBILIZADO)
app.get("/api/v1/patrimonies", async (req: Request, res: Response) => {
  const { search, category_id, location_id, status } = req.query;
  let filtered = [...db.patrimonies];

  if (search) {
    const q = String(search).toLowerCase();
    filtered = filtered.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.patrimony_code.toLowerCase().includes(q) ||
        (p.serial_number && p.serial_number.toLowerCase().includes(q)),
    );
  }

  if (category_id)
    filtered = filtered.filter((p) => p.category_id === Number(category_id));
  if (location_id)
    filtered = filtered.filter((p) => p.location_id === Number(location_id));
  if (status) filtered = filtered.filter((p) => p.status === status);

  res.json({ success: true, data: filtered });
});

app.post(
  "/api/v1/patrimonies",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const ip = req.ip || "127.0.0.1";
    const user = (req as any).user as User;
    const userId = user.id;

    const b = req.body || {};
    if (!b.patrimony_code || !String(b.patrimony_code).trim()) {
      return res.status(400).json({
        success: false,
        message: "O código do patrimônio é obrigatsrio.",
        code: "VALIDATION_ERROR",
      });
    }

    // Duas chaves naturais: a plaqueta (patrimony_code) e o nº de série do
    // fabricante. Ambas com índice UNIQUE; a do nº de série é PARCIAL, porque
    // bem sem série não pode se bloquear com outro bem sem série.
    if (
      rejectInvalidReferences(res, [
        ["Respons+ível", b.responsible_id, db.users],
        ["Localização", b.location_id, db.locations],
        ["Categoria", b.category_id, db.categories],
        ["Fabricante", b.manufacturer_id, db.manufacturers],
        ["Fornecedor", b.supplier_id, db.suppliers],
      ])
    ) {
      return undefined;
    }

    const payload: Record<string, unknown> = {
      patrimony_code: String(b.patrimony_code).trim(),
      name: b.name ? String(b.name).trim() : "",
      description: b.description ?? null,
      category_id: b.category_id ? Number(b.category_id) : null,
      manufacturer_id: b.manufacturer_id ? Number(b.manufacturer_id) : null,
      supplier_id: b.supplier_id ? Number(b.supplier_id) : null,
      serial_number: b.serial_number ? String(b.serial_number).trim() : null,
      acquisition_date: b.acquisition_date ?? null,
      acquisition_value:
        b.acquisition_value != null ? Number(b.acquisition_value) : null,
      condition: b.condition || "Bom",
      status: b.status || "Em uso",
      location_id: b.location_id ? Number(b.location_id) : null,
      responsible_id: b.responsible_id ? Number(b.responsible_id) : null,
      image_url: b.image_url ?? null,
      images: b.images ?? [],
      qr_code: b.qr_code ?? null,
      attachments: b.attachments ?? [],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const created = await createUniqueOrRespond(
      res,
      "patrimonies",
      payload,
      ["patrimonyCode", "patrimonySerial"],
      "patrimônio",
    );
    if (!created) return undefined;

    const newPatrimony = created as unknown as Patrimony;
    db.patrimonies.push(newPatrimony);
    markPersisted(
      "patrimonies",
      newPatrimony as unknown as Record<string, unknown>,
    );
    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "CRIAR_PATRIMONIO",
      "Patrimsnio",
      newPatrimony.id,
      `Patrimsnio [${newPatrimony.patrimony_code}] cadastrado`,
    );
    res.status(201).json({ success: true, data: newPatrimony });
  },
);

app.put(
  "/api/v1/patrimonies/:id",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const ip = req.ip || "127.0.0.1";
    const user = (req as any).user as User;
    const userId = user.id;

    const idx = db.patrimonies.findIndex((p) => p.id === id);
    if (idx === -1)
      return res
        .status(404)
        .json({ success: false, message: "Patrimsnio não encontrado." });

    const b = req.body || {};
    const current = db.patrimonies[idx];
    const next: Record<string, unknown> = {
      ...(current as unknown as Record<string, unknown>),
      ...b,
      id,
      patrimony_code:
        b.patrimony_code !== undefined
          ? String(b.patrimony_code).trim()
          : current.patrimony_code,
      name: b.name !== undefined ? String(b.name).trim() : current.name,
      serial_number:
        b.serial_number !== undefined
          ? b.serial_number
            ? String(b.serial_number).trim()
            : null
          : (current.serial_number ?? null),
      updated_at: new Date().toISOString(),
    };
    // Remove campos que não são colunas da tabela (evita erro 42703 do PostgreSQL).
    for (const key of Object.keys(next)) {
      if (!(key in PATRIMONY_COLUMNS)) delete next[key];
    }

    if (
      await rejectDuplicateOnUpdate(res, "patrimonies", id, next, [
        "patrimonyCode",
        "patrimonySerial",
      ])
    ) {
      return undefined;
    }

    const updated = await updateUniqueRow(
      "patrimonies",
      id,
      next,
      (["patrimonyCode", "patrimonySerial"] as DuplicateName[]).map((n) =>
        keyFor(DUPLICATE[n].key, next),
      ),
    );
    if (updated.status === "duplicate") {
      const blocker = await duplicateNameFor(
        "patrimonies",
        ["patrimonyCode", "patrimonySerial"],
        next,
        updated.existing,
      );
      return duplicateResponse(
        res,
        DUPLICATE[blocker].message,
        DUPLICATE[blocker].code,
        updated.existing,
      );
    }
    if (updated.status === "error") {
      console.error("[CEET-UNIQUE] Falha ao editar patrimônio:", updated.error);
      return res.status(500).json({
        success: false,
        message: "Erro ao atualizar patrimônio.",
        code: "UPDATE_FAILED",
      });
    }

    db.patrimonies[idx] = updated.row as unknown as Patrimony;
    markPersisted("patrimonies", updated.row);
    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "ATUALIZAR_PATRIMONIO",
      "Patrimsnio",
      id,
      `Patrimsnio [${updated.row.patrimony_code}] atualizado`,
    );
    res.json({ success: true, data: db.patrimonies[idx] });
  },
);

// 17. MANUTEN+ç+âO
app.get("/api/v1/maintenances", async (_req: Request, res: Response) => {
  res.json({ success: true, data: db.maintenances });
});

app.post(
  "/api/v1/maintenances",
  authorize(["ADMIN", "ESTOQUE", "TECNICO"]),
  async (req: Request, res: Response) => {
    const ip = req.ip || "127.0.0.1";
    const user = (req as any).user as User;
    const b = req.body || {};

    // `maintenances` tem 7 colunas NOT NULL além do created_at. Esta é a origem do
    // "Erro interno do servidor" no registro de manutenção: o formulário não
    // mandava `priority`, o INSERT recebia NULL e o PostgreSQL respondia violação
    // 23502 — exposta como 500, sem dizer qual campo faltava.
    // A checagem abaixo transforma isso em 400 nomeando o campo.
    const requiredFields: [string, string][] = [
      ["type", "Informe o tipo de manutenção."],
      ["priority", "Informe a prioridade da manutenção."],
      ["status", "Informe o status da manutenção."],
      ["reason", "Informe o motivo da manutenção."],
      ["send_date", "Informe a data de envio do patrimônio."],
    ];
    for (const [field, message] of requiredFields) {
      if (
        b[field] === undefined ||
        b[field] === null ||
        !String(b[field]).trim()
      ) {
        return res
          .status(400)
          .json({ success: false, message, code: "VALIDATION_ERROR" });
      }
    }

    // Duas chaves estrangeiras NOT NULL: id inválido ou inexistente também virava
    // 500 (violação 23503 / 22P02), agora com mensagem utiliz+ível.
    const patrimonyId = Number(b.patrimony_id);
    if (
      !Number.isInteger(patrimonyId) ||
      !db.patrimonies.some((p) => p.id === patrimonyId)
    ) {
      return res.status(400).json({
        success: false,
        message: "Selecione o patrimônio que receber+í a manutenção.",
        code: "VALIDATION_ERROR",
      });
    }
    const responsibleId = Number(b.responsible_id);
    if (
      !Number.isInteger(responsibleId) ||
      !db.users.some((u) => u.id === responsibleId)
    ) {
      return res.status(400).json({
        success: false,
        message: "Selecione o respons+ível pela manutenção.",
        code: "VALIDATION_ERROR",
      });
    }

    const newMaintenance: Maintenance = {
      ...b,
      patrimony_id: patrimonyId,
      responsible_id: responsibleId,
      // `id` real atribuído pela sequence ao persistir (saveDatabase -> insertNewRow).
      id: 0,
      created_at: new Date().toISOString(),
    };

    // Regra: Ao iniciar/agendar manutenção, atualizar status do patrimônio
    const patrimony = db.patrimonies.find(
      (p) => p.id === newMaintenance.patrimony_id,
    );

    // Salvar o estado do cache antes de modificar, para restaurar em caso de falha
    // na transação (evita cache inconsistente após rollback).
    const cacheSnapshot = {
      maintenanceLength: db.maintenances.length,
      patrimonyStatus: patrimony?.status ?? null,
      patrimonyUpdatedAt: patrimony?.updated_at ?? null,
    };

    try {
      db.maintenances.push(newMaintenance);

      // Regra: Ao iniciar/agendar manutenção, atualizar status do patrimônio
      if (patrimony && newMaintenance.status === "Em atendimento") {
        patrimony.status = "Em manutenção";
        patrimony.updated_at = new Date().toISOString();
      }

      // Persistir ANTES do log de auditoria: ss depois do INSERT a linha tem o ID
      // definitivo. Antes, o log registrava o ID provissrio e a auditoria ficava
      // apontando para uma linha que não existe.
      await saveDatabase();
      await addAuditLog(
        user.id,
        user.name,
        user.role,
        ip,
        "REGISTRAR_MANUTENCAO",
        "Manutenção",
        newMaintenance.id,
        `Manutenção registrada para patrimônio ID [${newMaintenance.patrimony_id}]`,
      );
      res.status(201).json({ success: true, data: newMaintenance });
    } catch (error) {
      // Restaura o cache ao estado anterior se a transação falhar
      db.maintenances.length = cacheSnapshot.maintenanceLength;
      if (patrimony) {
        patrimony.status = cacheSnapshot.patrimonyStatus;
        patrimony.updated_at = cacheSnapshot.patrimonyUpdatedAt;
      }
      throw error;
    }
  },
);

app.put(
  "/api/v1/maintenances/:id",
  authorize(["ADMIN", "ESTOQUE", "TECNICO"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const ip = req.ip || "127.0.0.1";
    // Identidade do usuário AUTENTICADO (JWT validado pelo middleware /api/v1).
    // Nunca do header 'x-user-id' enviado pelo cliente (Fase 4 Grupo 1: impersonation).
    const user = (req as any).user as User;
    const userId = user.id;

    const idx = db.maintenances.findIndex((m) => m.id === id);
    if (idx === -1)
      return res
        .status(404)
        .json({ success: false, message: "Manutenção não encontrada." });

    // Mesmas colunas NOT NULL do POST, checadas sobre o merge. O PUT é parcial, então
    // o registro já gravado precisa continuar v+ílido: sem isto, um
    // `{ priority: undefined }` derrubava o UPDATE em 23502 (HTTP 500).
    const merged = {
      ...db.maintenances[idx],
      ...(req.body || {}),
    } as Maintenance;
    const requiredFields: [string, string][] = [
      ["type", "Informe o tipo de manutenção."],
      ["priority", "Informe a prioridade da manutenção."],
      ["status", "Informe o status da manutenção."],
      ["reason", "Informe o motivo da manutenção."],
      ["send_date", "Informe a data de envio do patrimônio."],
    ];
    for (const [field, message] of requiredFields) {
      const value = (merged as unknown as Record<string, unknown>)[field];
      if (value === undefined || value === null || !String(value).trim()) {
        return res
          .status(400)
          .json({ success: false, message, code: "VALIDATION_ERROR" });
      }
    }
    if (req.body?.patrimony_id !== undefined) {
      const patrimonyId = Number(req.body.patrimony_id);
      if (
        !Number.isInteger(patrimonyId) ||
        !db.patrimonies.some((p) => p.id === patrimonyId)
      ) {
        return res.status(400).json({
          success: false,
          message: "Selecione o patrimônio que receber+í a manutenção.",
          code: "VALIDATION_ERROR",
        });
      }
    }

    // Lsgica de integração com Patrimsnio
    const patrimony = db.patrimonies.find(
      (p) => p.id === db.maintenances[idx].patrimony_id,
    );

    // Salva snapshot do cache para restaurar em caso de falha na transação
    const cacheSnapshot = {
      maintenance: { ...db.maintenances[idx] },
      patrimonyStatus: patrimony?.status ?? null,
      patrimonyUpdatedAt: patrimony?.updated_at ?? null,
      actualReturnDate: db.maintenances[idx].actual_return_date ?? null,
    };

    try {
      const oldStatus = db.maintenances[idx].status;
      db.maintenances[idx] = { ...db.maintenances[idx], ...req.body };
      const newStatus = db.maintenances[idx].status;

      // Lsgica de integração com Patrimsnio
      if (patrimony) {
        if (newStatus === "Em atendimento") {
          patrimony.status = "Em manutenção";
        } else if (newStatus === "Atendido") {
          patrimony.status = "Disponível";
          db.maintenances[idx].actual_return_date = new Date().toISOString();
        } else if (newStatus === "Cancelado") {
          patrimony.status = "Disponível";
        }
        patrimony.updated_at = new Date().toISOString();
      }

      // Transação ATsmica primeiro, depois audit log (fail-closed: se o banco
      // falhar, o log não é escrito; se o log falhar, os dados já estúo salvos).
      await saveDatabase();
      await addAuditLog(
        user.id,
        user.name,
        user.role,
        ip,
        "ATUALIZAR_MANUTENCAO",
        "Manutenção",
        id,
        `Manutenção atualizada de ${oldStatus} para ${newStatus}`,
      );
      res.json({ success: true, data: db.maintenances[idx] });
    } catch (error) {
      // Restaura o cache ao estado anterior se a transação falhar
      db.maintenances[idx] = cacheSnapshot.maintenance;
      if (patrimony) {
        patrimony.status = cacheSnapshot.patrimonyStatus;
        patrimony.updated_at = cacheSnapshot.patrimonyUpdatedAt;
      }
      if (cacheSnapshot.actualReturnDate !== null) {
        db.maintenances[idx].actual_return_date =
          cacheSnapshot.actualReturnDate;
      }
      throw error;
    }
  },
);

// 18. LOCALIZA+ç+òES
app.get("/api/v1/locations", async (_req: Request, res: Response) => {
  res.json({ success: true, data: db.locations });
});

app.post(
  "/api/v1/locations",
  authorize(["ADMIN", "ESTOQUE"]),
  async (req: Request, res: Response) => {
    const b = req.body || {};
    if (!b.name || !String(b.name).trim()) {
      return res.status(400).json({
        success: false,
        message: "O nome da localização é obrigatsrio.",
        code: "VALIDATION_ERROR",
      });
    }

    // Chave composta (nome, bloco, sala) com COALESCE: "Sala 01" no Bloco A e no
    // Bloco B são lugares diferentes, mas duas "Sala 01" sem bloco são a mesma.
    const payload = {
      name: String(b.name).trim(),
      building: b.building ? String(b.building).trim() : null,
      room: b.room ? String(b.room).trim() : null,
      responsible_id: b.responsible_id ? Number(b.responsible_id) : null,
      active: true,
    };
    const created = await createUniqueOrRespond(
      res,
      "locations",
      payload,
      ["location"],
      "localização",
    );
    if (!created) return undefined;

    const newLoc = created as unknown as Location;
    db.locations.push(newLoc);
    markPersisted("locations", newLoc as unknown as Record<string, unknown>);
    res.status(201).json({ success: true, data: newLoc });
  },
);

app.put("/api/v1/locations/:id", authorize(["ADMIN", "ESTOQUE"]), async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const idx = db.locations.findIndex((l) => l.id === id);
  if (idx < 0) return res.status(404).json({ success: false, message: "Localização não encontrada.", code: "NOT_FOUND" });
  const current = db.locations[idx];
  const b = req.body || {};
  const next = {
    ...current,
    name: b.name !== undefined ? String(b.name).trim() : current.name,
    building: b.building !== undefined ? (String(b.building).trim() || null) : current.building,
    room: b.room !== undefined ? (String(b.room).trim() || null) : current.room,
    responsible_id: b.responsible_id !== undefined ? (b.responsible_id ? Number(b.responsible_id) : null) : current.responsible_id,
    active: b.active !== undefined ? Boolean(b.active) : current.active,
  };
  if (!next.name) return res.status(400).json({ success: false, message: "O nome da localização é obrigatório.", code: "VALIDATION_ERROR" });
  if (rejectInvalidReferences(res, [["Responsável", next.responsible_id, db.users]])) return undefined;
  if (await rejectDuplicateOnUpdate(res, "locations", id, next as any, ["location"])) return undefined;
  const updated = await updateUniqueRow("locations", id, next as any, keyFor("location", next as any));
  if (updated.status === "duplicate") return duplicateResponse(res, DUPLICATE.location.message, DUPLICATE.location.code, updated.existing);
  if (updated.status === "error") return res.status(500).json({ success: false, message: "Erro ao atualizar localização.", code: "UPDATE_FAILED" });
  db.locations[idx] = updated.row as unknown as Location;
  markPersisted("locations", updated.row);
  res.json({ success: true, data: db.locations[idx] });
});

// 19. ESTUDANTES E TURMAS
app.get("/api/v1/students", async (_req: Request, res: Response) => {
  res.json({ success: true, data: db.students });
});

app.post(
  "/api/v1/students",
  authorize(["ADMIN", "ESTOQUE", "COORDENACAO", "PROFESSOR"]),
  async (req: Request, res: Response) => {
    const b = req.body || {};
    if (
      !b.name ||
      !String(b.name).trim() ||
      !b.registration_number ||
      !String(b.registration_number).trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Nome e matrícula são obrigatórios.",
        code: "VALIDATION_ERROR",
      });
    }

    // Referência de turma pode ter sido removida enquanto o formulário estava aberto.
    if (
      rejectInvalidReferences(res, [["Turma", b.class_id, db.class_groups]])
    ) {
      return undefined;
    }

    const payload = {
      name: String(b.name).trim(),
      registration_number: String(b.registration_number).trim(),
      class_id: b.class_id ? Number(b.class_id) : null,
      course: b.course ? String(b.course).trim() : "",
      status: b.status || "Ativo",
      created_at: new Date().toISOString(),
    };
    const created = await createUniqueOrRespond(
      res,
      "students",
      payload,
      ["student"],
      "estudante",
    );
    if (!created) return undefined;

    const newStudent = created as unknown as Student;
    db.students.push(newStudent);
    markPersisted("students", newStudent as unknown as Record<string, unknown>);
    res.status(201).json({ success: true, data: newStudent });
  },
);

app.get("/api/v1/class-groups", async (_req: Request, res: Response) => {
  res.json({ success: true, data: db.class_groups });
});

app.post(
  "/api/v1/class-groups",
  authorize(["ADMIN", "ESTOQUE", "COORDENACAO", "PROFESSOR"]),
  async (req: Request, res: Response) => {
    const b = req.body || {};
    if (
      !b.name ||
      !String(b.name).trim() ||
      b.year == null ||
      !b.shift ||
      !String(b.shift).trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Nome, ano e turno são obrigatórios.",
        code: "VALIDATION_ERROR",
      });
    }

    // `year` é INTEGER NOT NULL. Sem esta checagem, `Number('2024a')` virava NaN e o
    // INSERT falhava com NaN inválido para integer (violação 22P02, exposta como 500).
    const year = Number(b.year);
    if (!Number.isInteger(year) || year < 1900 || year > 2200) {
      return res.status(400).json({
        success: false,
        message: "Informe o ano da turma como um número v+ílido (ex.: 2026).",
        code: "VALIDATION_ERROR",
      });
    }

    // Chave composta (nome, ano, turno): a mesma turma pode existir em anos e
    // turnos diferentes; dentro do mesmo par, é a mesma turma.
    const payload = {
      name: String(b.name).trim(),
      course: b.course ? String(b.course).trim() : "",
      year,
      shift: String(b.shift).trim(),
      status: b.status || "Ativo",
      created_at: new Date().toISOString(),
    };
    const created = await createUniqueOrRespond(
      res,
      "class_groups",
      payload,
      ["classGroup"],
      "turma",
    );
    if (!created) return undefined;

    const newClass = created as unknown as ClassGroup;
    db.class_groups.push(newClass);
    markPersisted(
      "class_groups",
      newClass as unknown as Record<string, unknown>,
    );
    res.status(201).json({ success: true, data: newClass });
  },
);

app.put("/api/v1/class-groups/:id", authorize(["ADMIN", "ESTOQUE", "COORDENACAO", "PROFESSOR"]), async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const idx = db.class_groups.findIndex((c) => c.id === id);
  if (idx < 0) return res.status(404).json({ success: false, message: "Turma não encontrada.", code: "NOT_FOUND" });
  const current = db.class_groups[idx];
  const b = req.body || {};
  const year = b.year !== undefined ? Number(b.year) : Number(current.year);
  if (!Number.isInteger(year) || year < 1900 || year > 2200) return res.status(400).json({ success: false, message: "Informe um ano válido entre 1900 e 2200.", code: "VALIDATION_ERROR" });
  const next = {
    ...current,
    name: b.name !== undefined ? String(b.name).trim() : current.name,
    course: b.course !== undefined ? String(b.course).trim() : current.course,
    year,
    shift: b.shift !== undefined ? String(b.shift).trim() : current.shift,
    status: b.status !== undefined ? String(b.status) : current.status,
  };
  if (!["Ativo", "Inativo"].includes(next.status)) return res.status(400).json({ success: false, message: "Situação da turma inválida.", code: "VALIDATION_ERROR" });
  if (!next.name || !next.shift) return res.status(400).json({ success: false, message: "Nome e turno são obrigatórios.", code: "VALIDATION_ERROR" });
  if (await rejectDuplicateOnUpdate(res, "class_groups", id, next as any, ["classGroup"])) return undefined;
  const updated = await updateUniqueRow("class_groups", id, next as any, keyFor("classGroup", next as any));
  if (updated.status === "duplicate") return duplicateResponse(res, DUPLICATE.classGroup.message, DUPLICATE.classGroup.code, updated.existing);
  if (updated.status === "error") return res.status(500).json({ success: false, message: "Erro ao atualizar turma.", code: "UPDATE_FAILED" });
  db.class_groups[idx] = updated.row as unknown as ClassGroup;
  markPersisted("class_groups", updated.row);
  res.json({ success: true, data: db.class_groups[idx] });
});

// 20. AULAS PRáTICAS
app.get("/api/v1/lessons", async (_req: Request, res: Response) => {
  res.json({ success: true, data: db.lessons });
});

app.post("/api/v1/lessons", async (req: Request, res: Response) => {
  const lesson = await saveLesson((req as any).user, req.body);
  res.status(201).json({ success: true, data: lesson });
});
app.put("/api/v1/lessons/:id", async (req: Request, res: Response) => {
  const lesson = await saveLesson(
    (req as any).user,
    req.body,
    Number(req.params.id),
  );
  res.json({ success: true, data: lesson });
});

// 21. EMPRéSTIMOS
app.get("/api/v1/loans", async (_req: Request, res: Response) => {
  res.json({ success: true, data: db.loans });
});

app.post("/api/v1/loans", async (req: Request, res: Response) => {
  const loan = await createLoan((req as any).user, req.body);
  res.status(201).json({ success: true, data: loan });
});
app.put("/api/v1/loans/:id", async (req: Request, res: Response) => {
  const loan = await returnLoan((req as any).user, Number(req.params.id), req.body);
  res.json({ success: true, data: loan });
});
app.patch("/api/v1/loans/:id", async (req: Request, res: Response) => {
  const loan = await updateLoan((req as any).user, Number(req.params.id), req.body);
  res.json({ success: true, data: loan });
});

// 22. OCORR+èNCIAS
app.get("/api/v1/occurrences", async (_req: Request, res: Response) => {
  res.json({ success: true, data: db.occurrences });
});

app.get("/api/v1/occurrences/:id", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    return res.status(400).json({
      success: false,
      message: "ID de ocorrência inválido.",
      code: "VALIDATION_ERROR",
    });
  }
  const occurrence = db.occurrences.find((o) => o.id === id);
  if (!occurrence) {
    return res.status(404).json({
      success: false,
      message: "Ocorrência não encontrada.",
      code: "NOT_FOUND",
    });
  }
  res.json({ success: true, data: occurrence });
});

app.post(
  "/api/v1/occurrences",
  authorize(["ADMIN", "ESTOQUE", "COORDENACAO"]),
  async (req: Request, res: Response) => {
    const ip = req.ip || "127.0.0.1";
    // Usa o usuário AUTENTICADO (JWT definido pelo middleware /api/v1), não o
    // header legado 'x-user-id'. Antes, testes que não enviavam esse header
    // atribuéam a ocorrência ao usuário padrúo (id=1), poluindo dados reais e
    // impedindo os testes de limpar seus próprios fixtures.
    const user = (req as any).user as User;
    const userId = user.id;

    const b = req.body || {};
    if (!b.title || !String(b.title).trim()) {
      return res.status(400).json({
        success: false,
        message: "Informe o tétulo da ocorrência.",
        code: "VALIDATION_ERROR",
      });
    }

    // Referências podem ter sido apagadas enquanto o formulário estava aberto.
    if (
      rejectInvalidReferences(res, [
        ["Patrimsnio", b.patrimony_id, db.patrimonies],
        ["Produto", b.product_id, db.products],
        ["Empréstimo", b.loan_id, db.loans],
        ["Aula", b.lesson_id, db.lessons],
      ])
    ) {
      return undefined;
    }

    // Nsmero gerado pelo servidor (sequence occurrences_code_seq): o navegador
    // mandava 'OCR-' + Date.now(), que colide no mesmo milissegundo.
    const occurrenceCode = await nextDocumentNumber(
      "occurrences_code_seq",
      "OCR-",
    );

    const payload = {
      occurrence_code: occurrenceCode,
      type: b.type || "Evento",
      title: String(b.title).trim(),
      description: b.description ? String(b.description).trim() : "",
      reported_by_id: b.reported_by_id ? Number(b.reported_by_id) : userId,
      severity: b.severity || "Baixa",
      status: b.status || "Aberta",
      patrimony_id: b.patrimony_id ? Number(b.patrimony_id) : null,
      product_id: b.product_id ? Number(b.product_id) : null,
      loan_id: b.loan_id ? Number(b.loan_id) : null,
      lesson_id: b.lesson_id ? Number(b.lesson_id) : null,
      images: b.images ?? [],
      attachments: b.attachments ?? [],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const created = await createUniqueOrRespond(
      res,
      "occurrences",
      payload,
      ["occurrenceCode"],
      "ocorrência",
    );
    if (!created) return undefined;

    const newOccurrence = created as unknown as Occurrence;
    db.occurrences.push(newOccurrence);
    markPersisted(
      "occurrences",
      newOccurrence as unknown as Record<string, unknown>,
    );

    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "REGISTRAR_OCORRENCIA",
      "Ocorrência",
      newOccurrence.id,
      `Ocorrência [${newOccurrence.occurrence_code}] registrada: ${newOccurrence.title}`,
    );
    res.status(201).json({ success: true, data: newOccurrence });
  },
);

app.put(
  "/api/v1/occurrences/:id",
  authorize(["ADMIN", "ESTOQUE", "COORDENACAO"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const ip = req.ip || "127.0.0.1";
    const user = (req as any).user as User;
    const userId = user.id;

    const idx = db.occurrences.findIndex((o) => o.id === id);
    if (idx === -1)
      return res
        .status(404)
        .json({ success: false, message: "Ocorrência não encontrada." });

    // Mesmo motivo do empréstimo: `occurrence_code` é chave natural e número de
    // documento, então não é renome+ível. O spread de `req.body` permitiria alter+í-lo.
    const {
      occurrence_code: _ignoredOccurrenceCode,
      id: _ignoredOccurrenceId,
      created_at: _ignoredOccurrenceCreatedAt,
      reported_by_id: _ignoredReporter,
      updated_at: _ignoredUpdatedAt,
      ...editable
    } = req.body as Partial<Occurrence>;
    const current = db.occurrences[idx];
    if (rejectInvalidReferences(res, [
      ["Patrimônio", editable.patrimony_id, db.patrimonies],
      ["Produto", editable.product_id, db.products],
      ["Empréstimo", editable.loan_id, db.loans],
      ["Aula", editable.lesson_id, db.lessons],
    ])) return undefined;
    db.occurrences[idx] = {
      ...current,
      ...editable,
      occurrence_code: current.occurrence_code,
      reported_by_id: current.reported_by_id,
      created_at: current.created_at,
      images: editable.images === undefined ? current.images : editable.images,
      attachments: editable.attachments === undefined ? current.attachments : editable.attachments,
      updated_at: new Date().toISOString(),
    };

    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "ATUALIZAR_OCORRENCIA",
      "Ocorrência",
      id,
      `Ocorrência [${db.occurrences[idx].occurrence_code}] atualizada`,
    );
    await saveDatabase();
    res.json({ success: true, data: db.occurrences[idx] });
  },
);

// 23. SUPORTE TéCNICO (CENTRAL DE AJUDA)
app.get("/api/v1/support", async (req: Request, res: Response) => {
  const user = (req as any).user as User;

  if (!user) {
    return res
      .status(401)
      .json({ success: false, message: "Usu+írio não autenticado." });
  }

  // ADMIN e TECNICO veem todos, outros veem apenas os seus
  if (user.role === "ADMIN" || user.role === "TECNICO") {
    return res.json({ success: true, data: db.support_tickets });
  }
  res.json({
    success: true,
    data: db.support_tickets.filter((t) => t.user_id === user.id),
  });
});

app.post("/api/v1/support", async (req: Request, res: Response) => {
  const ip = req.ip || "127.0.0.1";
  const user = (req as any).user as User;

  if (!user) {
    return res
      .status(401)
      .json({ success: false, message: "Usu+írio não autenticado." });
  }

  const { title, description, category, priority } = req.body;

  if (!title?.trim()) {
    return res
      .status(400)
      .json({ success: false, message: "Informe o tétulo do chamado." });
  }

  if (!description?.trim()) {
    return res.status(400).json({
      success: false,
      message: "Informe a descrição da dsvida ou problema.",
    });
  }

  // Nsmero do chamado vem de SEQUENCE (support_tickets_code_seq). O antigo
  // "SUP-<ano>-<linhas+1>" repetia o número depois de qualquer exclusão — com a
  // coluna UNIQUE, o usuário receberia "já existe" ao abrir um chamado novo.
  const ticketNumber = await nextDocumentNumber(
    "support_tickets_code_seq",
    "SUP-",
    6,
    String(new Date().getFullYear()),
  );

  const payload = {
    ticket_number: ticketNumber,
    user_id: user.id,
    user_name: user.name,
    title: title.trim(),
    description: description.trim(),
    category: category || "Sistema",
    priority: priority || "Baixa",
    status: "Aberto",
    attachments: req.body.attachments || [],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const created = await createUniqueOrRespond(
    res,
    "support_tickets",
    payload,
    ["ticketNumber"],
    "chamado",
  );
  if (!created) return undefined;

  const newTicket = created as unknown as SupportTicket;
  db.support_tickets.push(newTicket);
  markPersisted(
    "support_tickets",
    newTicket as unknown as Record<string, unknown>,
  );
  await addAuditLog(
    user.id,
    user.name,
    user.role,
    ip,
    "ABRIR_CHAMADO",
    "Suporte",
    newTicket.id,
    `Chamado [${newTicket.ticket_number}] aberto pelo usuário`,
  );
  res.status(201).json({ success: true, data: newTicket });
});

app.get("/api/v1/support/:id", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const ticket = db.support_tickets.find((t) => t.id === id);
  if (!ticket)
    return res
      .status(404)
      .json({ success: false, message: "Chamado não encontrado." });
  res.json({ success: true, data: ticket });
});

app.put(
  "/api/v1/support/:id",
  authorize(["ADMIN", "TECNICO"]),
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const ip = req.ip || "127.0.0.1";
    const user = (req as any).user as User;

    if (!user) {
      return res
        .status(401)
        .json({ success: false, message: "Usu+írio não autenticado." });
    }

    const idx = db.support_tickets.findIndex((t) => t.id === id);
    if (idx === -1)
      return res
        .status(404)
        .json({ success: false, message: "Chamado não encontrado." });

    const oldStatus = db.support_tickets[idx].status;
    // `ticket_number` é chave natural (índice UNIQUE) e número de documento, então
    // não é renome+ível — o spread de `req.body` permitiria alter+í-lo.
    const {
      ticket_number: _ignoredTicketNumber,
      id: _ignoredTicketId,
      created_at: _ignoredTicketCreatedAt,
      ...editable
    } = req.body as Partial<SupportTicket>;
    db.support_tickets[idx] = {
      ...db.support_tickets[idx],
      ...editable,
      ticket_number: db.support_tickets[idx].ticket_number,
      updated_at: new Date().toISOString(),
    };
    const newStatus = db.support_tickets[idx].status;

    if (newStatus === "Atendido" || newStatus === "Cancelado") {
      db.support_tickets[idx].closed_at = new Date().toISOString();
      await addAuditLog(
        user.id,
        user.name,
        user.role,
        ip,
        "ENCERRAR_CHAMADO",
        "Suporte",
        id,
        `Chamado [${db.support_tickets[idx].ticket_number}] finalizado`,
      );
    } else if (newStatus === "Em atendimento" && oldStatus === "Aberto") {
      await addAuditLog(
        user.id,
        user.name,
        user.role,
        ip,
        "ATENDER_CHAMADO",
        "Suporte",
        id,
        `Técnico iniciou atendimento do chamado [${db.support_tickets[idx].ticket_number}]`,
      );
    }

    await saveDatabase();
    res.json({ success: true, data: db.support_tickets[idx] });
  },
);

app.get("/api/v1/support/:id/messages", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const messages = db.support_messages.filter((m) => m.ticket_id === id);
  res.json({ success: true, data: messages });
});

app.post(
  "/api/v1/support/:id/messages",
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const user = (req as any).user as User;

    if (!user) {
      return res
        .status(401)
        .json({ success: false, message: "Usu+írio não autenticado." });
    }

    const ticket = db.support_tickets.find((t) => t.id === id);
    if (!ticket) {
      return res
        .status(404)
        .json({ success: false, message: "Chamado não encontrado." });
    }

    const text = req.body.text;

    if (!text || !String(text).trim()) {
      return res
        .status(400)
        .json({ success: false, message: "A mensagem não pode estar vazia." });
    }

    const newMessage: SupportMessage = {
      // `id` real atribuído pela sequence ao persistir.
      id: 0,
      ticket_id: id,
      author_id: user.id,
      author_name: user.name,
      author_role: user.role,
      text: text.trim(),
      created_at: new Date().toISOString(),
      read: false,
    };

    db.support_messages.push(newMessage);
    await saveDatabase();
    res.status(201).json({ success: true, data: newMessage });
  },
);

app.post(
  "/api/v1/support/:id/remote-access",
  async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    const ip = req.ip || "127.0.0.1";
    // Identidade do usuário AUTENTICADO (JWT validado pelo middleware /api/v1).
    // Nunca do header 'x-user-id' enviado pelo cliente (Fase 4 Grupo 1: impersonation).
    const user = (req as any).user as User;
    const userId = user.id;

    const newRequest: RemoteAccessRequest = {
      // `id` real atribuído pela sequence ao persistir.
      id: 0,
      ticket_id: id,
      requester_id: userId,
      technician_id: req.body.technician_id || 0,
      reason: req.body.reason || "Necessidade de suporte técnico avançado",
      status: "PENDENTE",
      created_at: new Date().toISOString(),
    };

    db.remote_access_requests.push(newRequest);
    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "SOLICITAR_ACESSO_REMOTO",
      "Suporte",
      id,
      `Solicitação de acesso remoto para o chamado #${id}`,
    );
    await saveDatabase();
    res.status(201).json({ success: true, data: newRequest });
  },
);

app.put(
  "/api/v1/support/:id/remote-access/:requestId",
  authorize(["ADMIN", "TECNICO"]),
  async (req: Request, res: Response) => {
    const requestId = Number(req.params.requestId);
    const ip = req.ip || "127.0.0.1";
    // Identidade do usuário AUTENTICADO (JWT validado pelo middleware /api/v1).
    // Nunca do header 'x-user-id' enviado pelo cliente (Fase 4 Grupo 1: impersonation).
    const user = (req as any).user as User;
    const userId = user.id;

    const idx = db.remote_access_requests.findIndex((r) => r.id === requestId);
    if (idx === -1)
      return res
        .status(404)
        .json({ success: false, message: "Solicitação não encontrada." });

    const oldStatus = db.remote_access_requests[idx].status;
    db.remote_access_requests[idx].status = req.body.status;

    if (req.body.status === "AUTORIZADO") {
      db.remote_access_requests[idx].authorized_at = new Date().toISOString();
      await addAuditLog(
        user.id,
        user.name,
        user.role,
        ip,
        "AUTORIZAR_ACESSO_REMOTO",
        "Suporte",
        requestId,
        `Usu+írio autorizou acesso remoto para o chamado #${db.remote_access_requests[idx].ticket_id}`,
      );
    }

    await saveDatabase();
    res.json({ success: true, data: db.remote_access_requests[idx] });
  },
);

// 15. CONFIGURA+ç+òES E BACKUP (/api/v1/settings, /api/v1/backup) - TEL-015 / RN-029 / RN-034
app.get("/api/v1/settings", async (_req: Request, res: Response) => {
  // O `logo` gravado é uma referência a um anexo (/api/v1/files/:id). Havia um
  // valor legado ("/logo-ceet.png") apontando para um arquivo que não existe no
  // servidor: a interface recebia a string, tentava renderizar e mostrava imagem
  // quebrada — e, como o PUT valida a referência, o salvamento era recusado com
  // 400 sem que o usuário pudesse corrigir. Aqui a referência é conferida contra a
  // tabela `files` e o que não resolve volta vazio, que a tela entende como
  // "sem logo" e pode sobrescrever.
  const stored = String(db.settings.logo ?? "").trim();
  const match = /^\/api\/v1\/files\/(\d+)$/.exec(stored);
  let logo = stored;
  if (match) {
    const meta = await getFileMeta(Number(match[1]));
    if (!meta) logo = "";
  } else if (stored) {
    logo = "";
  }

  res.json({ success: true, data: { ...db.settings, logo } });
});

app.put(
  "/api/v1/settings",
  authorize(["ADMIN"]),
  async (req: Request, res: Response) => {
    const {
      institution_name,
      expiration_alert_days,
      backup_retention_days,
      fifo_mode,
      theme,
      logo,
    } = req.body || {};
    const ip = req.ip || "127.0.0.1";
    const user = (req as any).user as User;
    const errors: { field: string; message: string }[] = [];

    // Todas as validaotações são feitas ANTES de tocar em `db.settings`: o endpoint
    // anterior aceitava qualquer valor e ss persistia depois, então um dado inválido
    // ficava gravado e a interface mostrava 200 mesmo depois de o servidor recusar.
    if (institution_name !== undefined) {
      const name = String(institution_name).trim();
      if (!name) {
        errors.push({
          field: "institution_name",
          message: "Informe o nome da instituição.",
        });
      } else if (name.length > 120) {
        errors.push({
          field: "institution_name",
          message: "O nome da instituição deve ter no m+íximo 120 caracteres.",
        });
      }
    }

    if (expiration_alert_days !== undefined) {
      const days = Number(expiration_alert_days);
      // `if (expiration_alert_days)` não detectava 0 nem texto: 0 era ignorado em
      // silãncio e "abc" virava NaN gravado como alerta de validade.
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        errors.push({
          field: "expiration_alert_days",
          message:
            "Informe o alerta de validade em dias inteiros entre 1 e 365.",
        });
      }
    }

    if (backup_retention_days !== undefined) {
      const retention = Number(backup_retention_days);
      // Mesmo intervalo do alerta de validade (Fase 2 item #9: o campo existia
      // no banco e no GET, mas o PUT o ignorava e a tela não o exibia).
      if (!Number.isInteger(retention) || retention < 1 || retention > 365) {
        errors.push({
          field: "backup_retention_days",
          message:
            "Informe a retenção de backups em dias inteiros entre 1 e 365.",
        });
      }
    }

    if (
      theme !== undefined &&
      !(SETTINGS_THEMES as readonly string[]).includes(String(theme))
    ) {
      errors.push({
        field: "theme",
        message: `Tema inválido: use ${SETTINGS_THEMES.map((t) => `"${t}"`).join(", ")}.`,
      });
    }

    // O logo é uma referência a um anexo gravado por POST /api/v1/files. O endpoint
    // anterior ignorava o campo: a tela mostrava "salvo" e o logo nunca mudava.
    // Aceitar uma string livre deixaria o <img> apontar para um caminho que não
    // existe (é o caso do "/logo-ceet.png" que estava gravado), então a referência
    // precisa apontar para uma linha real da tabela `files`.
    let logoRef: string | null = null;
    if (logo !== undefined) {
      const value = String(logo ?? "").trim();
      if (!value) {
        logoRef = ""; // string vazia = remover o logo
      } else {
        const match = /^\/api\/v1\/files\/(\d+)$/.exec(value);
        if (!match) {
          errors.push({
            field: "logo",
            message: "Logo inválido: envie o arquivo pelo campo de upload.",
          });
        } else {
          const fileId = Number(match[1]);
          const meta = await getFileMeta(fileId);
          if (!meta) {
            errors.push({
              field: "logo",
              message:
                "O arquivo do logo não foi encontrado. Envie o arquivo novamente.",
            });
          } else if (!String(meta.mime_type || "").startsWith("image/")) {
            errors.push({
              field: "logo",
              message: "O logo precisa ser uma imagem (PNG, JPG ou WEBP).",
            });
          } else {
            logoRef = value;
          }
        }
      }
    }

    if (errors.length) {
      return res.status(400).json({
        success: false,
        message: errors[0].message,
        code: "VALIDATION_ERROR",
        errors,
      });
    }

    if (institution_name !== undefined)
      db.settings.institution_name = String(institution_name).trim();
    if (expiration_alert_days !== undefined)
      db.settings.expiration_alert_days = Number(expiration_alert_days);
    if (backup_retention_days !== undefined)
      db.settings.backup_retention_days = Number(backup_retention_days);
    if (fifo_mode !== undefined) db.settings.fifo_mode = Boolean(fifo_mode);
    if (theme !== undefined)
      db.settings.theme = String(theme) as Settings["theme"];
    if (logoRef !== null) db.settings.logo = logoRef;

    await addAuditLog(
      user.id,
      user.name,
      user.role,
      ip,
      "ALTERAR_CONFIGURACAO",
      "Configuraotações",
      1,
      `Par+ómetros atualizados no servidor (Alerta validade: ${db.settings.expiration_alert_days} dias) (RN-050)`,
    );
    await saveDatabase();

    res.json({
      success: true,
      message: "Configuraotações atualizadas com sucesso!",
      data: db.settings,
    });
  },
);

// Endpoint administrativo para Limpeza Total do Estoque para recebimento do Acervo Real CEET

// ==========================================
// Favicon (Fase 2 item #8).
//
// Navegadores pedem /favicon.ico automaticamente; sem isto o console enchia
// de 404. Serve o SVG psblico com cache de 1 dia. Se o arquivo não existir,
// responde 204 (sem contesdo) em vez de 404, para não gerar ruído.
// Registrado antes do 404 JSON da API e dos middlewares do Vite.
const FAVICON_CANDIDATES = [
  path.resolve(process.cwd(), "public/favicon.svg"),
  path.resolve(process.cwd(), "dist/favicon.svg"),
];
app.get(["/favicon.ico", "/favicon.svg"], (_req: Request, res: Response) => {
  const found = FAVICON_CANDIDATES.find((p) => fs.existsSync(p));
  if (!found) return res.status(204).end();
  res.setHeader("Content-Type", "image/svg+xml");
  res.setHeader("Cache-Control", "public, max-age=86400");
  const stream = fs.createReadStream(found);
  stream.on("error", () => {
    if (!res.headersSent) return res.status(204).end();
    res.end();
  });
  stream.pipe(res);
});

registerEnhancementRoutes(app);

// ==========================================
// 404 da API em JSON.
//
// Sem isto, uma rota inexistente sob /api/v1 caéa no HTML do Express (Vercel) ou
// no fallback SPA do Vite (dev, com HTTP 200 e index.html). O frontend fazia
// res.json() sobre HTML e o usuário viava um erro genérico, sem indicação de que
// a URL estava errada.
app.use("/api/v1", (_req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    message: "Endpoint não encontrado.",
    code: "NOT_FOUND",
  });
});

// Middleware de erro final: converte erros propagados por rotas (sync e async)
// em resposta JSON, evitando hang/crash do servidor (robustez multi-computador).
// Erros de corpo (JSON malformado = 400, corpo acima do limite = 413) têm status
// próprio (Fase 5 Grupo 6): antes caéam no 500 genérico, escondendo erro do cliente.
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) {
    return _next(err);
  }
  const errType = (err as { type?: string })?.type;
  const errStatus = (err as { status?: number })?.status;
  if (errType === "entity.parse.failed") {
    console.error("[CEET-SERVER] Corpo JSON invalido:", err?.message || err);
    return res.status(400).json({
      success: false,
      message: "Corpo da requisicao com JSON invalido.",
      code: "VALIDATION_ERROR",
    });
  }
  if (errType === "entity.too.large" || errStatus === 413) {
    console.error("[CEET-SERVER] Corpo acima do limite:", err?.message || err);
    return res.status(413).json({
      success: false,
      message: "Corpo da requisição acima do limite permitido.",
      code: "PAYLOAD_TOO_LARGE",
    });
  }
  if (errStatus && errStatus >= 400 && errStatus < 500)
    return res.status(errStatus).json({
      success: false,
      message: err.message,
      code: err.code || "VALIDATION_ERROR",
    });
  if (err?.code === "23505")
    return res.status(409).json({
      success: false,
      message: "Cadastro repetido. Atualize a lista e confira os códigos.",
      code: "DUPLICATE_RECORD",
    });
  if (["23503", "23502", "22P02"].includes(err?.code))
    return res.status(400).json({
      success: false,
      message:
        "Há um campo ausente ou uma referência que não existe. Confira o cadastro.",
      code: "INVALID_REFERENCE",
    });
  console.error(
    "[CEET-SERVER] Erro em rota:",
    err?.stack || err?.message || err || "Desconhecido",
  );
  res.status(500).json({
    success: false,
    message: "Erro interno do servidor.",
    code: "INTERNAL_ERROR",
  });
});

// Middleware Vite em ambiente de desenvolvimento ou estático no build (Conforme documentação)
export async function initializeServer() {
  await loadDatabase();
}

/**
 * Força a recarga séncrona do cache em memória a partir do PostgreSQL.
 *
 * +Ütil após operaotações SQL diretas (INSERT/DELETE) feitas fora do middleware,
 * como as feitas pelos helpers de teste (insertUser, purgeAllTestResidue).
 * O middleware de /api/v1 já faz refresh autom+ítico antes de cada request;
 * esta função existe para situaotações em que o teste precisa garantir que o
 * cache está atualizado ANTES de fazer login ou qualquer operação que dependa
 * dos dados recentes.
 */
export async function refreshDatabase(): Promise<void> {
  try {
    await refreshFromPostgres();
  } catch (e) {
    console.error("[CEET-TEST] Falha ao forçar refresh do cache:", e);
  }
}

// Desenvolvimento local: inicia Express normalmente. No Vercel, o adaptador
// serverless (api/index.ts) importa o app e não chama listen().
if (!process.env.VERCEL) {
  async function startServer() {
    await loadDatabase();
    if (process.env.NODE_ENV === "production") {
      app.use(express.static(path.resolve("dist")));
      app.get("*", (_req: Request, res: Response) =>
        res.sendFile(path.resolve("dist/index.html")),
      );
    } else {
      const { createServer: createViteServer } = await import("vite");
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: false },
        appType: "spa",
      });
      app.use(vite.middlewares);
    }
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`[CEET-SERVER] Servidor rodando em http://localhost:${PORT}`);
    });
  }
  startServer();
}
