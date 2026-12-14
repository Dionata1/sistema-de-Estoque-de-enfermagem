import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allocateBatches,
  normalizeBatch,
  integerQuantity,
  purchaseSuggestion,
  withinPeriod,
  businessDay,
  assertDate,
  overlaps,
  formatEntryDate,
  normalizeStockEntryItems,
  sortStockEntriesByReceivedAt,
} from "../shared/stockRules";
const batches = [
  {
    id: 1,
    batch_number: "Antigo",
    quantity: 5,
    expiration_date: "2026-12-20",
    created_at: "2026-01-01",
  },
  {
    id: 2,
    batch_number: "Curto",
    quantity: 5,
    expiration_date: "2026-12-01",
    created_at: "2026-02-01",
  },
  {
    id: 3,
    batch_number: "Vencido",
    quantity: 20,
    expiration_date: "2026-10-01",
    created_at: "2025-01-01",
  },
];
test("FEFO usa o lote utilizável com vencimento mais próximo", () =>
  assert.deepEqual(
    allocateBatches(batches, 7, { today: "2026-11-18" }).map((p) => [
      p.batch.id,
      p.quantity,
    ]),
    [
      [2, 5],
      [1, 2],
    ],
  ));
test("FIFO respeita a ordem de recebimento e exclui vencidos", () =>
  assert.equal(
    allocateBatches(batches, 3, { today: "2026-11-18", fifo: true })[0].batch
      .id,
    1,
  ));
test("lote informado inexistente é recusado", () =>
  assert.throws(
    () => allocateBatches(batches, 1, { batchNumber: "inexistente" }),
    /não existe/,
  ));
test("somar estoque vencido não torna o saldo utilizável", () =>
  assert.throws(
    () => allocateBatches(batches, 11, { today: "2026-11-18" }),
    /insuficiente/,
  ));
test("lote vencido só entra na alocação com opção explícita de simulação", () =>
  assert.equal(
    allocateBatches(batches, 1, { today: "2026-11-18", allowExpired: true })[0]
      .batch.id,
    3,
  ));
test("opção automática não é um número de lote", () =>
  assert.equal(normalizeBatch("FEFO/FIFO Automático"), undefined));
test("quantidades fracionadas e negativas são recusadas", () => {
  for (const n of [-1, NaN, Infinity, 1.5])
    assert.throws(() => integerQuantity(n));
});
test("zero é permitido na contagem física", () =>
  assert.equal(integerQuantity(0, true), 0));
test("regra de compra é única e não sugere compra acima do mínimo", () => {
  assert.equal(purchaseSuggestion(4, 10), 26);
  assert.equal(purchaseSuggestion(11, 10), 0);
});
test("período inclui os limites", () => {
  assert.equal(
    withinPeriod("2026-11-18T22:00:00Z", "2026-11-18", "2026-11-18"),
    true,
  );
  assert.equal(withinPeriod("2026-10-01", "2026-11-01", ""), false);
});
test("dia operacional respeita São Paulo", () =>
  assert.equal(businessDay(new Date("2026-11-18T01:00:00Z")), "2026-11-17"));
test("data inexistente é recusada", () => {
  assert.throws(() => assertDate("2026-02-31"));
  assert.throws(() => assertDate("inválida"));
});
test("horários encostados não são conflitos", () => {
  assert.equal(overlaps("10:00", "11:00", "11:00", "12:00"), false);
  assert.equal(overlaps("10:00", "11:01", "11:00", "12:00"), true);
});

test("data de entrada é exibida no fuso de São Paulo", () => {
  assert.equal(formatEntryDate("2026-11-19T01:00:00Z"), "18/11/2026");
  assert.equal(formatEntryDate("2026-11-19"), "19/11/2026");
  assert.equal(formatEntryDate(""), "");
});

test("entradas são ordenadas da mais recente para a mais antiga", () => {
  const ordered = sortStockEntriesByReceivedAt([
    { id: 1, received_at: "2026-01-01T12:00:00Z" },
    { id: 2, received_at: "2026-03-01T12:00:00Z" },
    { id: 3, received_at: "2026-02-01" },
  ]);
  assert.deepEqual(
    ordered.map((entry) => entry.id),
    [2, 3, 1],
  );
});

test("itens antigos de entrada são normalizados com dados do catálogo", () => {
  const products = [{ id: 7, name: "Seringa", code: "SER-7" }];
  assert.deepEqual(
    normalizeStockEntryItems(
      JSON.stringify([
        {
          productId: 7,
          qty: "3",
          batchNumber: "L-7",
          manufacturingDate: "2026-01-01T00:00:00Z",
          expirationDate: "2027-01-01",
          unitCost: 2.5,
          locationId: 4,
        },
      ]),
      products,
    ),
    [
      {
        product_id: 7,
        product_name: "Seringa",
        product_code: "SER-7",
        batch_number: "L-7",
        manufacturing_date: "2026-01-01",
        expiration_date: "2027-01-01",
        quantity: 3,
        unit_price: 2.5,
        location_id: 4,
      },
    ],
  );
});


test("filtro de período respeita o dia brasileiro em horários próximos da meia-noite", () =>
  assert.equal(
    withinPeriod("2026-11-19T01:00:00Z", "2026-11-18", "2026-11-18"),
    true,
  ));
