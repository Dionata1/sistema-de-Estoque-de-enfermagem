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
export const LessonsView: React.FC<{ currentUser: User }> = ({
  currentUser,
}) => {
  const [lessons, setLessons] = useState<any[]>([]),
    [classes, setClasses] = useState<any[]>([]),
    [locations, setLocations] = useState<any[]>([]),
    [products, setProducts] = useState<any[]>([]),
    [pats, setPats] = useState<any[]>([]),
    [kits, setKits] = useState<any[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [open, setOpen] = useState(false),
    [finalizing, setFinalizing] = useState<any>(null);
  const [form, setForm] = useState<any>({
    title: "",
    subject: "",
    date: businessDay(),
    start_time: "19:00",
    end_time: "20:00",
    students_count: 20,
    class_id: "",
    location_id: "",
    items: [],
    status: "PLANEJADA",
    observations: "",
  });
  const load = async () => {
    try {
      const [l, c, loc, p, pat, k] = await Promise.all([
        api.getLessons(),
        api.getClassGroups(),
        api.getLocations(),
        api.getProducts(),
        api.getPatrimonies(),
        api.action("/workflows/kit"),
      ]);
      setLessons(l);
      setClasses(c);
      setLocations(loc);
      setProducts(p);
      setPats(pat);
      setKits(k.filter((x: any) => x.status === "Ativo"));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    load();
  }, []);
  const run = async (fn: () => Promise<any>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    await run(async () => {
      await api.action("/lessons", "POST", form);
      setOpen(false);
    });
  };
  const next: Record<string, string> = {
    PLANEJADA: "AGENDADA",
    AGENDADA: "MATERIAIS_SEPARADOS",
    MATERIAIS_SEPARADOS: "EM_ANDAMENTO",
  };
  const labels: Record<string, string> = {
    PLANEJADA: "Planejada",
    AGENDADA: "Agendada",
    MATERIAIS_SEPARADOS: "Materiais separados",
    EM_ANDAMENTO: "Em andamento",
    FINALIZADA: "Finalizada",
    CANCELADA: "Cancelada",
  };
  const name = (i: any) =>
    i.is_patrimony
      ? pats.find((p) => p.id === i.patrimony_id)?.name
      : products.find((p) => p.id === i.product_id)?.name;
  const addItem = (value: string) => {
    if (!value) return;
    const [type, id] = value.split(":");
    const isPat = type === "a";
    if (
      form.items.some(
        (i: any) =>
          i.is_patrimony === isPat &&
          Number(isPat ? i.patrimony_id : i.product_id) === Number(id),
      )
    )
      return;
    setForm({
      ...form,
      items: [
        ...form.items,
        {
          id: form.items.length + 1,
          is_patrimony: isPat,
          ...(isPat
            ? { patrimony_id: Number(id) }
            : { product_id: Number(id) }),
          planned_quantity: 1,
        },
      ],
    });
  };
  const applyKit = (id: string) => {
    const kit = kits.find((k) => String(k.id) === id);
    if (!kit) return;
    setForm({
      ...form,
      items: kit.data.items.map((i: any, index: number) => ({
        id: index + 1,
        is_patrimony: !!i.is_patrimony,
        product_id: i.product_id,
        patrimony_id: i.patrimony_id,
        planned_quantity: i.is_patrimony
          ? 1
          : Math.ceil(
              (i.quantity * Number(form.students_count || 1)) /
                kit.data.base_students,
            ),
      })),
    });
  };
  const print = (l: any) =>
    exportToPrint(
      "Materiais da aula: " + l.title,
      `<p>Disciplina: ${escapeHtml(l.subject)}<br>Data: ${escapeHtml(l.date)} | ${escapeHtml(l.start_time)} a ${escapeHtml(l.end_time)}<br>Turma: ${escapeHtml(classes.find((c) => c.id === l.class_id)?.name)}<br>Local: ${escapeHtml(locations.find((c) => c.id === l.location_id)?.name)}<br>Situação: ${escapeHtml(labels[l.status] || l.status)}</p>` +
        htmlTable(
          l.items.map((i: any) => ({
            Material: name(i),
            Planejado: i.planned_quantity,
            Consumido: i.consumed_quantity || 0,
            Devolvido: i.returned_quantity || 0,
            Lotes: (i.batch_allocations || [])
              .map((a: any) => a.batch_number + ": " + a.quantity)
              .join("; "),
          })),
        ),
    );
  return (
    <div className="space-y-5 text-slate-900 dark:text-white">
      <h2 className="text-2xl font-bold">Reserva de Laboratório</h2>
      {error && <Notice error>{error}</Notice>}
      <div className="flex gap-3">
        <button className={buttonClass} onClick={() => setOpen(!open)}>
          Agendar aula
        </button>
        <button className={secondaryClass} onClick={load}>
          Atualizar
        </button>
      </div>
      {open && (
        <Panel title="Planejar aula">
          <form onSubmit={save} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              {[
                ["title", "Título"],
                ["subject", "Disciplina"],
                ["date", "Data"],
                ["start_time", "Início"],
                ["end_time", "Fim"],
                ["students_count", "Número de alunos"],
              ].map(([key, label]) => (
                <Field key={key} label={label}>
                  <input
                    required
                    className={inputClass}
                    type={
                      key === "date"
                        ? "date"
                        : key.includes("time")
                          ? "time"
                          : key === "students_count"
                            ? "number"
                            : "text"
                    }
                    min={key === "students_count" ? 1 : undefined}
                    value={form[key]}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        [key]:
                          key === "students_count"
                            ? Number(e.target.value)
                            : e.target.value,
                      })
                    }
                  />
                </Field>
              ))}
              <Field label="Turma">
                <select
                  required
                  className={inputClass}
                  value={form.class_id}
                  onChange={(e) =>
                    setForm({ ...form, class_id: Number(e.target.value) })
                  }
                >
                  <option value="">Selecione</option>
                  {classes
                    .filter((c) => c.status === "Ativo")
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </select>
              </Field>
              <Field label="Local">
                <select
                  required
                  className={inputClass}
                  value={form.location_id}
                  onChange={(e) =>
                    setForm({ ...form, location_id: Number(e.target.value) })
                  }
                >
                  <option value="">Selecione</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Field label="Usar kit de materiais">
              <select
                className={inputClass}
                defaultValue=""
                onChange={(e) => applyKit(e.target.value)}
              >
                <option value="">Escolha um modelo</option>
                {kits.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.title} | base: {k.data.base_students} alunos
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Adicionar material ou equipamento">
              <select
                className={inputClass}
                value=""
                onChange={(e) => addItem(e.target.value)}
              >
                <option value="">Selecione um item</option>
                <optgroup label="Materiais">
                  {products.map((p) => (
                    <option key={p.id} value={"p:" + p.id}>
                      {p.name} | saldo {p.current_stock}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Equipamentos">
                  {pats
                    .filter(
                      (p) =>
                        p.status === "Disponível" || p.status === "Reservado",
                    )
                    .map((p) => (
                      <option key={p.id} value={"a:" + p.id}>
                        {p.patrimony_code} | {p.name}
                      </option>
                    ))}
                </optgroup>
              </select>
            </Field>
            {form.items.map((i: any, index: number) => (
              <div key={index} className="flex items-center gap-3">
                <span className="flex-1">{name(i)}</span>
                <input
                  aria-label="Quantidade planejada"
                  className={inputClass + " max-w-24"}
                  type="number"
                  min="1"
                  max={i.is_patrimony ? 1 : undefined}
                  value={i.planned_quantity}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      items: form.items.map((x: any, j: number) =>
                        j === index
                          ? { ...x, planned_quantity: Number(e.target.value) }
                          : x,
                      ),
                    })
                  }
                />
                <button
                  type="button"
                  className={secondaryClass}
                  onClick={() =>
                    setForm({
                      ...form,
                      items: form.items.filter(
                        (_: any, j: number) => index !== j,
                      ),
                    })
                  }
                >
                  Remover
                </button>
              </div>
            ))}
            <Field label="Observações">
              <textarea
                className={inputClass}
                value={form.observations}
                onChange={(e) =>
                  setForm({ ...form, observations: e.target.value })
                }
              />
            </Field>
            <button disabled={busy} className={buttonClass}>
              Salvar planejamento
            </button>
          </form>
        </Panel>
      )}
      {finalizing && (
        <Panel title={"Conferir consumo | " + finalizing.title}>
          <Notice>
            Informe o que foi consumido e o que retornou. Apenas o consumo será
            baixado, com registro dos lotes utilizados.
          </Notice>
          {finalizing.items.map((item: any, i: number) => (
            <div
              key={i}
              className="grid gap-3 rounded-xl border p-3 sm:grid-cols-3"
            >
              <span>
                {name(item)} | planejado: {item.planned_quantity}
              </span>
              {!item.is_patrimony && (
                <Field label="Consumido">
                  <input
                    type="number"
                    className={inputClass}
                    min="0"
                    max={item.planned_quantity}
                    value={item.consumed_quantity}
                    onChange={(e) => {
                      const quantity = Number(e.target.value);
                      setFinalizing({
                        ...finalizing,
                        items: finalizing.items.map((x: any, j: number) =>
                          i === j
                            ? {
                                ...x,
                                consumed_quantity: quantity,
                                returned_quantity: Math.max(
                                  0,
                                  x.planned_quantity - quantity,
                                ),
                              }
                            : x,
                        ),
                      });
                    }}
                  />
                </Field>
              )}
              <Field label="Devolvido / não utilizado">
                <input
                  type="number"
                  className={inputClass}
                  min="0"
                  max={item.planned_quantity}
                  value={item.returned_quantity}
                  onChange={(e) =>
                    setFinalizing({
                      ...finalizing,
                      items: finalizing.items.map((x: any, j: number) =>
                        i === j
                          ? { ...x, returned_quantity: Number(e.target.value) }
                          : x,
                      ),
                    })
                  }
                />
              </Field>
            </div>
          ))}
          <div className="flex gap-3">
            <button
              disabled={busy}
              className={buttonClass}
              onClick={() =>
                run(async () => {
                  await api.action("/lessons/" + finalizing.id, "PUT", {
                    status: "FINALIZADA",
                    items: finalizing.items,
                  });
                  setFinalizing(null);
                })
              }
            >
              Confirmar consumo e finalizar
            </button>
            <button
              className={secondaryClass}
              onClick={() => setFinalizing(null)}
            >
              Cancelar
            </button>
          </div>
        </Panel>
      )}
      <DataTable
        rows={lessons}
        columns={[
          { key: "date", label: "Data" },
          { key: "title", label: "Aula" },
          { key: "subject", label: "Disciplina" },
          {
            key: "class_id",
            label: "Turma",
            render: (l) => classes.find((c) => c.id === l.class_id)?.name,
          },
          {
            key: "start_time",
            label: "Horário",
            render: (l) => l.start_time + " a " + l.end_time,
          },
          {
            key: "status",
            label: "Situação",
            render: (l) => labels[l.status] || l.status,
          },
          {
            key: "actions",
            label: "Ações",
            render: (l) => (
              <div className="flex flex-wrap gap-2">
                {(currentUser.role !== "PROFESSOR" ||
                  l.teacher_id === currentUser.id) && (
                  <>
                    {next[l.status] && (
                      <button
                        disabled={busy}
                        className={buttonClass}
                        onClick={() =>
                          run(() =>
                            api.action("/lessons/" + l.id, "PUT", {
                              status: next[l.status],
                            }),
                          )
                        }
                      >
                        {labels[next[l.status]]}
                      </button>
                    )}
                    {["EM_ANDAMENTO", "REALIZADA"].includes(l.status) && (
                      <button
                        className={buttonClass}
                        onClick={() =>
                          setFinalizing({
                            ...l,
                            items: l.items.map((i: any) => ({
                              ...i,
                              consumed_quantity: i.is_patrimony
                                ? 0
                                : i.planned_quantity,
                              returned_quantity: i.is_patrimony
                                ? i.planned_quantity
                                : 0,
                            })),
                          })
                        }
                      >
                        Conferir e finalizar
                      </button>
                    )}
                    {!["FINALIZADA", "CANCELADA"].includes(l.status) && (
                      <button
                        disabled={busy}
                        className={secondaryClass}
                        onClick={() =>
                          window.confirm(
                            "Cancelar esta aula e liberar a reserva?",
                          ) &&
                          run(() =>
                            api.action("/lessons/" + l.id, "PUT", {
                              status: "CANCELADA",
                            }),
                          )
                        }
                      >
                        Cancelar
                      </button>
                    )}
                  </>
                )}
                <button className={secondaryClass} onClick={() => print(l)}>
                  Materiais / PDF
                </button>
              </div>
            ),
          },
        ]}
      />
    </div>
  );
};
