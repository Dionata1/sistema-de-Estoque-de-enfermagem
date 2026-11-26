import React, { useState, useEffect } from "react";
import { api } from "../services/api";
import type { User } from "../types";
import { exportToPrint, htmlTable, escapeHtml } from "../utils/exportUtils";
import {
  Field,
  Panel,
  Notice,
  DataTable,
  inputClass,
  buttonClass,
  secondaryClass,
} from "./ui/OperationalUI";
import { businessDay } from "../../shared/stockRules";
export const LoansView: React.FC<{ currentUser: User }> = ({ currentUser }) => {
  const [loans, setLoans] = useState<any[]>([]),
    [students, setStudents] = useState<any[]>([]),
    [users, setUsers] = useState<any[]>([]),
    [patrimonies, setPatrimonies] = useState<any[]>([]),
    [open, setOpen] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [search, setSearch] = useState("");
  const [form, setForm] = useState({
    recipient: "",
    deadline: "",
    observations: "",
    ids: [] as number[],
    name: "",
    accepted: false,
  });
  const [returning, setReturning] = useState<any>(null),
    [counts, setCounts] = useState<any[]>([]);
  const canWrite = ["ADMIN", "ESTOQUE"].includes(currentUser.role);
  const load = async () => {
    try {
      const [l, s, u, p] = await Promise.all([
        api.getLoans(),
        api.getStudents(),
        api.getUserOptions(),
        api.getPatrimonies(),
      ]);
      setLoans(l);
      setStudents(s);
      setUsers(u);
      setPatrimonies(p);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    load();
  }, []);
  const borrower = (l: any) =>
    l.student_id
      ? students.find((s) => s.id === l.student_id)?.name
      : users.find((u) => u.id === l.teacher_id)?.name;
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const [type, id] = form.recipient.split(":");
      await api.action("/loans", "POST", {
        student_id: type === "s" ? Number(id) : null,
        teacher_id: type === "u" ? Number(id) : null,
        expected_return_date: form.deadline,
        observations: form.observations,
        items: form.ids.map((patrimony_id) => ({
          patrimony_id,
          is_patrimony: true,
          quantity: 1,
        })),
        acknowledgement: { name: form.name, accepted: form.accepted },
      });
      setOpen(false);
      setForm({
        recipient: "",
        deadline: "",
        observations: "",
        ids: [],
        name: "",
        accepted: false,
      });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const startReturn = (loan: any) => {
    setReturning(loan);
    setCounts(
      loan.items
        .filter((i: any) => Number(i.returned_quantity) < Number(i.quantity))
        .map((i: any) => ({
          item_id: i.id,
          quantity: Number(i.quantity) - Number(i.returned_quantity),
          condition: "Bom",
          notes: "",
        })),
    );
  };
  const saveReturn = async () => {
    setError("");
    setBusy(true);
    try {
      await api.action("/loans/" + returning.id, "PUT", {
        returns: counts.filter((c) => c.quantity > 0),
      });
      setReturning(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const print = (loan: any) =>
    exportToPrint(
      "Termo de responsabilidade " + loan.loan_code,
      `<h3>Retirada e devolução de equipamentos</h3><p>Responsável: <strong>${escapeHtml(borrower(loan))}</strong><br>Retirada: ${escapeHtml(loan.loan_date)}<br>Prazo: ${escapeHtml(loan.expected_return_date)}<br>Finalidade: ${escapeHtml(loan.observations)}</p>` +
        htmlTable(
          loan.items.map((i: any) => ({
            Equipamento:
              patrimonies.find((p) => p.id === i.patrimony_id)?.name ||
              i.patrimony_id,
            Código:
              patrimonies.find((p) => p.id === i.patrimony_id)
                ?.patrimony_code || "",
            Quantidade: i.quantity,
            Devolvido: i.returned_quantity,
            "Conservação na retirada": i.condition_out || "",
            "Conservação na devolução": i.condition_in || "",
          })),
        ) +
        `<p>Compromisso: guardar os bens, utilizá-los para a finalidade informada, comunicar danos e devolvê-los no prazo combinado.</p><p>Confirmação de recebimento registrada: ${escapeHtml(loan.acknowledgement?.name || "Não registrada")} em ${escapeHtml(loan.acknowledgement?.accepted_at || "")}.</p><p>Responsável pela retirada: __________________________________________</p><p>Responsável pela devolução: _________________________________________</p>` +
        htmlTable(
          (loan.return_events || []).map((r: any) => ({
            Devolução: r.date,
            Registrado_por: r.user_name,
            Itens: r.items
              .map(
                (i: any) =>
                  "Item " +
                  i.item_id +
                  ": " +
                  i.quantity +
                  " (" +
                  i.condition +
                  ") " +
                  (i.notes || ""),
              )
              .join("; "),
          })),
        ),
    );
  const filtered = loans.filter((l) =>
    `${l.loan_code} ${borrower(l) || ""}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  return (
    <div className="space-y-5 text-slate-900 dark:text-white">
      <h2 className="text-2xl font-bold">Empréstimos e devoluções</h2>
      {error && <Notice error>{error}</Notice>}
      <div className="flex flex-wrap gap-3">
        <input
          aria-label="Pesquisar empréstimo"
          className={inputClass + " max-w-sm"}
          placeholder="Código ou responsável"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {canWrite && (
          <button className={buttonClass} onClick={() => setOpen(!open)}>
            Novo empréstimo
          </button>
        )}
        <button className={secondaryClass} onClick={load}>
          Atualizar
        </button>
      </div>
      {open && (
        <Panel title="Registrar retirada">
          <form onSubmit={create} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Aluno ou professor">
                <select
                  required
                  className={inputClass}
                  value={form.recipient}
                  onChange={(e) =>
                    setForm({ ...form, recipient: e.target.value })
                  }
                >
                  <option value="">Selecione</option>
                  <optgroup label="Alunos">
                    {students
                      .filter((s) => s.status === "Ativo")
                      .map((s) => (
                        <option key={s.id} value={"s:" + s.id}>
                          {s.registration_number} | {s.name}
                        </option>
                      ))}
                  </optgroup>
                  <optgroup label="Professores e servidores">
                    {users
                      .filter((u) => u.active !== false)
                      .map((u) => (
                        <option key={u.id} value={"u:" + u.id}>
                          {u.name}
                        </option>
                      ))}
                  </optgroup>
                </select>
              </Field>
              <Field label="Prazo para devolver">
                <input
                  required
                  min={businessDay()}
                  type="date"
                  className={inputClass}
                  value={form.deadline}
                  onChange={(e) =>
                    setForm({ ...form, deadline: e.target.value })
                  }
                />
              </Field>
            </div>
            <Field label="Finalidade">
              <textarea
                className={inputClass}
                value={form.observations}
                onChange={(e) =>
                  setForm({ ...form, observations: e.target.value })
                }
              />
            </Field>
            <fieldset className="space-y-2">
              <legend className="font-bold">Equipamentos disponíveis</legend>
              {patrimonies
                .filter((p) => ["Disponível", "Reservado"].includes(p.status))
                .map((p) => (
                  <label key={p.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={form.ids.includes(p.id)}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          ids: e.target.checked
                            ? [...form.ids, p.id]
                            : form.ids.filter((id) => id !== p.id),
                        })
                      }
                    />
                    {p.patrimony_code} | {p.name}
                  </label>
                ))}
            </fieldset>
            <Field label="Nome de quem confirma o recebimento">
              <input
                required
                className={inputClass}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <label className="flex gap-2 text-sm">
              <input
                required
                type="checkbox"
                checked={form.accepted}
                onChange={(e) =>
                  setForm({ ...form, accepted: e.target.checked })
                }
              />
              O responsável conferiu os itens e confirmou o recebimento.
            </label>
            <button disabled={busy || !form.ids.length} className={buttonClass}>
              Confirmar retirada
            </button>
          </form>
        </Panel>
      )}
      {returning && (
        <Panel title={"Conferir devolução | " + returning.loan_code}>
          <Notice>
            Deixe zero nos itens que continuam emprestados. Danos exigem
            descrição e geram uma ocorrência.
          </Notice>
          {counts.map((c, i) => (
            <div
              key={c.item_id}
              className="grid gap-3 rounded-xl border p-3 sm:grid-cols-4"
            >
              <p>
                {
                  patrimonies.find(
                    (p) =>
                      p.id ===
                      returning.items.find((x: any) => x.id === c.item_id)
                        ?.patrimony_id,
                  )?.name
                }
              </p>
              <Field label="Quantidade devolvida">
                <input
                  className={inputClass}
                  type="number"
                  min="0"
                  max="1"
                  value={c.quantity}
                  onChange={(e) =>
                    setCounts(
                      counts.map((x, j) =>
                        j === i
                          ? { ...x, quantity: Number(e.target.value) }
                          : x,
                      ),
                    )
                  }
                />
              </Field>
              <Field label="Conservação">
                <select
                  className={inputClass}
                  value={c.condition}
                  onChange={(e) =>
                    setCounts(
                      counts.map((x, j) =>
                        j === i ? { ...x, condition: e.target.value } : x,
                      ),
                    )
                  }
                >
                  {[
                    "Novo",
                    "Excelente",
                    "Bom",
                    "Regular",
                    "Danificado",
                    "Inservível",
                  ].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </Field>
              <Field label="Observações">
                <input
                  className={inputClass}
                  value={c.notes}
                  onChange={(e) =>
                    setCounts(
                      counts.map((x, j) =>
                        j === i ? { ...x, notes: e.target.value } : x,
                      ),
                    )
                  }
                />
              </Field>
            </div>
          ))}
          <div className="flex gap-3">
            <button
              disabled={busy || !counts.some((c) => c.quantity > 0)}
              className={buttonClass}
              onClick={saveReturn}
            >
              Registrar devolução
            </button>
            <button
              className={secondaryClass}
              onClick={() => setReturning(null)}
            >
              Cancelar
            </button>
          </div>
        </Panel>
      )}
      <DataTable
        rows={filtered}
        columns={[
          { key: "loan_code", label: "Código" },
          { key: "borrower", label: "Responsável", render: borrower },
          { key: "expected_return_date", label: "Prazo" },
          {
            key: "status",
            label: "Situação",
            render: (l) =>
              !["Devolvido", "Cancelado"].includes(l.status) &&
              l.expected_return_date.slice(0, 10) < businessDay()
                ? "Atrasado"
                : l.status,
          },
          {
            key: "items",
            label: "Devolução",
            render: (l) =>
              l.items.reduce(
                (n: number, i: any) => n + Number(i.returned_quantity || 0),
                0,
              ) +
              " / " +
              l.items.reduce((n: number, i: any) => n + Number(i.quantity), 0),
          },
          {
            key: "actions",
            label: "Ações",
            render: (l) => (
              <div className="flex flex-wrap gap-2">
                <button className={secondaryClass} onClick={() => print(l)}>
                  Termo / PDF
                </button>
                {canWrite && !["Devolvido", "Cancelado"].includes(l.status) && (
                  <button
                    className={buttonClass}
                    onClick={() => startReturn(l)}
                  >
                    Devolver itens
                  </button>
                )}
              </div>
            ),
          },
        ]}
      />
    </div>
  );
};
