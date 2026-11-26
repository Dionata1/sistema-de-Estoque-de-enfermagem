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

test("filtro de período respeita o dia brasileiro em horários próximos da meia-noite", () =>
  assert.equal(
    withinPeriod("2026-11-19T01:00:00Z", "2026-11-18", "2026-11-18"),
    true,
  ));
