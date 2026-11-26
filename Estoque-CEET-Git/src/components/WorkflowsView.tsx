import React, { useState, useEffect, useRef } from "react";
import * as XLSX from "xlsx";
import { api } from "../services/api";
import type { User } from "../types";
import { exportToExcel } from "../utils/exportUtils";
import { ScannerTools } from "./ScannerTools";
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
const tabs = [
  ["students", "Alunos"],
  ["imports", "Importar planilha"],
  ["kit", "Kits por aula"],
  ["reservation", "Reservas"],
  ["purchase", "Pedidos e cotações"],
  ["maintenance_plan", "Manutenção recorrente"],
  ["stockrooms", "Estoque por local"],
  ["analytics", "Consumo e custos"],
  ["notifications", "Avisos"],
  ["scanner", "Leitor e etiquetas"],
  ["inactive", "Materiais inativos"],
];
export const WorkflowsView: React.FC<{
  currentUser: User;
  onNavigateTab: (tab: string) => void;
}> = ({ currentUser, onNavigateTab }) => {
  const [tab, setTab] = useState(
      !["ADMIN", "ESTOQUE", "PROFESSOR", "COORDENACAO", "TECNICO"].includes(
        currentUser.role,
      ) || location.hash.startsWith("#ceet=")
        ? "scanner"
        : currentUser.role === "TECNICO"
          ? "maintenance_plan"
          : "students",
    ),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [records, setRecords] = useState<any[]>([]),
    [lookup, setLookup] = useState<any>({
      products: [],
      patrimonies: [],
      locations: [],
      classes: [],
      suppliers: [],
      categories: [],
      manufacturers: [],
      units: [],
    });
  const [students, setStudents] = useState<any[]>([]),
    [student, setStudent] = useState<any>({
      name: "",
      registration_number: "",
      course: "",
      class_id: "",
      status: "Ativo",
    });
  const [form, setForm] = useState<any>({
      title: "",
      data: { items: [], base_students: 20, patrimony_ids: [], quotations: [] },
    }),
    [editing, setEditing] = useState<number | null>(null),
    [receiving, setReceiving] = useState<any>(null),
    [receipts, setReceipts] = useState<any[]>([]),
    [invoice, setInvoice] = useState("");
  const [importKind, setImportKind] = useState(
      currentUser.role === "COORDENACAO" ? "students" : "products",
    ),
    [defaults, setDefaults] = useState<any>({}),
    [preview, setPreview] = useState<any>(null),
    [fileRows, setFileRows] = useState<any[]>([]);
  const [byLocation, setByLocation] = useState<any[]>([]),
    [transfer, setTransfer] = useState<any>({
      batch_id: "",
      destination_location_id: "",
      quantity: 1,
      reason: "",
    });
  const [period, setPeriod] = useState({ start: "", end: "" }),
    [analysis, setAnalysis] = useState<any[]>([]),
    [alerts, setAlerts] = useState<any[]>([]),
    [inactive, setInactive] = useState<any[]>([]),
    [settings, setSettings] = useState<any>({
      enabled: false,
      roles: ["ADMIN", "ESTOQUE"],
    });
  const canStock = ["ADMIN", "ESTOQUE"].includes(currentUser.role),
    canAdmin = currentUser.role === "ADMIN";
  const shown = tabs.filter(
    ([key]) =>
      (["ADMIN", "ESTOQUE", "PROFESSOR", "COORDENACAO", "TECNICO"].includes(
        currentUser.role,
      ) ||
        key === "scanner") &&
      !(key === "students" && currentUser.role === "TECNICO") &&
      !(
        ["imports", "inactive", "stockrooms"].includes(key) &&
        !canStock &&
        !(key === "imports" && currentUser.role === "COORDENACAO")
      ) &&
      !(
        ["purchase"].includes(key) &&
        !["ADMIN", "ESTOQUE", "COORDENACAO"].includes(currentUser.role)
      ) &&
      !(
        key === "maintenance_plan" &&
        !["ADMIN", "ESTOQUE", "TECNICO"].includes(currentUser.role)
      ) &&
      !(key === "analytics" && currentUser.role === "TECNICO"),
  );
  const action = async (
    fn: () => Promise<any>,
    success = "Alteração salva.",
  ) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await fn();
      setMessage(success);
      await Promise.all([load(), refreshLookup()]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const activeTab = useRef(tab);
  activeTab.current = tab;
  const loadSequence = useRef(0);
  const load = async () => {
    const sequence = ++loadSequence.current;
    const apply = (setter: (value: any) => void, value: any) => {
      if (activeTab.current === tab && loadSequence.current === sequence)
        setter(value);
    };
    try {
      if (["kit", "reservation", "purchase", "maintenance_plan"].includes(tab))
        apply(setRecords, await api.action("/workflows/" + tab));
      if (tab === "students") apply(setStudents, await api.getStudents());
      if (tab === "stockrooms")
        apply(setByLocation, await api.action("/stock/by-location"));
      if (tab === "notifications") {
        apply(setAlerts, await api.action("/notifications"));
        if (canAdmin) {
          const rows = await api.action("/workflows/notification_settings");
          apply(
            setSettings,
            rows[0]
              ? { ...rows[0].data, id: rows[0].id }
              : { enabled: false, roles: ["ADMIN", "ESTOQUE"] },
          );
        }
      }
      if (tab === "inactive")
        apply(
          setInactive,
          (await api.action("/products?include_inactive=true")).filter(
            (p: any) => !p.active,
          ),
        );
    } catch (e) {
      apply(setError, (e as Error).message);
    }
  };
  const refreshLookup = async () => {
    await Promise.all([
      api.getProducts(),
      api.getPatrimonies(),
      api.getLocations(),
      api.getClassGroups(),
      api.getSuppliers(),
      api.getCategories(),
      api.getManufacturers(),
      api.getUnits(),
    ])
      .then(
        ([
          products,
          patrimonies,
          locations,
          classes,
          suppliers,
          categories,
          manufacturers,
          units,
        ]) =>
          setLookup({
            products,
            patrimonies,
            locations,
            classes,
            suppliers,
            categories,
            manufacturers,
            units,
          }),
      )
      .catch((e) => setError(e.message));
  };
  useEffect(() => {
    refreshLookup();
  }, []);
  useEffect(() => {
    setRecords([]);
    setForm({
      title: "",
      data: {
        items: [],
        base_students: 20,
        patrimony_ids: [],
        quotations: [],
        next_date: businessDay(),
        interval_days: 180,
        type: "Preventiva",
      },
    });
    setEditing(null);
    setError("");
    setMessage("");
    setReceiving(null);
    load();
  }, [tab]);
  const updateData = (patch: any) =>
    setForm({ ...form, data: { ...form.data, ...patch } });
  const options = (items: any[], label = "name") =>
    items.map((i) => (
      <option key={i.id} value={i.id}>
        {i[label] || i.name}
      </option>
    ));
  const addMaterial = (raw: string) => {
    if (!raw) return;
    const [t, id] = raw.split(":");
    const isPat = t === "a";
    updateData({
      items: [
        ...(form.data.items || []),
        {
          is_patrimony: isPat,
          product_id: isPat ? undefined : Number(id),
          patrimony_id: isPat ? Number(id) : undefined,
          quantity: 1,
          unit_price: 0,
        },
      ],
    });
  };
  const itemName = (i: any) =>
    i.is_patrimony
      ? lookup.patrimonies.find((p: any) => p.id === i.patrimony_id)?.name
      : lookup.products.find((p: any) => p.id === i.product_id)?.name;
  const saveRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    await action(async () => {
      await api.action(
        "/workflows/" + tab + (editing ? "/" + editing : ""),
        editing ? "PUT" : "POST",
        form,
      );
      setEditing(null);
      setForm({
        title: "",
        data: {
          items: [],
          base_students: 20,
          patrimony_ids: [],
          quotations: [],
          next_date: businessDay(),
          interval_days: 180,
          type: "Preventiva",
        },
      });
    });
  };
  const changeStatus = (r: any, status: string) =>
    action(() =>
      api.action(`/workflows/${tab}/${r.id}`, "PUT", {
        title: r.title,
        status,
        data: r.data,
      }),
    );
  const readFile = async (file?: File) => {
    setError("");
    setPreview(null);
    if (!file) return;
    try {
      const bytes = await file.arrayBuffer();
      let csvText = /\.csv$/i.test(file.name)
        ? new TextDecoder("utf-8").decode(bytes)
        : null;
      if (csvText?.includes("\ufffd"))
        csvText = new TextDecoder("windows-1252").decode(bytes);
      const wb =
        csvText === null
          ? XLSX.read(bytes, { type: "array", cellDates: false })
          : XLSX.read(csvText, { type: "string", raw: true });
      const aliases: Record<string, string> = {
        codigo: "code",
        nome: "name",
        material: "name",
        estoque_minimo: "minimum_stock",
        codigo_de_barras: "barcode",
        codigo_patrimonial: "patrimony_code",
        conservacao: "condition",
        valor_aquisicao: "acquisition_value",
        matricula: "registration_number",
        curso: "course",
      };
      const data = XLSX.utils
        .sheet_to_json<Record<string, any>>(wb.Sheets[wb.SheetNames[0]], {
          defval: "",
        })
        .map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([key, value]) => {
              const k = key
                .normalize("NFD")
                .replace(/[\u0300-\u036f]/g, "")
                .trim()
                .toLowerCase()
                .replace(/\s+/g, "_");
              return [aliases[k] || k, value];
            }),
          ),
        );
      setFileRows(data);
    } catch (e) {
      setError("Não foi possível ler a planilha. Use XLSX ou CSV.");
    }
  };
  const template = () => {
    const rows: any[] =
      importKind === "products"
        ? [
            {
              Código: "MAT-001",
              Nome: "Material de exemplo",
              "Estoque mínimo": 10,
              "Código de barras": "",
            },
          ]
        : importKind === "patrimonies"
          ? [
              {
                "Código patrimonial": "PAT-001",
                Nome: "Equipamento de exemplo",
                Conservação: "Bom",
                "Valor aquisição": 0,
              },
            ]
          : [
              {
                Matrícula: "20260001",
                Nome: "Nome do aluno",
                Curso: "Enfermagem",
              },
            ];
    exportToExcel(rows, "Modelo_Importacao_CEET", "Modelo");
  };
  const exportAnalysis = async () => {
    setError("");
    try {
      setAnalysis(
        await api.action(
          `/analytics/consumption?start=${period.start}&end=${period.end}`,
        ),
      );
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="space-y-5 text-slate-900 dark:text-white">
      <h2 className="text-2xl font-bold">Rotinas e planejamento</h2>
      <nav aria-label="Rotinas" className="flex flex-wrap gap-2">
        {shown.map(([key, label]) => (
          <button
            key={key}
            className={tab === key ? buttonClass : secondaryClass}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </nav>
      {error && <Notice error>{error}</Notice>}
      {message && <Notice>{message}</Notice>}
      {tab === "students" && (
        <>
          <Panel title={student.id ? "Editar aluno" : "Cadastrar aluno"}>
            <form
              className="grid gap-4 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                action(async () => {
                  await api.action(
                    "/students" + (student.id ? "/" + student.id : ""),
                    student.id ? "PUT" : "POST",
                    student,
                  );
                  setStudent({
                    name: "",
                    registration_number: "",
                    course: "",
                    class_id: "",
                    status: "Ativo",
                  });
                });
              }}
            >
              {[
                ["name", "Nome"],
                ["registration_number", "Matrícula"],
                ["course", "Curso"],
              ].map(([key, label]) => (
                <Field key={key} label={label}>
                  <input
                    required={key !== "course"}
                    className={inputClass}
                    value={student[key]}
                    onChange={(e) =>
                      setStudent({ ...student, [key]: e.target.value })
                    }
                  />
                </Field>
              ))}
              <Field label="Turma">
                <select
                  className={inputClass}
                  value={student.class_id || ""}
                  onChange={(e) =>
                    setStudent({
                      ...student,
                      class_id: Number(e.target.value) || null,
                    })
                  }
                >
                  <option value="">Sem turma</option>
                  {options(lookup.classes)}
                </select>
              </Field>
              <Field label="Situação">
                <select
                  className={inputClass}
                  value={student.status}
                  onChange={(e) =>
                    setStudent({ ...student, status: e.target.value })
                  }
                >
                  <option>Ativo</option>
                  <option>Inativo</option>
                </select>
              </Field>
              <button disabled={busy} className={buttonClass}>
                Salvar aluno
              </button>
            </form>
          </Panel>
          <DataTable
            rows={students}
            columns={[
              { key: "registration_number", label: "Matrícula" },
              { key: "name", label: "Nome" },
              { key: "course", label: "Curso" },
              { key: "status", label: "Situação" },
              {
                key: "actions",
                label: "Ações",
                render: (r) => (
                  <button
                    className={secondaryClass}
                    onClick={() => setStudent(r)}
                  >
                    Editar
                  </button>
                ),
              },
            ]}
          />
        </>
      )}
      {tab === "imports" && (
        <>
          <Panel title="Importar cadastros">
            <Notice>
              A importação mostra uma prévia antes de gravar. Cadastros
              repetidos são ignorados; linhas inválidas precisam ser corrigidas.
              Materiais entram sem saldo: use Entrada ou Inventário para
              informar os lotes.
            </Notice>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="O que importar">
                <select
                  className={inputClass}
                  value={importKind}
                  onChange={(e) => {
                    setImportKind(e.target.value);
                    setPreview(null);
                    setFileRows([]);
                    setDefaults({});
                  }}
                >
                  {(currentUser.role === "COORDENACAO"
                    ? ["students"]
                    : ["products", "patrimonies", "students"]
                  ).map((t) => (
                    <option key={t} value={t}>
                      {t === "products"
                        ? "Materiais"
                        : t === "patrimonies"
                          ? "Patrimônio"
                          : "Alunos"}
                    </option>
                  ))}
                </select>
              </Field>
              {importKind === "products" && (
                <>
                  {[
                    ["category_id", "Categoria", "categories"],
                    ["manufacturer_id", "Fabricante", "manufacturers"],
                    ["unit_id", "Unidade", "units"],
                  ].map(([key, label, source]) => (
                    <Field key={key} label={label}>
                      <select
                        className={inputClass}
                        value={defaults[key] || ""}
                        onChange={(e) => {
                          setDefaults({
                            ...defaults,
                            [key]: Number(e.target.value),
                          });
                          setPreview(null);
                        }}
                      >
                        <option value="">Selecione</option>
                        {options(lookup[source])}
                      </select>
                    </Field>
                  ))}
                </>
              )}
              {importKind === "students" ? (
                <Field label="Turma padrão">
                  <select
                    className={inputClass}
                    value={defaults.class_id || ""}
                    onChange={(e) => {
                      setDefaults({
                        ...defaults,
                        class_id: Number(e.target.value),
                      });
                      setPreview(null);
                    }}
                  >
                    <option value="">Sem turma</option>
                    {options(lookup.classes)}
                  </select>
                </Field>
              ) : (
                <Field label="Local padrão">
                  <select
                    className={inputClass}
                    value={defaults.location_id || ""}
                    onChange={(e) => {
                      setDefaults({
                        ...defaults,
                        location_id: Number(e.target.value),
                      });
                      setPreview(null);
                    }}
                  >
                    <option value="">Sem local</option>
                    {options(lookup.locations)}
                  </select>
                </Field>
              )}
              <Field label="Arquivo XLSX ou CSV">
                <input
                  key={importKind}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className={inputClass}
                  onChange={(e) => readFile(e.target.files?.[0])}
                />
              </Field>
            </div>
            <div className="flex flex-wrap gap-3">
              <button className={secondaryClass} onClick={template}>
                Baixar modelo
              </button>
              <button
                disabled={busy || !fileRows.length}
                className={buttonClass}
                onClick={() =>
                  action(
                    async () =>
                      setPreview(
                        await api.action("/imports/preview", "POST", {
                          kind: importKind,
                          rows: fileRows,
                          defaults,
                        }),
                      ),
                    "Prévia gerada. Confira antes de confirmar.",
                  )
                }
              >
                Gerar prévia ({fileRows.length} linhas)
              </button>
              {preview && (
                <button
                  disabled={busy || preview.invalid > 0 || preview.valid === 0}
                  className={buttonClass}
                  onClick={() =>
                    window.confirm(
                      "Importar " + preview.valid + " cadastros?",
                    ) &&
                    action(async () => {
                      await api.action(
                        "/imports/" + preview.id + "/commit",
                        "POST",
                        {},
                      );
                      setPreview(null);
                      setFileRows([]);
                    }, "Importação concluída.")
                  }
                >
                  Confirmar importação
                </button>
              )}
            </div>
          </Panel>
          {preview && (
            <DataTable
              rows={preview.rows}
              columns={[
                { key: "line", label: "Linha" },
                { key: "status", label: "Situação" },
                { key: "data", label: "Cadastro", render: (r) => r.data.name },
                { key: "message", label: "Observação" },
              ]}
            />
          )}
        </>
      )}
      {["kit", "reservation", "purchase", "maintenance_plan"].includes(tab) && (
        <>
          <Panel title={editing ? "Editar registro" : "Novo registro"}>
            <form className="space-y-4" onSubmit={saveRecord}>
              <Field
                label={
                  tab === "reservation" ? "Finalidade da reserva" : "Título"
                }
              >
                <input
                  required
                  className={inputClass}
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                />
              </Field>
              {tab === "kit" && (
                <Field label="Quantidade de alunos usada como base">
                  <input
                    type="number"
                    min="1"
                    required
                    className={inputClass}
                    value={form.data.base_students || 20}
                    onChange={(e) =>
                      updateData({ base_students: Number(e.target.value) })
                    }
                  />
                </Field>
              )}
              {["kit", "purchase"].includes(tab) && (
                <>
                  <Field label="Adicionar item">
                    <select
                      value=""
                      className={inputClass}
                      onChange={(e) => addMaterial(e.target.value)}
                    >
                      <option value="">Selecione</option>
                      <optgroup label="Materiais">
                        {lookup.products.map((p: any) => (
                          <option key={p.id} value={"p:" + p.id}>
                            {p.name}
                          </option>
                        ))}
                      </optgroup>
                      {tab === "kit" && (
                        <optgroup label="Equipamentos">
                          {lookup.patrimonies.map((p: any) => (
                            <option key={p.id} value={"a:" + p.id}>
                              {p.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </Field>
                  {(form.data.items || []).map((i: any, index: number) => (
                    <div
                      key={index}
                      className="flex flex-wrap items-center gap-3"
                    >
                      <span className="flex-1">{itemName(i)}</span>
                      <Field label="Quantidade">
                        <input
                          className={inputClass + " w-24"}
                          type="number"
                          min="1"
                          max={i.is_patrimony ? 1 : undefined}
                          value={i.quantity}
                          onChange={(e) =>
                            updateData({
                              items: form.data.items.map((x: any, j: number) =>
                                index === j
                                  ? { ...x, quantity: Number(e.target.value) }
                                  : x,
                              ),
                            })
                          }
                        />
                      </Field>
                      {tab === "purchase" && (
                        <Field label="Preço unitário (R$)">
                          <input
                            className={inputClass + " w-32"}
                            type="number"
                            min="0"
                            step="0.01"
                            value={i.unit_price || 0}
                            onChange={(e) =>
                              updateData({
                                items: form.data.items.map(
                                  (x: any, j: number) =>
                                    index === j
                                      ? {
                                          ...x,
                                          unit_price: Number(e.target.value),
                                        }
                                      : x,
                                ),
                              })
                            }
                          />
                        </Field>
                      )}
                      <button
                        type="button"
                        className={secondaryClass}
                        onClick={() =>
                          updateData({
                            items: form.data.items.filter(
                              (_: any, j: number) => index !== j,
                            ),
                          })
                        }
                      >
                        Remover
                      </button>
                    </div>
                  ))}
                </>
              )}
              {tab === "reservation" && (
                <>
                  <div className="grid gap-4 sm:grid-cols-3">
                    <Field label="Local">
                      <select
                        className={inputClass}
                        value={form.data.location_id || ""}
                        onChange={(e) =>
                          updateData({
                            location_id: Number(e.target.value) || null,
                          })
                        }
                      >
                        <option value="">Somente equipamentos</option>
                        {options(lookup.locations)}
                      </select>
                    </Field>
                    {[
                      ["starts_at", "Início"],
                      ["ends_at", "Fim"],
                    ].map(([key, label]) => (
                      <Field key={key} label={label}>
                        <input
                          required
                          type="datetime-local"
                          className={inputClass}
                          value={
                            form.data[key]
                              ? new Date(
                                  new Date(form.data[key]).getTime() -
                                    new Date().getTimezoneOffset() * 60000,
                                )
                                  .toISOString()
                                  .slice(0, 16)
                              : ""
                          }
                          onChange={(e) =>
                            updateData({
                              [key]: e.target.value
                                ? new Date(e.target.value).toISOString()
                                : "",
                            })
                          }
                        />
                      </Field>
                    ))}
                  </div>
                  <fieldset className="space-y-2">
                    <legend>Equipamentos reservados</legend>
                    {lookup.patrimonies.map((p: any) => (
                      <label key={p.id} className="flex gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={(form.data.patrimony_ids || []).includes(
                            p.id,
                          )}
                          onChange={(e) =>
                            updateData({
                              patrimony_ids: e.target.checked
                                ? [...(form.data.patrimony_ids || []), p.id]
                                : form.data.patrimony_ids.filter(
                                    (id: number) => id !== p.id,
                                  ),
                            })
                          }
                        />
                        {p.patrimony_code} | {p.name}
                      </label>
                    ))}
                  </fieldset>
                </>
              )}
              {tab === "purchase" && (
                <>
                  <Field label="Fornecedor escolhido">
                    <select
                      className={inputClass}
                      value={form.data.supplier_id || ""}
                      onChange={(e) =>
                        updateData({
                          supplier_id: Number(e.target.value) || null,
                        })
                      }
                    >
                      <option value="">A definir</option>
                      {options(lookup.suppliers, "corporate_name")}
                    </select>
                  </Field>
                  <p className="text-sm">
                    Valor previsto: R${" "}
                    {(form.data.items || [])
                      .reduce(
                        (n: number, i: any) =>
                          n + Number(i.quantity) * Number(i.unit_price || 0),
                        0,
                      )
                      .toFixed(2)}
                  </p>
                  <fieldset className="space-y-3">
                    <legend className="font-semibold">
                      Cotações recebidas
                    </legend>
                    {(form.data.quotations || []).map((q: any, i: number) => (
                      <div key={i} className="grid gap-3 sm:grid-cols-3">
                        {[
                          ["supplier", "Fornecedor"],
                          ["total", "Valor total"],
                          ["reference", "Referência / documento"],
                        ].map(([key, label]) => (
                          <Field key={key} label={label}>
                            <input
                              type={key === "total" ? "number" : "text"}
                              min="0"
                              step="0.01"
                              className={inputClass}
                              value={q[key] || ""}
                              onChange={(e) =>
                                updateData({
                                  quotations: form.data.quotations.map(
                                    (x: any, j: number) =>
                                      i === j
                                        ? {
                                            ...x,
                                            [key]:
                                              key === "total"
                                                ? Number(e.target.value)
                                                : e.target.value,
                                          }
                                        : x,
                                  ),
                                })
                              }
                            />
                          </Field>
                        ))}
                      </div>
                    ))}
                    <button
                      type="button"
                      className={secondaryClass}
                      onClick={() =>
                        updateData({
                          quotations: [
                            ...(form.data.quotations || []),
                            { supplier: "", total: 0, reference: "" },
                          ],
                        })
                      }
                    >
                      Adicionar cotação
                    </button>
                  </fieldset>
                </>
              )}
              {tab === "maintenance_plan" && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Equipamento">
                    <select
                      required
                      className={inputClass}
                      value={form.data.patrimony_id || ""}
                      onChange={(e) =>
                        updateData({ patrimony_id: Number(e.target.value) })
                      }
                    >
                      <option value="">Selecione</option>
                      {options(lookup.patrimonies)}
                    </select>
                  </Field>
                  <Field label="Tipo">
                    <select
                      className={inputClass}
                      value={form.data.type || "Preventiva"}
                      onChange={(e) => updateData({ type: e.target.value })}
                    >
                      {[
                        "Preventiva",
                        "Calibração",
                        "Inspeção",
                        "Higienização",
                      ].map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Próxima data">
                    <input
                      required
                      type="date"
                      className={inputClass}
                      value={form.data.next_date || ""}
                      onChange={(e) =>
                        updateData({ next_date: e.target.value })
                      }
                    />
                  </Field>
                  <Field label="Repetir a cada quantos dias">
                    <input
                      required
                      type="number"
                      min="1"
                      className={inputClass}
                      value={form.data.interval_days || 180}
                      onChange={(e) =>
                        updateData({ interval_days: Number(e.target.value) })
                      }
                    />
                  </Field>
                </div>
              )}
              <div className="flex gap-3">
                <button className={buttonClass} disabled={busy}>
                  Salvar
                </button>
                {editing && (
                  <button
                    type="button"
                    className={secondaryClass}
                    onClick={() => {
                      setEditing(null);
                      setForm({
                        title: "",
                        data: {
                          items: [],
                          base_students: 20,
                          patrimony_ids: [],
                          quotations: [],
                        },
                      });
                    }}
                  >
                    Cancelar edição
                  </button>
                )}
              </div>
            </form>
          </Panel>
          {tab === "maintenance_plan" && (
            <button
              disabled={busy}
              className={buttonClass}
              onClick={() =>
                action(
                  () => api.action("/maintenance-plans/run", "POST", {}),
                  "Planos vencidos processados. Ordens abertas não são duplicadas.",
                )
              }
            >
              Gerar ordens dos planos vencidos
            </button>
          )}
          <DataTable
            rows={records}
            columns={[
              { key: "title", label: "Título" },
              { key: "status", label: "Situação" },
              {
                key: "detail",
                label: "Detalhes",
                render: (r) =>
                  tab === "reservation"
                    ? new Date(r.data.starts_at).toLocaleString("pt-BR") +
                      " a " +
                      new Date(r.data.ends_at).toLocaleString("pt-BR")
                    : tab === "maintenance_plan"
                      ? `Próxima: ${r.data.next_date} | ${r.data.interval_days} dias`
                      : tab === "purchase"
                        ? `R$ ${(r.data.items || []).reduce((n: number, i: any) => n + i.quantity * i.unit_price, 0).toFixed(2)} | ${(r.data.items || []).length} itens`
                        : `${r.data.items?.length || 0} itens | base ${r.data.base_students} alunos`,
              },
              {
                key: "actions",
                label: "Ações",
                render: (r) => (
                  <div className="flex flex-wrap gap-2">
                    {(tab !== "purchase" ||
                      ["Solicitado", "Em cotação", "Aprovado"].includes(
                        r.status,
                      )) && (
                      <button
                        className={secondaryClass}
                        onClick={() => {
                          setEditing(r.id);
                          setForm(structuredClone(r));
                        }}
                      >
                        Editar
                      </button>
                    )}
                    {tab === "reservation" && r.status === "Ativo" && (
                      <>
                        <button
                          disabled={busy}
                          className={secondaryClass}
                          onClick={() => changeStatus(r, "Cancelada")}
                        >
                          Cancelar reserva
                        </button>
                        <button
                          disabled={busy}
                          className={secondaryClass}
                          onClick={() => changeStatus(r, "Concluída")}
                        >
                          Concluir
                        </button>
                      </>
                    )}
                    {tab === "purchase" && (
                      <>
                        {r.status === "Solicitado" && (
                          <button
                            disabled={busy}
                            className={buttonClass}
                            onClick={() => changeStatus(r, "Em cotação")}
                          >
                            Iniciar cotações
                          </button>
                        )}
                        {r.status === "Em cotação" &&
                          ["ADMIN", "COORDENACAO"].includes(
                            currentUser.role,
                          ) && (
                            <button
                              disabled={busy}
                              className={buttonClass}
                              onClick={() => changeStatus(r, "Aprovado")}
                            >
                              Aprovar
                            </button>
                          )}
                        {r.status === "Aprovado" && (
                          <button
                            disabled={busy}
                            className={buttonClass}
                            onClick={() => changeStatus(r, "Pedido")}
                          >
                            Emitir pedido
                          </button>
                        )}
                        {canStock &&
                          ["Pedido", "Recebido parcialmente"].includes(
                            r.status,
                          ) && (
                            <button
                              className={buttonClass}
                              onClick={() => {
                                setReceiving(r);
                                setReceipts(
                                  r.data.items
                                    .filter(
                                      (i: any) =>
                                        i.quantity >
                                        Number(i.received_quantity || 0),
                                    )
                                    .map((i: any) => ({
                                      ...i,
                                      quantity:
                                        i.quantity -
                                        Number(i.received_quantity || 0),
                                      batch_number: "",
                                      expiration_date: "",
                                      location_id: "",
                                    })),
                                );
                              }}
                            >
                              Registrar recebimento
                            </button>
                          )}
                      </>
                    )}
                  </div>
                ),
              },
            ]}
          />
        </>
      )}
      {tab === "purchase" && receiving && (
        <Panel title={"Receber pedido #" + receiving.id}>
          <Field label="Número da nota fiscal">
            <input
              className={inputClass}
              value={invoice}
              onChange={(e) => setInvoice(e.target.value)}
            />
          </Field>
          {receipts.map((r: any, i: number) => (
            <div
              key={i}
              className="grid gap-3 rounded-xl border p-3 sm:grid-cols-4"
            >
              <span>{itemName(r)}</span>
              <Field label="Quantidade recebida">
                <input
                  type="number"
                  min="0"
                  className={inputClass}
                  value={r.quantity}
                  onChange={(e) =>
                    setReceipts(
                      receipts.map((x, j) =>
                        i === j
                          ? { ...x, quantity: Number(e.target.value) }
                          : x,
                      ),
                    )
                  }
                />
              </Field>
              <Field label="Lote">
                <input
                  className={inputClass}
                  value={r.batch_number}
                  onChange={(e) =>
                    setReceipts(
                      receipts.map((x, j) =>
                        i === j ? { ...x, batch_number: e.target.value } : x,
                      ),
                    )
                  }
                />
              </Field>
              <Field label="Validade">
                <input
                  type="date"
                  className={inputClass}
                  value={r.expiration_date}
                  onChange={(e) =>
                    setReceipts(
                      receipts.map((x, j) =>
                        i === j ? { ...x, expiration_date: e.target.value } : x,
                      ),
                    )
                  }
                />
              </Field>
              <Field label="Local">
                <select
                  className={inputClass}
                  value={r.location_id}
                  onChange={(e) =>
                    setReceipts(
                      receipts.map((x, j) =>
                        i === j
                          ? { ...x, location_id: Number(e.target.value) }
                          : x,
                      ),
                    )
                  }
                >
                  <option value="">Local padrão do material</option>
                  {options(lookup.locations)}
                </select>
              </Field>
            </div>
          ))}
          <button
            disabled={busy}
            className={buttonClass}
            onClick={() =>
              action(async () => {
                await api.action(
                  `/purchase-orders/${receiving.id}/receive`,
                  "POST",
                  {
                    invoice_number: invoice,
                    items: receipts.filter((i) => i.quantity > 0),
                  },
                );
                setReceiving(null);
              }, "Recebimento e estoque atualizados.")
            }
          >
            Confirmar recebimento
          </button>
        </Panel>
      )}
      {tab === "stockrooms" && (
        <>
          <Panel title="Transferir material entre locais">
            <form
              className="grid gap-4 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                action(
                  () => api.action("/stock/transfers", "POST", transfer),
                  "Transferência registrada. O saldo total foi mantido.",
                );
              }}
            >
              <Field label="Lote de origem">
                <select
                  required
                  className={inputClass}
                  value={transfer.batch_id}
                  onChange={(e) =>
                    setTransfer({
                      ...transfer,
                      batch_id: Number(e.target.value),
                    })
                  }
                >
                  <option value="">Selecione</option>
                  {byLocation
                    .filter((r) => r.quantity > 0)
                    .map((r) => (
                      <option key={r.batch_id} value={r.batch_id}>
                        {r.name} | {r.batch_number} |{" "}
                        {r.location_name || "Sem local"} | {r.quantity}
                      </option>
                    ))}
                </select>
              </Field>
              <Field label="Local de destino">
                <select
                  required
                  className={inputClass}
                  value={transfer.destination_location_id}
                  onChange={(e) =>
                    setTransfer({
                      ...transfer,
                      destination_location_id: Number(e.target.value),
                    })
                  }
                >
                  <option value="">Selecione</option>
                  {options(lookup.locations)}
                </select>
              </Field>
              <Field label="Quantidade">
                <input
                  required
                  type="number"
                  min="1"
                  className={inputClass}
                  value={transfer.quantity}
                  onChange={(e) =>
                    setTransfer({
                      ...transfer,
                      quantity: Number(e.target.value),
                    })
                  }
                />
              </Field>
              <Field label="Motivo">
                <input
                  required
                  className={inputClass}
                  value={transfer.reason}
                  onChange={(e) =>
                    setTransfer({ ...transfer, reason: e.target.value })
                  }
                />
              </Field>
              <button disabled={busy} className={buttonClass}>
                Transferir
              </button>
              <button
                type="button"
                className={secondaryClass}
                onClick={() => exportToExcel(byLocation, "Estoque_por_Local")}
              >
                Exportar posição por local
              </button>
            </form>
          </Panel>
          <DataTable
            rows={byLocation}
            columns={[
              { key: "code", label: "Código" },
              { key: "name", label: "Material" },
              { key: "batch_number", label: "Lote" },
              { key: "location_name", label: "Local" },
              { key: "quantity", label: "Saldo" },
              { key: "expiration_date", label: "Validade" },
              {
                key: "unit_cost",
                label: "Custo unitário (R$)",
                render: (r) => Number(r.unit_cost).toFixed(2),
              },
              {
                key: "stock_value",
                label: "Valor em estoque (R$)",
                render: (r) => Number(r.stock_value).toFixed(2),
              },
            ]}
          />
        </>
      )}
      {tab === "analytics" && (
        <>
          <Panel title="Consumo por turma e disciplina">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="De">
                <input
                  type="date"
                  className={inputClass}
                  value={period.start}
                  onChange={(e) =>
                    setPeriod({ ...period, start: e.target.value })
                  }
                />
              </Field>
              <Field label="Até">
                <input
                  type="date"
                  className={inputClass}
                  value={period.end}
                  onChange={(e) =>
                    setPeriod({ ...period, end: e.target.value })
                  }
                />
              </Field>
              <button className={buttonClass} onClick={exportAnalysis}>
                Consultar
              </button>
            </div>
            <p>
              Total consumido:{" "}
              <b>
                {analysis.reduce(
                  (n: number, r: any) => n + Number(r.quantity),
                  0,
                )}
              </b>{" "}
              | Custo registrado:{" "}
              <b>
                R${" "}
                {analysis
                  .reduce((n: number, r: any) => n + Number(r.cost), 0)
                  .toFixed(2)}
              </b>
            </p>
            <p className="text-sm text-slate-500">
              Custos usam os valores unitários dos lotes consumidos. Aulas e
              lotes antigos sem preço registrado não permitem reconstruir custos
              completos.
            </p>
            <button
              className={secondaryClass}
              onClick={() => exportToExcel(analysis, "Consumo_Custos_CEET")}
            >
              Exportar consulta
            </button>
          </Panel>
          <DataTable
            rows={analysis}
            columns={[
              { key: "date", label: "Data" },
              { key: "class_name", label: "Turma" },
              { key: "subject", label: "Disciplina" },
              {
                key: "product_id",
                label: "Material",
                render: (r) =>
                  lookup.products.find((p: any) => p.id === r.product_id)
                    ?.name || r.product_id,
              },
              { key: "quantity", label: "Quantidade" },
              {
                key: "cost",
                label: "Custo (R$)",
                render: (r) => Number(r.cost).toFixed(2),
              },
            ]}
          />
        </>
      )}
      {tab === "notifications" && (
        <>
          {canAdmin && (
            <Panel title="Resumo por e-mail">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={settings.enabled}
                  onChange={(e) =>
                    setSettings({ ...settings, enabled: e.target.checked })
                  }
                />
                Ativar resumo de pendências por e-mail
              </label>
              <fieldset className="flex flex-wrap gap-4">
                <legend>Perfis que receberão</legend>
                {["ADMIN", "ESTOQUE", "COORDENACAO", "TECNICO"].map((role) => (
                  <label key={role} className="flex gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={settings.roles.includes(role)}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          roles: e.target.checked
                            ? [...settings.roles, role]
                            : settings.roles.filter((r: string) => r !== role),
                        })
                      }
                    />
                    {role}
                  </label>
                ))}
              </fieldset>
              <p className="text-sm text-slate-500">
                O envio requer o servidor de e-mail configurado. O resumo é
                enviado no máximo uma vez por dia para cada responsável. O
                agendamento é configurado na hospedagem.
              </p>
              <div className="flex gap-3">
                <button
                  disabled={busy}
                  className={buttonClass}
                  onClick={() =>
                    action(() =>
                      api.action(
                        "/workflows/notification_settings" +
                          (settings.id ? "/" + settings.id : ""),
                        settings.id ? "PUT" : "POST",
                        {
                          title: "Resumo diário do estoque",
                          data: {
                            enabled: settings.enabled,
                            roles: settings.roles,
                          },
                        },
                      ),
                    )
                  }
                >
                  Salvar preferência
                </button>
                <button
                  disabled={busy || !settings.enabled}
                  className={secondaryClass}
                  onClick={() =>
                    window.confirm(
                      "Enviar o resumo aos responsáveis configurados?",
                    ) &&
                    action(
                      () => api.action("/notifications/dispatch", "POST", {}),
                      "Envio processado. Consulte o resultado e a configuração de e-mail.",
                    )
                  }
                >
                  Enviar resumo agora
                </button>
              </div>
            </Panel>
          )}
          <DataTable
            rows={alerts}
            columns={[
              { key: "title", label: "Item" },
              { key: "detail", label: "Pendência" },
              { key: "type", label: "Tipo" },
              {
                key: "actions",
                label: "Ação",
                render: (r) => (
                  <button
                    className={secondaryClass}
                    onClick={() => onNavigateTab(r.target)}
                  >
                    Abrir
                  </button>
                ),
              },
            ]}
          />
        </>
      )}
      {tab === "scanner" && (
        <ScannerTools
          products={lookup.products}
          patrimonies={lookup.patrimonies}
          onNavigateTab={onNavigateTab}
        />
      )}
      {tab === "inactive" && (
        <Panel title="Materiais inativos">
          <p className="text-sm">
            O histórico e os lotes foram preservados. Reative um material quando
            precisar usá-lo novamente.
          </p>
          <DataTable
            rows={inactive}
            columns={[
              { key: "code", label: "Código" },
              { key: "name", label: "Material" },
              { key: "current_stock", label: "Saldo" },
              {
                key: "actions",
                label: "Ação",
                render: (r) => (
                  <button
                    disabled={busy}
                    className={buttonClass}
                    onClick={() =>
                      action(() =>
                        api.action("/products/" + r.id, "PUT", {
                          ...r,
                          active: true,
                        }),
                      )
                    }
                  >
                    Reativar
                  </button>
                ),
              },
            ]}
          />
        </Panel>
      )}
    </div>
  );
};
