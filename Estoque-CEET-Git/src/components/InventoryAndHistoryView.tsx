import React, { useState, useEffect } from "react";
import { api } from "../services/api";
import { User, Product } from "../types";
import { exportToExcel, exportToPrint, htmlTable } from "../utils/exportUtils";
import {
  Panel,
  Notice,
  DataTable,
  inputClass,
  buttonClass,
  secondaryClass,
} from "./ui/OperationalUI";
export const InventoryAndHistoryView: React.FC<{
  currentUser: User;
  initialMode?: "history" | "inventory";
}> = ({ currentUser, initialMode = "history" }) => {
  const [mode, setMode] = useState(initialMode),
    [products, setProducts] = useState<Product[]>([]),
    [rows, setRows] = useState<any[]>([]),
    [movements, setMovements] = useState<any[]>([]),
    [search, setSearch] = useState(""),
    [type, setType] = useState("ALL"),
    [obs, setObs] = useState(""),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const load = async () => {
    try {
      const [p, m] = await Promise.all([
        api.getProducts(),
        api.getStockMovements(),
      ]);
      setProducts(p);
      setMovements(m);
      setRows(
        p.map((p) => ({
          product_id: p.id,
          product_name: p.name,
          product_code: p.code,
          expected_quantity: p.current_stock,
          batch_counts: (p.batches || []).map((b) => ({
            batch_id: b.id,
            batch_number: b.batch_number,
            expiration_date: b.expiration_date,
            location_id: b.location_id,
            counted_quantity: b.quantity,
          })),
        })),
      );
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    load();
  }, []);
  useEffect(() => setMode(initialMode), [initialMode]);
  const change = (pid: number, index: number, key: string, value: any) =>
    setRows((prev) =>
      prev.map((p) =>
        p.product_id === pid
          ? {
              ...p,
              batch_counts: p.batch_counts.map((b: any, i: number) =>
                i === index ? { ...b, [key]: value } : b,
              ),
            }
          : p,
      ),
    );
  const addBatch = (pid: number) =>
    setRows((prev) =>
      prev.map((p) =>
        p.product_id === pid
          ? {
              ...p,
              batch_counts: [
                ...p.batch_counts,
                { batch_number: "", expiration_date: "", counted_quantity: 0 },
              ],
            }
          : p,
      ),
    );
  const save = async () => {
    if (
      !window.confirm(
        "Confirmar a contagem de todos os lotes e ajustar o estoque?",
      )
    )
      return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api.action("/inventories", "POST", {
        observations: obs,
        items: rows.map((r) => ({
          ...r,
          counted_quantity: r.batch_counts.reduce(
            (n: number, b: any) => n + Number(b.counted_quantity),
            0,
          ),
        })),
      });
      setMessage("Inventário salvo. Saldos e lotes foram atualizados juntos.");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const filtered = movements.filter(
    (m) =>
      (type === "ALL" || m.movement_type === type) &&
      `${m.product_code} ${m.product_name} ${m.reason || ""} ${m.batch_number || ""}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const output = filtered.map((m) => ({
    Data: m.created_at,
    Tipo: m.movement_type,
    Material: m.product_name,
    Lote: m.batch_number || "",
    Quantidade: m.quantity,
    "Saldo antes": m.balance_before,
    "Saldo depois": m.balance_after,
    Responsável: m.user_name,
    Motivo: m.reason || "",
  }));
  return (
    <div className="space-y-5 text-slate-900 dark:text-white">
      <h2 className="text-2xl font-bold">
        {mode === "history"
          ? "Histórico e rastreabilidade"
          : "Inventário por lote"}
      </h2>
      <div className="flex gap-3">
        <button className={secondaryClass} onClick={() => setMode("history")}>
          Histórico
        </button>
        {["ADMIN", "ESTOQUE"].includes(currentUser.role) && (
          <button
            className={secondaryClass}
            onClick={() => setMode("inventory")}
          >
            Contagem física
          </button>
        )}
        <button className={secondaryClass} onClick={load}>
          Atualizar
        </button>
      </div>
      {error && <Notice error>{error}</Notice>}
      {message && <Notice>{message}</Notice>}
      {mode === "history" ? (
        <>
          <div className="flex flex-wrap gap-3">
            <input
              aria-label="Pesquisar histórico"
              placeholder="Material, lote ou motivo"
              className={inputClass + " max-w-sm"}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              aria-label="Tipo"
              className={inputClass + " max-w-xs"}
              value={type}
              onChange={(e) => setType(e.target.value)}
            >
              <option value="ALL">Todos os tipos</option>
              {["ENTRADA", "SAIDA", "AJUSTE"].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
            <button
              className={buttonClass}
              onClick={() => exportToExcel(output, "Historico_CEET")}
            >
              Excel
            </button>
            <button
              className={secondaryClass}
              onClick={() => exportToPrint("Histórico CEET", htmlTable(output))}
            >
              Imprimir / PDF
            </button>
          </div>
          <DataTable
            columns={[
              { key: "created_at", label: "Data" },
              { key: "movement_type", label: "Tipo" },
              { key: "product_name", label: "Material" },
              { key: "batch_number", label: "Lote" },
              { key: "quantity", label: "Quantidade" },
              { key: "balance_after", label: "Saldo" },
              { key: "user_name", label: "Responsável" },
              { key: "reason", label: "Motivo" },
            ]}
            rows={filtered}
          />
        </>
      ) : (
        <>
          <Notice>
            Confira cada lote, incluindo os vencidos. Para material sem lote
            cadastrado, use “Adicionar lote” e informe sua identificação. Se
            alguém movimentar o estoque durante a contagem, será necessário
            atualizar a conferência.
          </Notice>
          {rows.map((r) => (
            <Panel
              key={r.product_id}
              title={`${r.product_code} | ${r.product_name}`}
            >
              <p className="text-sm">
                Saldo total registrado: <b>{r.expected_quantity}</b> | Total
                contado:{" "}
                <b>
                  {r.batch_counts.reduce(
                    (n: number, b: any) => n + Number(b.counted_quantity),
                    0,
                  )}
                </b>
              </p>
              {r.batch_counts.map((b: any, i: number) => (
                <div
                  key={b.batch_id ?? i}
                  className="grid gap-3 sm:grid-cols-3"
                >
                  <input
                    aria-label="Número do lote"
                    placeholder="Número do lote"
                    disabled={!!b.batch_id}
                    className={inputClass}
                    value={b.batch_number}
                    onChange={(e) =>
                      change(r.product_id, i, "batch_number", e.target.value)
                    }
                  />
                  <input
                    aria-label="Validade"
                    type="date"
                    disabled={!!b.batch_id}
                    className={inputClass}
                    value={b.expiration_date || ""}
                    onChange={(e) =>
                      change(r.product_id, i, "expiration_date", e.target.value)
                    }
                  />
                  <input
                    aria-label="Quantidade contada"
                    type="number"
                    min="0"
                    step="1"
                    className={inputClass}
                    value={b.counted_quantity}
                    onChange={(e) =>
                      change(
                        r.product_id,
                        i,
                        "counted_quantity",
                        Number(e.target.value),
                      )
                    }
                  />
                </div>
              ))}
              <button
                className={secondaryClass}
                onClick={() => addBatch(r.product_id)}
              >
                Adicionar lote
              </button>
            </Panel>
          ))}
          <textarea
            aria-label="Observações do inventário"
            placeholder="Motivo e observações da conferência"
            className={inputClass}
            value={obs}
            onChange={(e) => setObs(e.target.value)}
          />
          <button
            disabled={busy || !rows.length}
            className={buttonClass}
            onClick={save}
          >
            {busy ? "Salvando..." : "Confirmar contagem e ajustar"}
          </button>
        </>
      )}
    </div>
  );
};
