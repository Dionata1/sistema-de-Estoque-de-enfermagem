/**
 * Cobertura de integração do proprietário protegido (OWNER).
 *
 * Exige banco PostgreSQL descartável com as migrações 0000-0010 aplicadas:
 *   CEET_TEST_DATABASE_URL=... CEET_ALLOW_DB_TESTS=1 npm run test:owner
 * Nunca aponta para o banco da instituição (bloqueio em tests/helpers.ts).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { getPool } from "../db/index";
import {
  api,
  closeDb,
  getApp,
  insertUser,
  login,
  purgeAllTestResidue,
  purgeTestResidue,
  uniq,
} from "./helpers";

interface TestUser {
  id: number;
  email: string;
  password: string;
  role: string;
}

let app: any;
let server: any;
let base: string;
let ownerUser: TestUser;
let adminUser: TestUser;
let stockUser: TestUser;
let ownerToken: string;
let adminToken: string;

before(async () => {
  await purgeAllTestResidue();
  app = await getApp();
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  const pool = getPool();
  const idResult = await pool.query(
    "SELECT nextval(pg_get_serial_sequence('users','id')) AS id",
  );
  const id = Number(idResult.rows[0].id);
  const password = `${uniq("Owner")}!A1`;
  ownerUser = {
    id,
    email: uniq("owner@ceet.test"),
    password,
    role: "ADMIN",
  };
  await pool.query(
    `INSERT INTO users
       (id,name,email,role,status,active,created_at,password,must_change_password,is_owner)
     VALUES ($1,$2,$3,'ADMIN','Ativo',true,$4,$5,false,true)`,
    [
      id,
      "Proprietário de Teste",
      ownerUser.email,
      new Date().toISOString(),
      bcrypt.hashSync(password, 10),
    ],
  );

  adminUser = await insertUser({
    name: "Admin Comum",
    email: uniq("admin-comum@ceet.test"),
    role: "ADMIN",
    password: `${uniq("Admin")}!A1`,
  });
  stockUser = await insertUser({
    name: "Estoques",
    email: uniq("estoque@ceet.test"),
    role: "ESTOQUE",
    password: `${uniq("Stock")}!A1`,
  });

  ownerToken = (await login(base, ownerUser.email, ownerUser.password)).token;
  adminToken = (await login(base, adminUser.email, adminUser.password)).token;
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await purgeTestResidue();
  await closeDb();
});

test("1. OWNER entra com as credenciais atuais e mantém o papel ADMIN", async () => {
  const result = await login(base, ownerUser.email, ownerUser.password);
  assert.ok(result.token);
  assert.equal(result.user.role, "ADMIN");
  const me = await api(base, "/api/v1/auth/me", { token: result.token });
  assert.equal(me.status, 200);
  assert.equal(Number(me.json.data.id), ownerUser.id);
  assert.equal(me.json.data.is_owner, true);
});

test("2. ADMIN comum entra normalmente, sem a condição de proprietário", async () => {
  const result = await login(base, adminUser.email, adminUser.password);
  assert.ok(result.token);
  const me = await api(base, "/api/v1/auth/me", { token: result.token });
  assert.equal(me.status, 200);
  assert.equal(Number(me.json.data.id), adminUser.id);
  assert.equal(me.json.data.is_owner, false);
});

test("3. ADMIN comum não consegue alterar o OWNER", async () => {
  const before = await api(base, "/api/v1/users", { token: adminToken });
  const original = before.json.data.find((u: any) => u.id === ownerUser.id);

  const attempt = await api(base, `/api/v1/users/${ownerUser.id}`, {
    method: "PUT",
    token: adminToken,
    body: { name: "INVASAO" },
  });
  assert.equal(attempt.status, 403);
  assert.equal(attempt.json.code, "OWNER_PROTECTED");

  const demote = await api(base, `/api/v1/users/${ownerUser.id}`, {
    method: "PUT",
    token: adminToken,
    body: { role: "ESTOQUE" },
  });
  assert.equal(demote.status, 403);
  assert.equal(demote.json.code, "OWNER_PROTECTED");

  const deactivate = await api(base, `/api/v1/users/${ownerUser.id}/status`, {
    method: "PUT",
    token: adminToken,
    body: { status: "Inativo" },
  });
  assert.equal(deactivate.status, 403);
  assert.equal(deactivate.json.code, "OWNER_PROTECTED");

  const exclude = await api(base, `/api/v1/users/${ownerUser.id}`, {
    method: "DELETE",
    token: adminToken,
  });
  assert.equal(exclude.status, 403);
  assert.equal(exclude.json.code, "OWNER_PROTECTED");

  const afterList = await api(base, "/api/v1/users", { token: adminToken });
  const current = afterList.json.data.find((u: any) => u.id === ownerUser.id);
  assert.equal(current.name, original.name);
});

test("4. ADMIN comum não consegue redefinir a senha do OWNER", async () => {
  const attempt = await api(
    base,
    `/api/v1/users/${ownerUser.id}/reset-password`,
    {
      method: "POST",
      token: adminToken,
      body: { newPassword: "Invadiu@123" },
    },
  );
  assert.equal(attempt.status, 403);
  assert.equal(attempt.json.code, "OWNER_PROTECTED");
  assert.ok((await login(base, ownerUser.email, ownerUser.password)).token);
});

test("5. ADMIN comum não consegue promover a si próprio nem criar outro OWNER", async () => {
  for (const body of [{ is_owner: true }, { role: "OWNER" }]) {
    const attempt = await api(base, `/api/v1/users/${adminUser.id}`, {
      method: "PUT",
      token: adminToken,
      body,
    });
    assert.equal(attempt.status, 403);
    assert.equal(attempt.json.code, "OWNER_FLAG_IMMUTABLE");
  }
  const created = await api(base, "/api/v1/users", {
    method: "POST",
    token: adminToken,
    body: {
      name: "Falso owner",
      email: uniq("falso-owner@ceet.test"),
      role: "ESTOQUE",
      temporary_password: "Falso@1234",
      is_owner: true,
    },
  });
  assert.equal(created.status, 403);
  assert.equal(created.json.code, "OWNER_FLAG_IMMUTABLE");

  const me = await api(base, "/api/v1/auth/me", { token: adminToken });
  assert.equal(me.json.data.is_owner, false);
});

test("6. OWNER administra os demais usuários", async () => {
  const created = await api(base, "/api/v1/users", {
    method: "POST",
    token: ownerToken,
    body: {
      name: "Criado pelo OWNER",
      email: uniq("criado-owner@ceet.test"),
      role: "ESTOQUE",
      temporary_password: "Criado@123",
      permissions: ["Dashboard"],
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.data.is_owner, false);

  const newAdminEmail = uniq("admin-novo@ceet.test");
  const newAdmin = await api(base, "/api/v1/users", {
    method: "POST",
    token: ownerToken,
    body: {
      name: "Admin criado pelo OWNER",
      email: newAdminEmail,
      role: "ADMIN",
      temporary_password: "NovoAdmin@123",
    },
  });
  assert.equal(newAdmin.status, 201);
  assert.equal(newAdmin.json.data.role, "ADMIN");
  assert.equal(newAdmin.json.data.is_owner, false);
  assert.ok((await login(base, newAdminEmail, "NovoAdmin@123")).token);

  const reset = await api(
    base,
    `/api/v1/users/${adminUser.id}/reset-password`,
    {
      method: "POST",
      token: ownerToken,
      body: { newPassword: "Temporaria@123" },
    },
  );
  assert.equal(reset.status, 200);

  const temporary = (
    await login(base, adminUser.email, "Temporaria@123")
  ).token;
  const change = await api(base, "/api/v1/auth/change-password", {
    method: "POST",
    token: temporary,
    body: {
      currentPassword: "Temporaria@123",
      newPassword: "AdminFinal@123",
    },
  });
  assert.equal(change.status, 200);
  adminToken = (await login(base, adminUser.email, "AdminFinal@123")).token;
});

test("7. Não é possível criar um segundo OWNER", async () => {
  const byApi = await api(base, `/api/v1/users/${adminUser.id}`, {
    method: "PUT",
    token: ownerToken,
    body: { is_owner: true },
  });
  assert.equal(byApi.status, 403);
  assert.equal(byApi.json.code, "OWNER_FLAG_IMMUTABLE");

  await assert.rejects(
    getPool().query("UPDATE users SET is_owner = true WHERE id = $1", [
      adminUser.id,
    ]),
    (error: any) => error?.code === "23505",
  );

  const me = await api(base, "/api/v1/auth/me", { token: adminToken });
  assert.equal(me.json.data.is_owner, false);
});

test("8. Sessões e autenticação continuam funcionando", async () => {
  const ownerMe = await api(base, "/api/v1/auth/me", { token: ownerToken });
  const adminMe = await api(base, "/api/v1/auth/me", { token: adminToken });
  const users = await api(base, "/api/v1/users", { token: ownerToken });
  assert.equal(ownerMe.status, 200);
  assert.equal(adminMe.status, 200);
  assert.equal(users.status, 200);
  assert.equal(ownerMe.json.data.is_owner, true);
  assert.equal(adminMe.json.data.is_owner, false);
});

test("9. Nenhum usuário existente perde permissões legítimas", async () => {
  const created = await api(base, "/api/v1/users", {
    method: "POST",
    token: adminToken,
    body: {
      name: "Criado pelo ADMIN",
      email: uniq("criado-admin@ceet.test"),
      role: "ESTOQUE",
      temporary_password: "Criado@123",
    },
  });
  assert.equal(created.status, 201);

  const inactive = await api(base, `/api/v1/users/${stockUser.id}/status`, {
    method: "PUT",
    token: adminToken,
    body: { status: "Inativo" },
  });
  assert.equal(inactive.status, 200);

  const active = await api(base, `/api/v1/users/${stockUser.id}/status`, {
    method: "PUT",
    token: adminToken,
    body: { status: "Ativo" },
  });
  assert.equal(active.status, 200);
});
