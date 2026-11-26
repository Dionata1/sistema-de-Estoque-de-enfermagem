/**
 * CEET Estoque de Enfermagem - Redefinição segura da senha do Administrador Geral.
 *
 * Uso (terminal interativo):
 *   npx tsx scripts/reset-admin-password.ts
 *
 * A senha nunca é recebida por argumento, variável de ambiente, arquivo ou log.
 * Ela é digitada duas vezes com entrada oculta e validada uma terceira vez, de
 * forma independente, antes de qualquer gravação. A conta é localizada pelo
 * e-mail exato e pela permissão ADMIN; nenhum outro usuário é afetado.
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
import { closePool, getPool } from "../db/index";
import { readHidden, readSecretTwice } from "./hidden-input";
import { verifyAdminLogin } from "./verify-admin-login";

const ADMIN_EMAIL = "admin@ceet.edu.br";
const STRONG_PASSWORD =
  /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&#^()_+=-]).{8,}$/;

async function main(): Promise<void> {
  const pool = getPool();
  try {
    const found = await pool.query(
      `SELECT id, name, role, status, active
         FROM users
        WHERE lower(btrim(email)) = lower(btrim($1))`,
      [ADMIN_EMAIL],
    );
    if (found.rows.length !== 1) {
      throw new Error(
        "Não foi encontrada exatamente uma conta com o e-mail do Administrador Geral.",
      );
    }
    const admin = found.rows[0];
    if (admin.role !== "ADMIN") {
      throw new Error("A conta encontrada não possui permissão ADMIN.");
    }
    if (admin.active !== true || admin.status !== "Ativo") {
      throw new Error(
        "A conta não está ativa. Libere o acesso pelo fluxo administrativo antes de redefinir a senha.",
      );
    }

    const password = await readSecretTwice(
      "Nova senha do Administrador Geral: ",
      "Confirme a nova senha: ",
    );
    if (password.length < 6) {
      throw new Error("A senha deve ter no mínimo 6 caracteres.");
    }
    if (!STRONG_PASSWORD.test(password)) {
      throw new Error(
        "A nova senha deve ter ao menos 8 caracteres, com maiúscula, minúscula, número e símbolo.",
      );
    }

    const hash = bcrypt.hashSync(password, 10);

    const independent = await readHidden(
      "Digite a senha novamente para validar o acesso: ",
    );
    if (!bcrypt.compareSync(independent, hash)) {
      throw new Error(
        "A entrada de validação não confere com a senha informada. Nenhuma alteração foi feita.",
      );
    }

    const now = new Date().toISOString();
    const updated = await pool.query(
      `UPDATE users
          SET password = $2,
              failed_attempts = 0,
              locked_until = NULL,
              last_password_change = $3
        WHERE id = $1
          AND role = 'ADMIN'
          AND lower(btrim(email)) = lower(btrim($4))`,
      [admin.id, hash, now, ADMIN_EMAIL],
    );
    if (updated.rowCount !== 1) {
      throw new Error(
        "A redefinição não afetou exatamente uma conta. Nenhuma outra alteração foi feita.",
      );
    }

    await pool.query(
      `INSERT INTO audit_logs
         (user_id, user_name, user_role, ip, action, entity, entity_id, details, result, created_at)
       VALUES ($1, $2, 'ADMIN', 'localhost', 'USUARIO_SENHA_REDEFINIDA', 'users', $3, $4, 'SUCESSO', $5)`,
      [
        admin.id,
        admin.name,
        String(admin.id),
        "Redefinição de senha via scripts/reset-admin-password.ts",
        now,
      ],
    );

    console.log(
      `[CEET] Senha do Administrador Geral redefinida (id ${Number(admin.id)}). Tentativas e bloqueio automático foram limpos; a proteção contra bloqueios permanece ativa.`,
    );
    await verifyAdminLogin(ADMIN_EMAIL, independent);
  } finally {
    await closePool();
  }
}

main().catch((error) => {
  console.error(
    "[CEET] Falha ao redefinir a senha do Administrador Geral:",
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
});
