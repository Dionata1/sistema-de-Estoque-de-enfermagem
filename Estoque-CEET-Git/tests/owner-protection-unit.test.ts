import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isOwner,
  ownerFlagForWrite,
  ownerProtectionError,
} from "../shared/ownerRules";

const owner = { id: 1, role: "ADMIN", is_owner: true };
const admin = { id: 2, role: "ADMIN", is_owner: false };
const stock = { id: 3, role: "ESTOQUE", is_owner: false };

test("proprietário é reconhecido pela condição persistida, não pelo id", () => {
  assert.equal(isOwner(owner), true);
  assert.equal(isOwner({ id: 1, role: "ADMIN", is_owner: false }), false);
  assert.equal(isOwner(admin), false);
  assert.equal(isOwner(undefined), false);
});

test("API nunca pode gravar a condição de proprietário", () => {
  for (const operation of ["create", "update", "status", "delete", "reset-password"] as const) {
    assert.equal(
      ownerProtectionError(owner, stock, operation, { is_owner: true })?.code,
      "OWNER_FLAG_IMMUTABLE",
    );
    assert.equal(
      ownerProtectionError(owner, stock, operation, { is_owner: false })?.code,
      "OWNER_FLAG_IMMUTABLE",
    );
  }
  assert.equal(
    ownerProtectionError(owner, stock, "update", { role: "OWNER" })?.code,
    "OWNER_FLAG_IMMUTABLE",
  );
});

test("ADMIN comum não altera, desativa, exclui nem redefine senha do OWNER", () => {
  assert.equal(
    ownerProtectionError(admin, owner, "update", { name: "Invadido" })?.code,
    "OWNER_PROTECTED",
  );
  assert.equal(
    ownerProtectionError(admin, owner, "status", { status: "Inativo" })?.code,
    "OWNER_PROTECTED",
  );
  assert.equal(
    ownerProtectionError(admin, owner, "delete")?.code,
    "OWNER_PROTECTED",
  );
  assert.equal(
    ownerProtectionError(admin, owner, "reset-password", { newPassword: "x" })?.code,
    "OWNER_PROTECTED",
  );
});

test("OWNER administra outros usuários, mas não se rebaixa nem se exclui", () => {
  assert.equal(
    ownerProtectionError(owner, admin, "reset-password", { newPassword: "Nova#1234" }),
    null,
  );
  assert.equal(ownerProtectionError(owner, admin, "delete"), null);
  assert.equal(ownerProtectionError(owner, stock, "update", { name: "Ok" }), null);
  assert.equal(
    ownerProtectionError(owner, owner, "reset-password", { newPassword: "Nova#1234" }),
    null,
  );
  assert.equal(
    ownerProtectionError(owner, owner, "delete")?.code,
    "OWNER_PROTECTED",
  );
  assert.equal(
    ownerProtectionError(owner, owner, "status", { active: false })?.code,
    "OWNER_STATUS_LOCKED",
  );
  assert.equal(
    ownerProtectionError(owner, owner, "update", { role: "ESTOQUE" })?.code,
    "OWNER_ROLE_LOCKED",
  );
  assert.equal(
    ownerProtectionError(owner, owner, "update", { role: "ADMIN", name: "Ajuste" }),
    null,
  );
});

test("ADMIN comum conserva as permissões sobre contas comuns", () => {
  assert.equal(ownerProtectionError(admin, stock, "update", { name: "Ok" }), null);
  assert.equal(ownerProtectionError(admin, stock, "status", { status: "Inativo" }), null);
  assert.equal(ownerProtectionError(admin, stock, "delete"), null);
  assert.equal(
    ownerProtectionError(admin, stock, "reset-password", { newPassword: "Nova#1234" }),
    null,
  );
  assert.equal(ownerProtectionError(admin, undefined, "create", { role: "ADMIN" }), null);
});

test("gravação preserva o flag persistido e nunca cria um segundo OWNER", () => {
  assert.equal(ownerFlagForWrite(undefined, true), false);
  assert.equal(ownerFlagForWrite(false, false), false);
  assert.equal(ownerFlagForWrite(true, false), true);
});
