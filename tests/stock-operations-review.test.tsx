import React from "react";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost",
  pretendToBeVisual: true,
});
const w = dom.window as any;
for (const [key, value] of Object.entries({
  window: w,
  document: w.document,
  navigator: w.navigator,
  location: w.location,
  localStorage: w.localStorage,
  sessionStorage: w.sessionStorage,
  HTMLElement: w.HTMLElement,
  HTMLInputElement: w.HTMLInputElement,
  HTMLButtonElement: w.HTMLButtonElement,
  HTMLSelectElement: w.HTMLSelectElement,
  Node: w.Node,
  Event: w.Event,
  CustomEvent: w.CustomEvent,
  getComputedStyle: w.getComputedStyle,
  requestAnimationFrame: (cb: any) => setTimeout(cb, 0),
  cancelAnimationFrame: (id: any) => clearTimeout(id),
  IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
w.scrollTo = () => {};
w.HTMLElement.prototype.scrollIntoView = () => {};

const { render, screen, waitFor, cleanup } = await import("@testing-library/react");
const userEvent = (await import("@testing-library/user-event")).default;
const { StockOperationsView } = await import("../src/components/StockOperationsView");

const currentUser = { id: 1, name: "Admin", role: "ADMIN", email: "a@a.com", active: true } as any;
const products = [
  { id: 1, code: "PROD-1", name: "Seringa", current_stock: 100, unit_abbreviation: "un", batches: [] },
  { id: 2, code: "PROD-2", name: "Luva", current_stock: 80, unit_abbreviation: "un", batches: [] },
];
const suppliers = [{ id: 1, trade_name: "Fornecedor A", cnpj: "00" }];
const locations = [{ id: 1, name: "Almoxarifado" }];

function json(data: any, ok = true, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(data), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

function mockApi(entries: any[], onPut?: (url: string, payload: any) => void) {
  globalThis.fetch = (async (input: any, init: any) => {
    const url = String(input);
    const path = url.split("?")[0];
    const method = (init?.method || "GET").toUpperCase();
    if (path.endsWith("/api/v1/products")) return json({ success: true, data: products });
    if (url.endsWith("/api/v1/suppliers")) return json({ success: true, data: suppliers });
    if (url.endsWith("/api/v1/locations")) return json({ success: true, data: locations });
    if (url.endsWith("/api/v1/settings")) return json({ success: true, data: { fifo_mode: false } });
    if (url.endsWith("/api/v1/stock/entries") && method === "GET") {
      return json({ success: true, data: entries });
    }
    const match = url.match(/\/api\/v1\/stock\/entries\/(\d+)$/);
    if (match && method === "PUT") {
      onPut?.(url, JSON.parse(init.body));
      return json({ success: true, data: { ...entries[0], ...JSON.parse(init.body) } });
    }
    return json({ success: false, message: `unhandled ${method} ${url}` }, false, 404);
  }) as any;
}

after(() => {
  cleanup();
  dom.window.close();
});

function oldEntry() {
  return [
    {
      id: 188,
      supplier_id: 1,
      supplier_name: "Fornecedor A",
      invoice_number: "NF-188",
      user_id: 1,
      received_at: "2026-11-19T01:00:00Z",
      observations: "Entrada anterior sem nomes no JSON",
      items: JSON.stringify([
        { productId: 1, qty: 5, batchNumber: "L-1", manufacturingDate: "2026-01-01T00:00:00Z", expirationDate: "2027-01-01", unitCost: 2 },
        { productId: 2, quantity: 3, batch_number: "L-2", manufacturing_date: "2026-02-01", expiration_date: "2027-02-01", unit_price: 4, location_id: 1 },
      ]),
    },
  ];
}

function quantityInput() {
  return screen
    .getByText("Quantidade *")
    .parentElement?.querySelector("input") as HTMLInputElement;
}

function batchInput() {
  return screen
    .getByText("Nº do Lote (RN-015)")
    .parentElement?.querySelector("input") as HTMLInputElement;
}

test("contador e paginação usam a mesma coleção de entradas carregada da API", async () => {
  const entries = Array.from({ length: 198 }, (_, index) => ({
    id: index + 1,
    supplier_id: 1,
    invoice_number: `NF-${index + 1}`,
    user_id: 1,
    received_at: new Date(Date.UTC(2026, 0, 1, 12) + index * 3_600_000).toISOString(),
    observations: "",
    items: [],
  }));
  mockApi(entries);

  render(<StockOperationsView currentUser={currentUser} initialMode="entry" />);

  await screen.findByText("198 registro(s) no total");
  assert.ok(screen.getByText(/Mostrando 1-20 de 198 entrada\(s\)/));
  assert.equal(screen.getAllByRole("button", { name: "Editar Entrada" }).length, 20);
  const rows = screen.getAllByText(/NF NF-\d+ • Entrada #\d+/);
  assert.match(rows[0].textContent || "", /Entrada #198/);
  assert.match(rows[rows.length - 1].textContent || "", /Entrada #179/);

  cleanup();
});

test("entrada antiga carrega materiais normalizados, edita sem duplicar e salva na entrada original", async () => {
  const entries = oldEntry();
  let putUrl = "";
  let putPayload: any = null;
  mockApi(entries, (url, payload) => {
    putUrl = url;
    putPayload = payload;
  });

  const user = userEvent.setup({ document: w.document });
  render(<StockOperationsView currentUser={currentUser} initialMode="entry" />);

  await screen.findByText(/NF NF-188 • Entrada #188/);
  assert.ok(screen.getByText(/18\/11\/2026/));
  await user.click(screen.getByRole("button", { name: "Editar Entrada" }));

  await screen.findByText("Itens na Fatura (2)");
  assert.ok(screen.getAllByText(/\[PROD-1\] Seringa/).length >= 1);
  assert.ok(screen.getAllByText(/\[PROD-2\] Luva/).length >= 1);
  assert.equal(screen.queryByText(/Editando material #1 da fatura/), null);

  await user.click(screen.getByRole("button", { name: "Editar material Seringa" }));
  await screen.findByText("Editando material #1 da fatura");

  const qty = quantityInput();
  await user.clear(qty);
  await user.type(qty, "20");
  const batch = batchInput();
  await user.clear(batch);
  await user.type(batch, "L-1-EDIT");
  await user.click(screen.getByRole("button", { name: "Atualizar Material" }));

  assert.ok(screen.getAllByText(/\[PROD-1\] Seringa/).length >= 1);
  assert.ok(screen.getAllByText(/\[PROD-2\] Luva/).length >= 1);
  assert.ok(screen.getByText(/Lote: L-1-EDIT/));
  assert.ok(screen.getByText(/Lote: L-2/));

  await user.click(screen.getByRole("button", { name: "Salvar Correções da Entrada" }));
  await waitFor(() => assert.ok(putPayload));

  assert.ok(putUrl.endsWith("/api/v1/stock/entries/188"));
  assert.equal(putPayload.items.length, 2);
  assert.equal(putPayload.items[0].product_id, 1);
  assert.equal(putPayload.items[0].quantity, 20);
  assert.equal(putPayload.items[0].batch_number, "L-1-EDIT");
  assert.equal(putPayload.items[1].product_id, 2);
  assert.equal(putPayload.items[1].quantity, 3);
  assert.equal(putPayload.items[1].batch_number, "L-2");

  cleanup();
});

test("cancelar edição de material preserva os itens e permite salvar a entrada antiga", async () => {
  const entries = oldEntry();
  let putCalls = 0;
  let putPayload: any = null;
  mockApi(entries, (_url, payload) => {
    putCalls += 1;
    putPayload = payload;
  });

  const user = userEvent.setup({ document: w.document });
  render(<StockOperationsView currentUser={currentUser} initialMode="entry" />);

  await screen.findByText(/NF NF-188 • Entrada #188/);
  await user.click(screen.getByRole("button", { name: "Editar Entrada" }));
  await screen.findByText("Itens na Fatura (2)");
  await user.click(screen.getByRole("button", { name: "Editar material Seringa" }));

  const qty = quantityInput();
  await user.clear(qty);
  await user.type(qty, "99");
  const batch = batchInput();
  await user.clear(batch);
  await user.type(batch, "L-CANCELADO");

  await user.click(screen.getByRole("button", { name: "Cancelar edição" }));

  assert.equal(screen.queryByText(/Editando material #1 da fatura/), null);
  assert.ok(screen.getByText("Itens na Fatura (2)"));
  assert.ok(screen.getByText("+5 un"));
  assert.ok(screen.getByText("+3 un"));
  assert.ok(screen.getByText(/Lote: L-1/));
  assert.ok(screen.getByText(/Lote: L-2/));

  await user.click(screen.getByRole("button", { name: "Salvar Correções da Entrada" }));
  await waitFor(() => assert.equal(putCalls, 1));

  assert.equal(putPayload.items.length, 2);
  assert.equal(putPayload.items[0].product_id, 1);
  assert.equal(putPayload.items[0].quantity, 5);
  assert.equal(putPayload.items[0].batch_number, "L-1");
  assert.equal(putPayload.items[1].product_id, 2);
  assert.equal(putPayload.items[1].quantity, 3);
  assert.equal(putPayload.items[1].batch_number, "L-2");

  cleanup();
});

test("bloqueia salvamento apenas enquanto a edição do material estiver pendente", async () => {
  const entries = oldEntry();
  let putCalls = 0;
  let putPayload: any = null;
  mockApi(entries, (_url, payload) => {
    putCalls += 1;
    putPayload = payload;
  });

  const user = userEvent.setup({ document: w.document });
  render(<StockOperationsView currentUser={currentUser} initialMode="entry" />);
  const message = "Conclua ou cancele a edição do material antes de salvar a entrada.";

  await screen.findByText(/NF NF-188 • Entrada #188/);
  await user.click(screen.getByRole("button", { name: "Editar Entrada" }));
  await user.click(screen.getByRole("button", { name: "Editar material Seringa" }));

  const qty = quantityInput();
  await user.clear(qty);
  await user.type(qty, "20");

  await user.click(screen.getByRole("button", { name: "Salvar Correções da Entrada" }));
  await screen.findByText(message);
  assert.equal(putCalls, 0);

  await user.click(screen.getByRole("button", { name: "Atualizar Material" }));
  assert.equal(screen.queryByText(message), null);

  await user.click(screen.getByRole("button", { name: "Salvar Correções da Entrada" }));
  await waitFor(() => assert.equal(putCalls, 1));

  assert.equal(putPayload.items.length, 2);
  assert.equal(putPayload.items[0].quantity, 20);
  assert.equal(putPayload.items[1].quantity, 3);

  cleanup();
});
