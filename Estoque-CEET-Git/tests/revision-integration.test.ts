import { test, after } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { once } from "node:events";
const testUrl = process.env.CEET_TEST_DATABASE_URL;
if (!testUrl || process.env.CEET_ALLOW_DB_TESTS !== "1")
  throw new Error(
    "Defina CEET_TEST_DATABASE_URL de um banco descartável e CEET_ALLOW_DB_TESTS=1.",
  );
if (process.env.DATABASE_URL && process.env.DATABASE_URL === testUrl)
  throw new Error("Separe o banco de teste do banco de produção.");
process.env.DATABASE_URL = testUrl;
process.env.JWT_SECRET = "ceet-local-regression-secret-not-for-production";
process.env.VERCEL = "1";
process.env.NODE_ENV = "test";
const { getPool, closePool } = await import("../db/index");
const store = await import("../db/ceetStore");
const workflows = await import("../db/workflows");
const { backupSnapshot, restoreSnapshot } = await import("../db/backup");
const { previewImport, commitImport } = await import("../db/importer");
const pool = getPool();
let server: any;
after(async () => {
  if (server) await new Promise<void>((r) => server.close(() => r()));
  await closePool();
});

test("operações integradas em PostgreSQL descartável", async (t) => {
  const now = new Date().toISOString();
  const add = async (table: string, row: any) =>
    store.insertNewRow(table, row) as Promise<any>;
  const user = await add("users", {
    name: "Teste Revisão",
    email: "revision@example.invalid",
    password: bcrypt.hashSync("Test!123456", 10),
    role: "ADMIN",
    status: "Ativo",
    active: true,
    must_change_password: false,
    created_at: now,
  });
  const actor = { id: user.id, name: user.name, role: "ADMIN" } as any;
  const category = await add("categories", {
    name: "Revisão",
    description: "",
    color: "",
    icon: "",
    active: true,
    created_at: now,
  });
  const manufacturer = await add("manufacturers", {
    name: "Fabricante de teste",
    active: true,
  });
  const supplier = await add("suppliers", {
    corporate_name: "Fornecedor de teste",
    trade_name: "Fornecedor teste",
    cnpj: "11222333000181",
    active: true,
  });
  const unit = await add("units", {
    name: "Unidade teste",
    abbreviation: "UT",
  });
  const loc = await add("locations", {
    name: "Laboratório teste 1",
    active: true,
  });
  const loc2 = await add("locations", {
    name: "Laboratório teste 2",
    active: true,
  });
  const classGroup = await add("class_groups", {
    name: "Turma teste",
    course: "Enfermagem",
    year: 2026,
    shift: "Noturno",
    status: "Ativo",
    created_at: now,
  });
  const student = await add("students", {
    name: "Aluno teste",
    registration_number: "TEST-001",
    class_id: classGroup.id,
    course: "Enfermagem",
    status: "Ativo",
    created_at: now,
  });
  const product = await add("products", {
    code: "REV-001",
    name: "Material revisão",
    category_id: category.id,
    manufacturer_id: manufacturer.id,
    supplier_id: supplier.id,
    unit_id: unit.id,
    minimum_stock: 2,
    current_stock: 0,
    location_id: loc.id,
    active: true,
    created_at: now,
    updated_at: now,
  });
  const base = {
    supplier_id: supplier.id,
    invoice_number: "TESTE",
    user: actor,
  };
  let batchId: number;
  await t.test("entrada registra lote, preço e local", async () => {
    const r = await store.registerEntryTx({
      ...base,
      items: [
        {
          product_id: product.id,
          quantity: 10,
          batch_number: "FUTURO",
          expiration_date: "2099-01-01",
          location_id: loc.id,
          unit_price: 2,
        },
      ],
    });
    batchId = r.batches[0].id;
    assert.equal(r.products[0].current_stock, 10);
    assert.equal(r.batches[0].unit_cost, 2);
  });
  await t.test(
    "saída automática baixa exatamente os lotes utilizados",
    async () => {
      const r = await store.registerOutputTx({
        destination_sector: "Aula",
        reason: "Teste",
        user: actor,
        fifo_mode: false,
        items: [
          {
            product_id: product.id,
            quantity: 3,
            batch_number: "FEFO/FIFO Automático",
          },
        ],
      });
      assert.equal(r.products[0].current_stock, 7);
      assert.equal(r.batches[0].quantity, 7);
      assert.equal(r.movements[0].batch_number, "FUTURO");
    },
  );
  await t.test("lote inexistente não reduz o produto", async () => {
    await assert.rejects(() =>
      store.registerOutputTx({
        destination_sector: "Aula",
        reason: "Teste",
        user: actor,
        fifo_mode: false,
        items: [
          { product_id: product.id, quantity: 1, batch_number: "NÃO EXISTE" },
        ],
      }),
    );
    assert.equal(
      (
        await pool.query("SELECT current_stock FROM products WHERE id=$1", [
          product.id,
        ])
      ).rows[0].current_stock,
      7,
    );
  });
  await t.test(
    "duas retiradas concorrentes não vendem o mesmo saldo",
    async () => {
      const req = {
        destination_sector: "Aula",
        reason: "Concorrência",
        user: actor,
        fifo_mode: false,
        items: [{ product_id: product.id, quantity: 5 }],
      };
      const results = await Promise.allSettled([
        store.registerOutputTx(req),
        store.registerOutputTx(req),
      ]);
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(
        (
          await pool.query("SELECT current_stock FROM products WHERE id=$1", [
            product.id,
          ])
        ).rows[0].current_stock,
        2,
      );
    },
  );
  await t.test("inventário atualiza produto e lote juntos", async () => {
    const r = await store.registerInventoryTx({
      user: actor,
      observations: "Contagem teste",
      items: [
        {
          product_id: product.id,
          expected_quantity: 2,
          counted_quantity: 8,
          batch_counts: [{ batch_id: batchId, counted_quantity: 8 }],
        },
      ],
    });
    assert.equal(r.products[0].current_stock, 8);
    assert.equal(
      (await pool.query("SELECT quantity FROM batches WHERE id=$1", [batchId]))
        .rows[0].quantity,
      8,
    );
  });
  await t.test(
    "contagem negativa e contagem obsoleta são recusadas",
    async () => {
      await assert.rejects(() =>
        store.registerInventoryTx({
          user: actor,
          items: [{ product_id: product.id, counted_quantity: -1 }],
        }),
      );
      await assert.rejects(() =>
        store.registerInventoryTx({
          user: actor,
          items: [
            {
              product_id: product.id,
              expected_quantity: 1,
              counted_quantity: 1,
            },
          ],
        }),
      );
    },
  );
  await t.test("lote vencido é bloqueado no uso normal", async () => {
    await pool.query(
      "UPDATE batches SET expiration_date='2020-01-01' WHERE id=$1",
      [batchId],
    );
    await assert.rejects(() =>
      store.registerOutputTx({
        destination_sector: "Aula",
        reason: "Teste",
        user: actor,
        fifo_mode: false,
        items: [{ product_id: product.id, quantity: 1 }],
      }),
    );
    assert.equal(
      (
        await pool.query("SELECT current_stock FROM products WHERE id=$1", [
          product.id,
        ])
      ).rows[0].current_stock,
      8,
    );
    await pool.query(
      "UPDATE batches SET expiration_date='2099-01-01' WHERE id=$1",
      [batchId],
    );
  });
  let lesson: any;
  await t.test("aula consome lotes e finaliza na mesma transação", async () => {
    lesson = await workflows.saveLesson(actor, {
      title: "Aula teste",
      subject: "Procedimento",
      class_id: classGroup.id,
      location_id: loc.id,
      date: "2090-01-01",
      start_time: "19:00",
      end_time: "20:00",
      status: "PLANEJADA",
      items: [
        { product_id: product.id, is_patrimony: false, planned_quantity: 3 },
      ],
    });
    const r = await workflows.saveLesson(
      actor,
      {
        status: "FINALIZADA",
        items: [
          {
            product_id: product.id,
            is_patrimony: false,
            planned_quantity: 3,
            consumed_quantity: 2,
            returned_quantity: 1,
          },
        ],
      },
      lesson.id,
    );
    assert.equal(r.status, "FINALIZADA");
    assert.equal(r.items[0].batch_allocations[0].quantity, 2);
    assert.equal(
      (await pool.query("SELECT quantity FROM batches WHERE id=$1", [batchId]))
        .rows[0].quantity,
      6,
    );
    await assert.rejects(() =>
      workflows.saveLesson(
        actor,
        { status: "FINALIZADA", items: r.items },
        lesson.id,
      ),
    );
  });
  let pat1: any, pat2: any, loan: any;
  await t.test(
    "empréstimo identifica destinatário e impede duplicar equipamento",
    async () => {
      const row = {
        name: "Simulador",
        condition: "Bom",
        status: "Disponível",
        location_id: loc.id,
        responsible_id: actor.id,
        created_at: now,
        updated_at: now,
      };
      pat1 = await add("patrimonies", { ...row, patrimony_code: "TEST-PAT-1" });
      pat2 = await add("patrimonies", { ...row, patrimony_code: "TEST-PAT-2" });
      const body = {
        student_id: student.id,
        expected_return_date: "2090-01-01",
        items: [{ patrimony_id: pat1.id }, { patrimony_id: pat2.id }],
        acknowledgement: { accepted: true, name: student.name },
      };
      loan = await workflows.createLoan(actor, body);
      assert.equal(loan.items.length, 2);
      await assert.rejects(() => workflows.createLoan(actor, body));
    },
  );
  await t.test(
    "devolução parcial mantém o item pendente emprestado",
    async () => {
      const r = await workflows.returnLoan(actor, loan.id, {
        returns: [{ item_id: loan.items[0].id, quantity: 1, condition: "Bom" }],
      });
      assert.equal(r.status, "Devolução parcial");
      assert.equal(r.items[0].returned_quantity, 1);
      assert.equal(
        (
          await pool.query("SELECT status FROM patrimonies WHERE id=$1", [
            pat2.id,
          ])
        ).rows[0].status,
        "Emprestado",
      );
    },
  );
  await t.test(
    "dano na devolução gera ocorrência e bloqueia equipamento",
    async () => {
      const r = await workflows.returnLoan(actor, loan.id, {
        returns: [
          {
            item_id: loan.items[1].id,
            quantity: 1,
            condition: "Danificado",
            notes: "Dano no conector",
          },
        ],
      });
      assert.equal(r.status, "Devolvido");
      assert.equal(
        (
          await pool.query("SELECT status FROM patrimonies WHERE id=$1", [
            pat2.id,
          ])
        ).rows[0].status,
        "Indisponível",
      );
      assert.equal(
        (
          await pool.query(
            "SELECT COUNT(*)::int AS n FROM occurrences WHERE loan_id=$1",
            [loan.id],
          )
        ).rows[0].n,
        1,
      );
    },
  );
  await t.test(
    "reserva bloqueia conflitos de local e equipamento",
    async () => {
      const r = {
        title: "Reserva 1",
        data: {
          location_id: loc.id,
          patrimony_ids: [pat1.id],
          starts_at: "2090-02-01T22:00:00Z",
          ends_at: "2090-02-01T23:00:00Z",
        },
      };
      await workflows.saveRecord(actor, "reservation", r);
      await assert.rejects(() =>
        workflows.saveRecord(actor, "reservation", { ...r, title: "Conflito" }),
      );
      await workflows.saveRecord(actor, "reservation", {
        title: "Depois",
        data: {
          ...r.data,
          starts_at: "2090-02-01T23:00:00Z",
          ends_at: "2090-02-02T00:00:00Z",
        },
      });
    },
  );
  await t.test("transferência muda o local sem alterar o total", async () => {
    await workflows.transferBatch(actor, {
      batch_id: batchId,
      destination_location_id: loc2.id,
      quantity: 2,
      reason: "Teste",
    });
    const rows = (
      await pool.query("SELECT quantity FROM batches WHERE product_id=$1", [
        product.id,
      ])
    ).rows;
    assert.equal(
      rows.reduce((n, r) => n + r.quantity, 0),
      6,
    );
    assert.equal(rows.length, 2);
  });
  await t.test(
    "importação detecta duplicado e confirma novos cadastros",
    async () => {
      const preview = await previewImport(actor, {
        kind: "students",
        rows: [
          { name: "Aluno teste", registration_number: "TEST-001" },
          { name: "Aluno importado", registration_number: "TEST-002" },
        ],
        defaults: { class_id: classGroup.id },
      });
      assert.equal(preview.valid, 1);
      assert.equal(preview.rows[0].status, "Duplicado");
      assert.equal((await commitImport(actor, Number(preview.id))).imported, 1);
      await assert.rejects(() => commitImport(actor, Number(preview.id)));
    },
  );
  await t.test(
    "linha inválida impede gravar o restante da importação",
    async () => {
      const preview = await previewImport(actor, {
        kind: "students",
        rows: [
          { name: "Novo", registration_number: "TEST-003" },
          { name: "Sem matrícula" },
        ],
      });
      await assert.rejects(() => commitImport(actor, Number(preview.id)));
      assert.equal(
        (
          await pool.query(
            "SELECT COUNT(*)::int AS n FROM students WHERE registration_number='TEST-003'",
          )
        ).rows[0].n,
        0,
      );
    },
  );
  let order: any;
  await t.test(
    "compra exige aprovação e recebe parcialmente sem duplicar saldo",
    async () => {
      order = await workflows.saveRecord(actor, "purchase", {
        title: "Compra teste",
        data: {
          supplier_id: supplier.id,
          items: [{ product_id: product.id, quantity: 5, unit_price: 3 }],
          quotations: [
            {
              supplier: "Fornecedor teste",
              total: 15,
              reference: "Cotação teste",
            },
          ],
        },
      });
      order = await workflows.saveRecord(
        actor,
        "purchase",
        { ...order, status: "Em cotação" },
        order.id,
      );
      await assert.rejects(() =>
        workflows.saveRecord(
          { ...actor, role: "ESTOQUE" },
          "purchase",
          { ...order, status: "Aprovado" },
          order.id,
        ),
      );
      order = await workflows.saveRecord(
        actor,
        "purchase",
        { ...order, status: "Aprovado" },
        order.id,
      );
      order = await workflows.saveRecord(
        actor,
        "purchase",
        { ...order, status: "Pedido" },
        order.id,
      );
      order = await workflows.receivePurchase(actor, order.id, {
        invoice_number: "NF-TESTE",
        items: [
          {
            product_id: product.id,
            quantity: 2,
            batch_number: "COMPRA",
            expiration_date: "2099-01-01",
          },
        ],
      });
      assert.equal(order.status, "Recebido parcialmente");
      await assert.rejects(() =>
        workflows.receivePurchase(actor, order.id, {
          items: [{ product_id: product.id, quantity: 4 }],
        }),
      );
      assert.equal(
        (
          await pool.query("SELECT current_stock FROM products WHERE id=$1", [
            product.id,
          ])
        ).rows[0].current_stock,
        8,
      );
    },
  );
  await t.test("plano recorrente não duplica ordem aberta", async () => {
    await workflows.saveRecord(actor, "maintenance_plan", {
      title: "Inspeção teste",
      data: {
        patrimony_id: pat1.id,
        type: "Inspeção",
        interval_days: 30,
        next_date: "2020-01-01",
      },
    });
    assert.equal((await workflows.runMaintenancePlans(actor)).length, 1);
    assert.equal((await workflows.runMaintenancePlans(actor)).length, 0);
  });
  const { app, initializeServer } = await import("../server");
  await initializeServer();
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  const request = async (
    path: string,
    method = "GET",
    body?: any,
    token?: string,
  ) => {
    const r = await fetch(baseUrl + "/api/v1" + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, data: await r.json() };
  };
  let token: string;
  await t.test(
    "login, regras de compra e alertas passam pela API",
    async () => {
      const login = await request("/auth/login", "POST", {
        email: user.email,
        password: "Test!123456",
      });
      assert.equal(login.status, 200);
      token = login.data.data.accessToken;
      assert.ok(token);
      const suggestions = await request(
        "/purchases/suggestions",
        "GET",
        undefined,
        token,
      );
      assert.equal(suggestions.status, 200);
      const notices = await request("/notifications", "GET", undefined, token);
      assert.equal(notices.status, 200);
    },
  );
  await t.test(
    "inativação preserva lotes e histórico e permite reativação",
    async () => {
      const before = (
        await pool.query(
          "SELECT COUNT(*)::int AS n FROM movements WHERE product_id=$1",
          [product.id],
        )
      ).rows[0].n;
      assert.equal(
        (await request("/products/" + product.id, "DELETE", {}, token)).status,
        200,
      );
      assert.equal(
        (
          await pool.query(
            "SELECT COUNT(*)::int AS n FROM movements WHERE product_id=$1",
            [product.id],
          )
        ).rows[0].n,
        before,
      );
      const inactive = await request(
        "/products?include_inactive=true",
        "GET",
        undefined,
        token,
      );
      assert.ok(
        inactive.data.data.some((p: any) => p.id === product.id && !p.active),
      );
      const update = await request(
        "/products/" + product.id,
        "PUT",
        { active: true },
        token,
      );
      assert.equal(update.status, 200);
      assert.equal(
        (
          await pool.query("SELECT active FROM products WHERE id=$1", [
            product.id,
          ])
        ).rows[0].active,
        true,
      );
    },
  );
  await t.test(
    "backup recupera anexos e não altera dados ao receber arquivo corrompido",
    async () => {
      await store.ensureRevokedTokensTable();
      const bytes = Buffer.from("Documento de teste com acentuação: ação.");
      const file = await store.insertFileRow({
        name: "evidencia.txt",
        mime_type: "text/plain",
        size: bytes.length,
        content: bytes,
        user_id: actor.id,
      });
      const snap: any = await backupSnapshot();
      for (const f of snap.database.files)
        f.content_base64 = (await store.getFileContent(f.id))!.content.toString(
          "base64",
        );
      const corrupt = structuredClone(snap);
      corrupt.database.files[0].content_base64 =
        Buffer.from("inválido").toString("base64");
      await assert.rejects(() => restoreSnapshot(corrupt));
      await pool.query("DELETE FROM files WHERE id=$1", [file.id]);
      await restoreSnapshot(snap);
      assert.equal(
        (await store.getFileContent(file.id))?.content.toString(),
        bytes.toString(),
      );
      assert.equal(
        (await request("/auth/me", "GET", undefined, token)).status,
        401,
      );
      assert.equal(
        (await pool.query("SELECT COUNT(*)::int AS n FROM operation_records"))
          .rows[0].n,
        snap.database.operation_records.length,
      );
    },
  );
  await t.test(
    "transporte de backup em blocos recupera arquivos pela API",
    async () => {
      const login = await request("/auth/login", "POST", {
        email: user.email,
        password: "Test!123456",
      });
      const fresh = login.data.data.accessToken;
      const manifest = (
        await request("/backup/export", "GET", undefined, fresh)
      ).data.data;
      const session = (
        await request("/backup/restore-session", "POST", manifest, fresh)
      ).data.data;
      assert.ok(session?.id);
      for (const file of manifest.database.files)
        for (let offset = 0; offset < file.size; offset += 131072) {
          const part = (
            await request(
              `/backup/files/${file.id}?offset=${offset}`,
              "GET",
              undefined,
              fresh,
            )
          ).data.data;
          assert.equal(part.sha256, file.sha256);
          assert.equal(
            (
              await request(
                `/backup/restore-session/${session.id}/chunks`,
                "POST",
                {
                  file_id: file.id,
                  chunk_index: offset / 131072,
                  base64: part.base64,
                },
                fresh,
              )
            ).status,
            200,
          );
        }
      const result = await request(
        `/backup/restore-session/${session.id}/commit`,
        "POST",
        {},
        fresh,
      );
      assert.equal(result.status, 200);
      assert.equal(
        (await request("/auth/me", "GET", undefined, fresh)).status,
        401,
      );
    },
  );
  await t.test(
    "permissões de sinalização impedem compartilhar tela de outro usuário",
    async () => {
      const login = await request("/auth/login", "POST", {
        email: user.email,
        password: "Test!123456",
      });
      const fresh = login.data.data.accessToken;
      const ticket = await add("support_tickets", {
        ticket_number: "SUP-TEST-RTC",
        user_id: user.id,
        user_name: user.name,
        category: "Sistema",
        priority: "Baixa",
        title: "Suporte teste",
        description: "Teste de autorização",
        status: "Aberto",
        created_at: now,
        updated_at: now,
      });
      const offer = { type: "offer", sdp: "offer de teste" };
      const created = await request(
        "/support/" + ticket.id + "/screen",
        "POST",
        { offer },
        fresh,
      );
      assert.equal(created.status, 201);
      const open = await request(
        "/support/" + ticket.id + "/screen",
        "GET",
        undefined,
        fresh,
      );
      assert.equal(open.data.data.session.id, created.data.data.id);
      const invalid = await request(
        `/support/${ticket.id}/screen/${created.data.data.id}`,
        "PUT",
        { answer: { type: "answer", sdp: "teste" } },
        fresh,
      );
      assert.equal(invalid.status, 400);
      assert.equal(
        (
          await request(
            `/support/${ticket.id}/screen/${created.data.data.id}`,
            "PUT",
            { close: true },
            fresh,
          )
        ).status,
        200,
      );
    },
  );
});
