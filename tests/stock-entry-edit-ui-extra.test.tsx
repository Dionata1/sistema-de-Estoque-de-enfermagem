import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const base = process.env.CEET_UI_BASE_URL;
if (!base || !["localhost", "127.0.0.1"].includes(new URL(base).hostname))
  throw new Error("Defina CEET_UI_BASE_URL em localhost para rodar este teste de UI.");

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: base, pretendToBeVisual: true });
const w = dom.window as any;
for (const [key, value] of Object.entries({
  window: w, document: w.document, navigator: w.navigator, location: w.location,
  localStorage: w.localStorage, sessionStorage: w.sessionStorage,
  HTMLElement: w.HTMLElement, HTMLInputElement: w.HTMLInputElement, HTMLButtonElement: w.HTMLButtonElement,
  HTMLSelectElement: w.HTMLSelectElement, Node: w.Node, Event: w.Event, CustomEvent: w.CustomEvent,
  getComputedStyle: w.getComputedStyle, requestAnimationFrame: (cb: any) => setTimeout(cb, 0),
  cancelAnimationFrame: (id: any) => clearTimeout(id), IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
w.scrollTo = () => {};
w.HTMLElement.prototype.scrollIntoView = () => {};
const actualFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = ((input: any, init: any) => actualFetch(typeof input === "string" && input.startsWith("/") ? base + input : input, init)) as any;

const { render, screen, waitFor, cleanup } = await import("@testing-library/react");
const userEvent = (await import("@testing-library/user-event")).default;
const { StockOperationsView } = await import("../src/components/StockOperationsView");

const currentUser = { id: 1, name: "Admin", role: "ADMIN", email: "a@a.com", active: true } as any;
function json(data: any, status = 200) { return Promise.resolve(new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } })); }

test("exclusão individual e cancelamento de edição de material", async () => {
  const products = [
    { id: 1, code: "P001", name: "Luva", current_stock: 10, unit_abbreviation: "un", batches: [] },
    { id: 2, code: "P002", name: "Seringa", current_stock: 5, unit_abbreviation: "un", batches: [] },
  ];
  const entries = [{ id: 99, supplier_id: 1, supplier_name: "Fornecedor A", invoice_number: "NF-1", user_id: 1, received_at: "2026-01-01T00:00:00Z", observations: "", items: [
    { product_id: 1, product_name: "Luva", product_code: "P001", quantity: 10, batch_number: "L1", manufacturing_date: "2026-01-01", expiration_date: "2027-01-01", unit_price: 2, location_id: 1 },
    { product_id: 2, product_name: "Seringa", product_code: "P002", quantity: 5, batch_number: "L2", manufacturing_date: "2026-01-01", expiration_date: "2027-02-01", unit_price: 3, location_id: 1 },
  ] }];
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.endsWith("/api/v1/products")) return json({ success: true, data: products });
    if (url.endsWith("/api/v1/suppliers")) return json({ success: true, data: [{ id: 1, trade_name: "Fornecedor A" }] });
    if (url.endsWith("/api/v1/locations")) return json({ success: true, data: [{ id: 1, name: "Almox" }] });
    if (url.endsWith("/api/v1/settings")) return json({ success: true, data: { fifo_mode: false } });
    if (url.endsWith("/api/v1/stock/entries")) return json({ success: true, data: entries });
    return json({ success: false }, 404);
  }) as any;

  const user = userEvent.setup({ document: w.document });
  render(<StockOperationsView currentUser={currentUser} initialMode="entry" />);
  await screen.findByText("NF NF-1 • Entrada #99");
  await user.click(screen.getByRole("button", { name: "Editar Entrada" }));
  await screen.findByText("[P001] Luva");

  // cancelar edição individual
  await user.click(screen.getByRole("button", { name: "Editar material Luva" }));
  await screen.findByRole("button", { name: "Atualizar Material" });
  await user.click(screen.getByRole("button", { name: "Cancelar edição" }));
  assert.ok(screen.getByRole("button", { name: "Adicionar à Lista de Entrada" }));
  // item original preservado
  assert.equal(screen.getAllByText("[P001] Luva").length, 1);

  // excluir individual
  await user.click(screen.getByRole("button", { name: "Excluir material Seringa" }));
  await waitFor(() => assert.equal(screen.queryByText("[P002] Seringa"), null));
  assert.ok(screen.getByText("[P001] Luva"));

  cleanup();
  dom.window.close();
});

test("cancelar edição completa limpa estado", async () => {
  const products = [{ id: 1, code: "P001", name: "Luva", current_stock: 10, unit_abbreviation: "un", batches: [] }];
  const entries = [{ id: 99, supplier_id: 1, supplier_name: "Fornecedor A", invoice_number: "NF-1", user_id: 1, received_at: "2026-01-01T00:00:00Z", observations: "", items: [
    { product_id: 1, product_name: "Luva", product_code: "P001", quantity: 10, batch_number: "L1", manufacturing_date: "2026-01-01", expiration_date: "2027-01-01", unit_price: 2, location_id: 1 },
  ] }];
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.endsWith("/api/v1/products")) return json({ success: true, data: products });
    if (url.endsWith("/api/v1/suppliers")) return json({ success: true, data: [{ id: 1, trade_name: "Fornecedor A" }] });
    if (url.endsWith("/api/v1/locations")) return json({ success: true, data: [{ id: 1, name: "Almox" }] });
    if (url.endsWith("/api/v1/settings")) return json({ success: true, data: { fifo_mode: false } });
    if (url.endsWith("/api/v1/stock/entries")) return json({ success: true, data: entries });
    return json({ success: false }, 404);
  }) as any;

  const user = userEvent.setup({ document: w.document });
  render(<StockOperationsView currentUser={currentUser} initialMode="entry" />);
  await screen.findByText("NF NF-1 • Entrada #99");
  await user.click(screen.getByRole("button", { name: "Editar Entrada" }));
  await screen.findByRole("button", { name: "Salvar Correções da Entrada" });
  await user.click(screen.getByRole("button", { name: "Cancelar Edição" }));

  await waitFor(() => assert.ok(screen.getByText("Edição cancelada. Nenhuma alteração foi aplicada.")));
  assert.ok(screen.getByRole("button", { name: "Confirmar Entrada de Estoque (RF-005)" }));
  // lista limpa
  assert.ok(screen.getByText("Nenhum material adicionado ainda."));

  cleanup();
  dom.window.close();
});


