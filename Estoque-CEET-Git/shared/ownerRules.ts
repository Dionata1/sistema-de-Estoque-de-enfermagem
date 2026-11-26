/**
 * Regras puras do proprietário protegido (OWNER).
 *
 * O OWNER não é um papel novo: é a conta ADMIN já existente com a condição
 * persistida `is_owner = true`. Nada aqui toca autenticação, senha, hash bcrypt,
 * JWT ou sessão — apenas decide se uma operação administrativa é permitida.
 */

export const OWNER_EMAIL = "admin@ceet.edu.br";

export interface OwnerActor {
  id: number;
  role?: string;
  is_owner?: boolean;
}

export interface OwnerTarget {
  id: number;
  role?: string;
  active?: boolean;
  status?: string;
  is_owner?: boolean;
}

export type OwnerOperation =
  | "create"
  | "update"
  | "status"
  | "delete"
  | "reset-password";

export interface OwnerChange {
  role?: unknown;
  active?: unknown;
  status?: unknown;
  is_owner?: unknown;
  [field: string]: unknown;
}

export interface OwnerViolation {
  code: string;
  message: string;
}

export function isOwner(user?: OwnerActor | OwnerTarget | null): boolean {
  return Boolean(user && user.is_owner === true);
}

function hasOwn(obj: unknown, key: string): boolean {
  return Boolean(
    obj &&
      typeof obj === "object" &&
      Object.prototype.hasOwnProperty.call(obj, key),
  );
}

function deactivates(status: unknown, active: unknown): boolean {
  if (active === false) return true;
  if (typeof status === "string") {
    const normalized = status.trim();
    if (normalized.length > 0 && normalized !== "Ativo") return true;
  }
  return false;
}

/**
 * Devolve o erro de proteção, ou `null` quando a operação pode seguir.
 *
 * - A condição de proprietário NUNCA é gravável pela API (criação ou edição).
 * - ADMIN comum não altera, desativa, exclui nem redefine senha do OWNER.
 * - O próprio OWNER não pode se rebaixar, se desativar ou se excluir, para que
 *   sempre exista exatamente um proprietário ativo.
 */
export function ownerProtectionError(
  actor: OwnerActor | undefined,
  target: OwnerTarget | undefined,
  operation: OwnerOperation,
  change: OwnerChange = {},
): OwnerViolation | null {
  if (
    hasOwn(change, "is_owner") ||
    (typeof change.role === "string" &&
      change.role.trim().toUpperCase() === "OWNER")
  ) {
    return {
      code: "OWNER_FLAG_IMMUTABLE",
      message: "A condição de proprietário não pode ser alterada pela API.",
    };
  }

  if (!target || !target.is_owner) return null;

  if (!isOwner(actor)) {
    return {
      code: "OWNER_PROTECTED",
      message:
        "Apenas o proprietário protegido pode executar esta operação sobre a própria conta.",
    };
  }

  if (operation === "delete") {
    return {
      code: "OWNER_PROTECTED",
      message: "O proprietário protegido não pode ser excluído.",
    };
  }

  if (
    (operation === "status" || operation === "update") &&
    deactivates(change.status, change.active)
  ) {
    return {
      code: "OWNER_STATUS_LOCKED",
      message: "O proprietário protegido não pode ser desativado ou bloqueado.",
    };
  }

  if (
    operation === "update" &&
    change.role !== undefined &&
    String(change.role) !== "ADMIN"
  ) {
    return {
      code: "OWNER_ROLE_LOCKED",
      message: "O papel ADMIN do proprietário protegido não pode ser rebaixado.",
    };
  }

  return null;
}

/**
 * Valor de `is_owner` a gravar. Rotas nunca definem o flag: linhas novas nascer
 * `false` e linhas existentes preservam exatamente o valor já persistido.
 */
export function ownerFlagForWrite(
  persistedIsOwner: boolean | undefined,
  isNew: boolean,
): boolean {
  return isNew ? false : persistedIsOwner === true;
}
