import React, { useState } from "react";
import { api } from "../services/api";
import { exportToExcel, exportToPrint, htmlTable } from "../utils/exportUtils";
import { withinPeriod } from "../../shared/stockRules";
import {
  Field,
  Panel,
  Notice,
  inputClass,
  buttonClass,
  secondaryClass,
} from "./ui/OperationalUI";
export const ReportsView: React.FC<{
  onNavigateTab?: (tab: string) => void;
}> = ({ onNavigateTab }) => {
  const [range, setRange] = useState({ start: "", end: "" }),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const report = async (kind: string, print = false) => {
    setError("");
    setBusy(true);
    try {
      if (range.start && range.end && range.start > range.end)
        throw new Error("O início deve ser anterior ao fim.");
      const products = await api.getProducts();
      let rows: any[] = [],
        title = "";
      if (kind === "inventory") {
        title = "Estoque completo";
        rows = products.map((p) => ({
          Código: p.code,
          Material: p.name,
          Saldo: p.current_stock,
          Unidade: p.unit_abbreviation,
          Categoria: p.category_name,
          Local: p.location,
        }));
      }
      if (kind === "critical") {
        title = "Reposição de materiais";
        rows = (await api.action("/purchases/suggestions")).map((p: any) => ({
          Código: p.code,
          Material: p.name,
          Saldo: p.current_stock,
          Mínimo: p.minimum_stock,
          "Quantidade sugerida": p.suggested_purchase_qty,
          Prioridade: p.priority,
        }));
      }
      if (kind === "movements") {
        title = "Histórico de movimentações";
        rows = (await api.getStockMovements())
          .filter((m) => withinPeriod(m.created_at, range.start, range.end))
          .map((m) => ({
            Data: m.created_at,
            Tipo: m.movement_type,
            Material: m.product_name,
            Lote: m.batch_number || "",
            Quantidade: m.quantity,
            "Saldo antes": m.balance_before,
            "Saldo depois": m.balance_after,
            Usuário: m.user_name,
            Motivo: m.reason,
          }));
      }
      if (kind === "expiry") {
        title = "Lotes e validades";
        rows = products.flatMap((p) =>
          (p.batches || [])
            .filter(
              (b) =>
                b.quantity > 0 &&
                ((!range.start && !range.end) ||
                  withinPeriod(b.expiration_date, range.start, range.end)),
            )
            .map((b) => ({
              Material: p.name,
              Lote: b.batch_number,
              Validade: b.expiration_date || "Sem validade",
              Saldo: b.quantity,
              Local: b.location_id || "",
            })),
        );
      }
      if (kind === "count") {
        title = "Folha de conferência física";
        rows = products.flatMap((p) =>
          (p.batches?.length ? p.batches : [null]).map((b) => ({
            Código: p.code,
            Material: p.name,
            Lote: b?.batch_number || "Cadastrar lote",
            Validade: b?.expiration_date || "",
            Local: b?.location_id || p.location || "",
            "Saldo registrado": b?.quantity || 0,
            "Contagem física": "",
            Observações: "",
          })),
        );
      }
      if (kind === "consumption") {
        title = "Consumo e custos por aula";
        rows = await api.action(
          `/analytics/consumption?start=${range.start}&end=${range.end}`,
        );
        rows = rows.map((r) => ({
          Data: r.date,
          Turma: r.class_name,
          Disciplina: r.subject,
          Material:
            products.find((p) => p.id === r.product_id)?.name || r.product_id,
          Quantidade: r.quantity,
          "Custo registrado (R$)": Number(r.cost).toFixed(2),
        }));
      }
      const period = `Período: ${range.start || "início"} a ${range.end || "hoje"}`;
      if (print) exportToPrint(title, `<p>${period}</p>` + htmlTable(rows));
      else
        exportToExcel(rows, title.replaceAll(" ", "_"), "Relatório", {
          period,
        });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-5 text-slate-900 dark:text-white">
      <h2 className="text-2xl font-bold">Relatórios e conferência</h2>
      {error && <Notice error>{error}</Notice>}
      <Panel title="Período">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="De">
            <input
              type="date"
              className={inputClass}
              value={range.start}
              onChange={(e) => setRange({ ...range, start: e.target.value })}
            />
          </Field>
          <Field label="Até">
            <input
              type="date"
              className={inputClass}
              value={range.end}
              onChange={(e) => setRange({ ...range, end: e.target.value })}
            />
          </Field>
        </div>
        <p className="text-sm text-slate-500">
          O período filtra movimentações, consumo e validades. O estoque e a
          conferência mostram a posição atual.
        </p>
      </Panel>
      <div className="grid gap-4 md:grid-cols-2">
        {[
          ["inventory", "Estoque completo"],
          ["movements", "Movimentações"],
          ["critical", "Reposição de materiais"],
          ["expiry", "Lotes e validades"],
          ["count", "Folha de conferência física"],
          ["consumption", "Consumo e custos por aula"],
        ].map(([kind, label]) => (
          <Panel key={kind} title={label}>
            <div className="flex gap-3">
              <button
                disabled={busy}
                className={buttonClass}
                onClick={() => report(kind)}
              >
                Excel
              </button>
              <button
                disabled={busy}
                className={secondaryClass}
                onClick={() => report(kind, true)}
              >
                Imprimir / PDF
              </button>
            </div>
          </Panel>
        ))}
      </div>
      <button
        className={secondaryClass}
        onClick={() => onNavigateTab?.("support")}
      >
        Solicitar outro relatório
      </button>
    </div>
  );
};
