/**
 * CEET Estoque de Enfermagem - Cria a conta inicial do Administrador Geral.
 *
 * Uso (execute diretamente em um terminal interativo):
 *   npm run create:admin -- --email admin@ceet.edu.br --name "Administrador Geral"
 *
 * A senha NÃO é passada por argumento nem por variável de ambiente: ela é
 * solicitada duas vezes no terminal com entrada oculta preservando Unicode,
 * símbolos de teclado ABNT2 e colagem. Entradas diferentes encerram sem gravar.
 * Se o e-mail já estiver cadastrado, o script não altera nada e encerra.
 *
 * O hash é gerado com bcryptjs (mesmo algoritmo e custo do sistema:
 * bcrypt.hashSync(senha, 10)) e a coluna password nunca recebe texto puro.
 */

import "dotenv/config";
import bcrypt from "bcryptjs";
import { closePool, getPool } from "../db/index";
import { readSecretTwice } from "./hidden-input";
import { verifyAdminLogin } from "./verify-admin-login";

interface Args {
  name?: string;
  email: string;
}

function parseArgs(argv: string[]): Args {
  if (argv.includes("--password")) {
    throw new Error(
      "Por segurança, --password não é aceito. A senha será solicitada pelo terminal.",
    );
  }

  const args: Args = { email: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = () => argv[i + 1];
    if (token === "--name") {
      args.name = next() ?? "";
      i += 1;
    } else if (token === "--email") {
      args.email = next() ?? "";
      i += 1;
    } else {
      throw new Error(`Argumento desconhecido: ${token}`);
    }
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const email = args.email.trim().toLowerCase();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Informe um e-mail válido com --email.");
  }

  const pool = getPool();
  const existing = await pool.query(
    "SELECT id FROM users WHERE lower(btrim(email)) = lower(btrim($1))",
    [email],
  );
  if (existing.rows.length > 0) {
    console.log(
      `[CEET] Já existe uma conta com este e-mail (id ${Number(existing.rows[0].id)}). Nenhuma conta foi duplicada ou alterada.`,
    );
    await closePool();
    return;
  }

  const password = await readSecretTwice(
    "Senha inicial do Administrador Geral: ",
    "Confirme a senha do Administrador Geral: ",
  );
  if (password.length < 6) {
    throw new Error("A senha deve ter no mínimo 6 caracteres.");
  }

  const now = new Date().toISOString();
  const name = args.name?.trim() || "Administrador Geral";
  const hash = bcrypt.hashSync(password, 10);

  const nextId = await pool.query(
    "SELECT nextval(pg_get_serial_sequence('users', 'id'))::bigint AS next",
  );
  const userId = Number(nextId.rows[0].next);

  try {
    await pool.query(
      `INSERT INTO users
         (id, name, email, role, user_type, status, active, created_at, password, must_change_password, last_password_change)
       VALUES ($1, $2, $3, 'ADMIN', 'Administrador', 'Ativo', true, $4, $5, false, $4)`,
      [userId, name, email, now, hash],
    );
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      console.log(
        "[CEET] A conta já foi criada por outra sessão. Nenhuma conta foi duplicada ou alterada.",
      );
      await closePool();
      return;
    }
    throw error;
  }

  await pool.query(
    `INSERT INTO audit_logs
       (user_id, user_name, user_role, ip, action, entity, entity_id, details, result, created_at)
     VALUES ($1, $2, 'ADMIN', 'localhost', 'USUARIO_ADMIN_CRIADO', 'users', $3, $4, 'SUCESSO', $5)`,
    [userId, name, String(userId), "Administrador Geral criado via scripts/create-admin.ts", now],
  );

  console.log(`[CEET] Administrador Geral criado: ${email} (id ${userId}).`);
  await verifyAdminLogin(email, password);
  await closePool();
}

main().catch((error) => {
  console.error(
    "[CEET] Falha ao criar o Administrador Geral:",
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
});
