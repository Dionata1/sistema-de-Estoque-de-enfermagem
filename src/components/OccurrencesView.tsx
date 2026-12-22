/**
 * Sistema de Estoque de Enfermagem CEET
 * Gestão de Ocorrências e Incidentes (TEL-016)
 */

import React, { useState, useEffect, useMemo } from "react";
import {
  AlertTriangle,
  Plus,
  Search,
  CheckCircle2,
  XCircle,
  FileText,
  Calendar,
  History,
  Tag,
  MessageSquare,
  MoreVertical,
  ChevronRight,
  ShieldAlert,
  User,
  MapPin,
  Camera,
  Paperclip,
} from "lucide-react";
import {
  Occurrence,
  OccurrenceType,
  OccurrenceSeverity,
  OccurrenceStatus,
  Patrimony,
  User as UserType,
} from "../types";
import { api } from "../services/api";
import {
  buildOccurrenceFormState,
  canEditOccurrence,
  filterOccurrences,
  validateOccurrenceDraft,
} from "../../shared/occurrenceRules";

const defaultFormData = (): Partial<Occurrence> => ({
  type: "Dano",
  severity: "Média",
  status: "ABERTA",
  title: "",
  description: "",
  images: [],
  attachments: [],
});

export const OccurrencesView: React.FC<{ currentUser: UserType }> = ({
  currentUser,
}) => {
  const [occurrences, setOccurrences] = useState<Occurrence[]>([]);
  const [patrimonies, setPatrimonies] = useState<Patrimony[]>([]);
  // Diretório (id, nome, papel) usado para mostrar QUEM registrou a ocorrência.
  // Antes vinha de `GET /api/v1/users`, ADMIN-only: para ESTOQUE e COORDENAÇÃO a
  // resposta era 403, a lista ficava vazia e tanto a tabela quanto o modal "Ver
  // Detalhes" mostravam a ocorrência sem autor — o sintoma de "registro que eu
  // não reconheço".
  const [users, setUsers] = useState<Pick<UserType, "id" | "name" | "role">[]>(
    [],
  );
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingOccurrenceId, setEditingOccurrenceId] = useState<number | null>(null);
  const [viewingOccurrence, setViewingOccurrence] = useState<Occurrence | null>(
    null,
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [isUploading, setIsUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [formSuccess, setFormSuccess] = useState("");
  const imageInputRef = React.useRef<HTMLInputElement>(null);
  const attachInputRef = React.useRef<HTMLInputElement>(null);
  const editSeqRef = React.useRef(0);

  const [formData, setFormData] = useState<Partial<Occurrence>>(defaultFormData);

  const [pageSearch, setPageSearch] = useState("");

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    setLoading(true);
    try {
      const [oData, pData, uData] = await Promise.all([
        api.getOccurrences(),
        api.getPatrimonies(),
        api.getUserOptions(),
      ]);
      setOccurrences(oData);
      setPatrimonies(pData);
      setUsers(uData);
    } catch (error) {
      console.error("Erro ao carregar ocorrências:", error);
    } finally {
      setLoading(false);
    }
  };

  const openDetails = async (occurrence: Occurrence) => {
    // Abre o modal na hora com os dados da lista; depois busca os dados frescos
    // pelo ID. Se a ocorrência sumiu (404) ou a API falhou, mantém a tela viva
    // com uma mensagem adequada em vez de quebrar a navegação.
    setViewingOccurrence(occurrence);
    setDetailError("");
    setDetailLoading(true);
    try {
      const res = await api.getOccurrence(occurrence.id);
      if (res.success && res.data) {
        setViewingOccurrence(res.data);
      } else if (res.code === "NOT_FOUND") {
        setViewingOccurrence(null);
        setDetailError(
          "Ocorrência não encontrada. Ela pode ter sido excluída.",
        );
      } else {
        setViewingOccurrence(null);
        setDetailError(
          res.message || "Não foi possível carregar os detalhes da ocorrência.",
        );
      }
    } catch (err: any) {
      console.error("Erro ao carregar detalhes da ocorrência:", err);
      setDetailError(err?.message || "Erro de conexão ao buscar os detalhes.");
    } finally {
      setDetailLoading(false);
    }
  };

  const closeDetails = () => {
    setViewingOccurrence(null);
    setDetailError("");
  };

  // Estatísticas do mês: contadas a partir das ocorrências realmente
  // cadastradas. Antes These indicators were fixed ("Danos 65%", "12 novas",
  // "08 resolvidas"), which made an empty system show numbers it didn't have.
  const monthOccurrences = useMemo(() => {
    const now = new Date();
    const month = now.getMonth();
    const year = now.getFullYear();
    return occurrences.filter((o) => {
      const d = o.created_at ? new Date(o.created_at) : null;
      return (
        !!d &&
        !isNaN(d.getTime()) &&
        d.getMonth() === month &&
        d.getFullYear() === year
      );
    });
  }, [occurrences]);

  const monthNewCount = monthOccurrences.length;

  const monthResolvedCount = monthOccurrences.filter((o) =>
    /RESOLVID|CONCLUÍD|ENCERRAD/i.test(String(o.status || "")),
  ).length;

  const topOccurrenceType = useMemo(() => {
    if (monthOccurrences.length === 0) return null;
    const counts = new Map<string, number>();
    for (const o of monthOccurrences) {
      const label = o.type || "Não classificado";
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    const [label, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    return {
      label,
      percent: Math.round((count / monthOccurrences.length) * 100),
    };
  }, [monthOccurrences]);

  const patrimonyCodeById = useMemo(() => {
    const map: Record<number, string> = {};
    for (const p of patrimonies) map[p.id] = p.patrimony_code;
    return map;
  }, [patrimonies]);

  const filteredOccurrences = useMemo(
    () => filterOccurrences(occurrences, pageSearch, patrimonyCodeById),
    [occurrences, pageSearch, patrimonyCodeById],
  );

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploading(true);
    try {
      const res = await api.upload(file, currentUser.id);
      if (res.success && res.data) {
        const currentImages = [...(formData.images || [])];
        currentImages.push(res.data.url);
        setFormData({ ...formData, images: currentImages });
      }
    } catch (err) {
      console.error("Erro no image upload:", err);
    } finally {
      setIsUploading(false);
    }
  };

  const handleAttachmentUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploading(true);
    try {
      const res = await api.upload(file, currentUser.id);
      if (res.success && res.data) {
        const currentAtts = [...(formData.attachments || [])];
        currentAtts.push(res.data);
        setFormData({ ...formData, attachments: currentAtts });
      }
    } catch (err) {
      console.error("Erro no attachment upload:", err);
    } finally {
      setIsUploading(false);
    }
  };

  const removeImage = (url: string) => {
    setFormData({
      ...formData,
      images: (formData.images || []).filter((img: string) => img !== url),
    });
  };

  const removeAttachment = (id: string) => {
    setFormData({
      ...formData,
      attachments: (formData.attachments || []).filter((att) => att.id !== id),
    });
  };

  const closeForm = () => {
    editSeqRef.current += 1;
    setShowForm(false);
    setEditingOccurrenceId(null);
    setFormError("");
    setFormData(defaultFormData());
  };

  const openEditOccurrence = async (occurrence: Occurrence) => {
    if (!canEditOccurrence(currentUser.role, occurrence)) return;
    const seq = ++editSeqRef.current;
    setEditingOccurrenceId(occurrence.id);
    setFormData(buildOccurrenceFormState(occurrence) as unknown as Partial<Occurrence>);
    setFormError("");
    setFormSuccess("");
    setViewingOccurrence(null);
    setShowForm(true);
    try {
      const res = await api.getOccurrence(occurrence.id);
      if (seq !== editSeqRef.current) return;
      if (res.success && res.data) {
        setFormData(buildOccurrenceFormState(res.data) as unknown as Partial<Occurrence>);
      }
    } catch (err) {
      console.error("Erro ao atualizar dados da ocorrência em edição:", err);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const validation = validateOccurrenceDraft(formData);
    if (!validation.ok) {
      setFormError(validation.message || "Dados inválidos para a ocorrência.");
      return;
    }
    setSaving(true);
    setFormError("");
    setFormSuccess("");
    try {
      const payload = {
        title: String(formData.title || "").trim(),
        description: String(formData.description || "").trim(),
        type: formData.type,
        severity: formData.severity,
        status: formData.status,
        patrimony_id: formData.patrimony_id ? Number(formData.patrimony_id) : null,
        images: formData.images || [],
        attachments: formData.attachments || [],
      };
      // O número da ocorrência é atribuído pelo SERVIDOR (sequence do banco).
      // O 'OCR-' + Date.now() do navegador repetia no mesmo milissegundo, e com
      // o índice UNIQUE isso passaria a recusar um registro legítimo.
      const wasEditing = editingOccurrenceId !== null;
      const res = wasEditing
        ? await api.updateOccurrence(editingOccurrenceId!, payload)
        : await api.createOccurrence({ ...payload, reported_by_id: currentUser.id });
      if (!res.success) {
        setFormError(res.message || "Não foi possível salvar a ocorrência.");
        return;
      }
      closeForm();
      setFormSuccess(
        wasEditing
          ? `Ocorrência ${res.data?.occurrence_code || ""} atualizada com sucesso.`.replace("  ", " ")
          : "Ocorrência registrada com sucesso.",
      );
      await loadData();
    } catch (error: any) {
      console.error("Erro ao salvar ocorrência:", error);
      setFormError(error?.message || "Erro de conexão com o servidor.");
    } finally {
      setSaving(false);
    }
  };

  const getSeverityBadge = (severity: OccurrenceSeverity) => {
    switch (severity) {
      case "Crítica":
        return (
          <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-400 text-[10px] font-bold">
            CRÍTICA
          </span>
        );
      case "Alta":
        return (
          <span className="px-2 py-0.5 rounded-full bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-400 text-[10px] font-bold">
            ALTA
          </span>
        );
      case "Média":
        return (
          <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-400 text-[10px] font-bold">
            MÉDIA
          </span>
        );
      case "Baixa":
        return (
          <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-400 text-[10px] font-bold">
            BAIXA
          </span>
        );
      default:
        return null;
    }
  };

  const getStatusLabel = (status: OccurrenceStatus) => {
    switch (status) {
      case "ABERTA":
        return {
          text: "Aberta",
          color: "bg-blue-50 text-blue-600 border-blue-100",
        };
      case "EM_ANALISE":
        return {
          text: "Em Análise",
          color: "bg-amber-50 text-amber-600 border-amber-100",
        };
      case "RESOLVIDA":
        return {
          text: "Resolvida",
          color: "bg-emerald-50 text-emerald-600 border-emerald-100",
        };
      case "ARQUIVADA":
        return {
          text: "Arquivada",
          color: "bg-slate-50 text-slate-500 border-slate-100",
        };
      default:
        return {
          text: status,
          color: "bg-gray-50 text-gray-500 border-gray-100",
        };
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <ShieldAlert className="w-7 h-7 text-red-600" />
            Ocorrências e Incidentes
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Registro e acompanhamento de danos, perdas ou infrações no
            almoxarifado
          </p>
        </div>
        <button
          onClick={() => {
            closeForm();
            setFormSuccess("");
            setShowForm(true);
          }}
          className="flex items-center gap-2 px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-xl font-bold transition-all shadow-md shadow-red-500/20"
        >
          <Plus className="w-5 h-5" />
          Registrar Ocorrência
        </button>
      </div>

      {formSuccess && (
        <div
          role="status"
          className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 text-xs text-emerald-800 dark:text-emerald-300 font-bold flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {formSuccess}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm flex flex-wrap gap-4 items-center">
            <div className="flex-1 min-w-[200px] relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <input
                type="text"
                placeholder="Pesquisar por título, código ou patrimônio..."
                value={pageSearch}
                onChange={(e) => setPageSearch(e.target.value)}
                className="w-full pl-10 pr-4 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 text-sm outline-hidden"
              />
            </div>
          </div>

          <div className="space-y-3">
            {loading ? (
              Array.from({ length: 3 }).map((_, i) => (
                <div
                  key={i}
                  className="h-32 rounded-3xl bg-slate-100 dark:bg-slate-800 animate-pulse"
                />
              ))
            ) : filteredOccurrences.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 rounded-3xl border border-dashed border-slate-300 dark:border-slate-700 p-12 text-center text-slate-500">
                <FileText className="w-12 h-12 mx-auto mb-3 opacity-20" />
                {pageSearch.trim()
                  ? "Nenhuma ocorrência encontrada para a pesquisa."
                  : "Nenhuma ocorrência registrada no sistema."}
              </div>
            ) : (
              filteredOccurrences.map((o) => {
                const reporter = users.find((u) => u.id === o.reported_by_id);
                const patrimony = patrimonies.find(
                  (p) => p.id === o.patrimony_id,
                );
                const status = getStatusLabel(o.status);
                return (
                  <div
                    key={o.id}
                    className="group bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 hover:shadow-xl hover:shadow-red-500/5 transition-all"
                  >
                    <div className="flex items-start justify-between gap-4 mb-4">
                      <div className="flex items-start gap-4">
                        <div
                          className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${
                            o.severity === "Crítica"
                              ? "bg-red-50 text-red-600"
                              : "bg-amber-50 text-amber-600"
                          }`}
                        >
                          <AlertTriangle className="w-6 h-6" />
                        </div>
                        <div>
                          <div className="flex items-center gap-2 mb-1">
                            {getSeverityBadge(o.severity)}
                            <span className="text-[10px] text-slate-400 font-bold tracking-wider">
                              {o.occurrence_code}
                            </span>
                          </div>
                          <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                            {o.title}
                          </h4>
                          <p className="text-xs text-slate-500 mt-0.5 line-clamp-1">
                            {o.description}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-col items-end shrink-0">
                        <span className="text-[10px] text-slate-400 font-medium">
                          {new Date(o.created_at).toLocaleDateString("pt-BR")}
                        </span>
                        <div
                          className={`mt-2 px-2.5 py-1 rounded-lg text-[10px] font-black border ${status.color}`}
                        >
                          {status.text.toUpperCase()}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-4 pt-4 border-t border-slate-100 dark:border-slate-800">
                      <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                        <User className="w-3.5 h-3.5" />
                        <span>
                          Relatado por:{" "}
                          <span className="font-bold text-slate-700 dark:text-slate-300">
                            {reporter?.name || "Sistema"}
                          </span>
                        </span>
                      </div>
                      {patrimony && (
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                          <Tag className="w-3.5 h-3.5" />
                          <span>
                            Patrimônio:{" "}
                            <span className="font-bold text-slate-700 dark:text-slate-300">
                              {patrimony.patrimony_code}
                            </span>
                          </span>
                        </div>
                      )}
                      <div className="flex-1" />
                      <div className="flex gap-3">
                        <button
                          onClick={() => openDetails(o)}
                          className="text-xs font-bold text-blue-600 hover:text-blue-700"
                        >Ver Detalhes</button>
                        {canEditOccurrence(currentUser.role, o) && (
                          <button
                            type="button"
                            onClick={() => openEditOccurrence(o)}
                            className="text-xs font-bold text-amber-600 hover:text-amber-700"
                          >
                            Editar
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-4">
              Estatísticas do Mês
            </h3>
            <div className="space-y-6">
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-500">Tipos mais comuns</span>
                  <span className="font-bold">
                    {topOccurrenceType
                      ? `${topOccurrenceType.label} (${topOccurrenceType.percent}%)`
                      : "Sem registro no período"}
                  </span>
                </div>
                <div className="w-full h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-red-500"
                    style={{ width: `${topOccurrenceType?.percent ?? 0}%` }}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="p-3 rounded-2xl bg-blue-50 dark:bg-blue-900/20 text-center">
                  <p className="text-xl font-black text-blue-600">
                    {monthNewCount}
                  </p>
                  <p className="text-[10px] font-bold text-blue-400 uppercase">
                    {monthNewCount === 1 ? "Nova" : "Novas"}
                  </p>
                </div>
                <div className="p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-900/20 text-center">
                  <p className="text-xl font-black text-emerald-600">
                    {monthResolvedCount}
                  </p>
                  <p className="text-[10px] font-bold text-emerald-400 uppercase">
                    {monthResolvedCount === 1 ? "Resolvida" : "Resolvidas"}
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-red-600 rounded-3xl p-6 text-white shadow-lg shadow-red-500/20 overflow-hidden relative">
            <ShieldAlert className="absolute -bottom-4 -right-4 w-24 h-24 text-white/10" />
            <h3 className="text-sm font-bold mb-4">Protocolo de Segurança</h3>
            <p className="text-xs opacity-90 leading-relaxed font-medium">
              Toda ocorrência de perda ou dano deve ser relatada em até 24h
              conforme regimento interno do CEET.
            </p>
            <button className="mt-4 px-4 py-2 bg-white text-red-600 rounded-xl text-[10px] font-black uppercase tracking-wider">
              Ver Regulamento
            </button>
          </div>
        </div>
      </div>

      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-2xl">
            <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  {editingOccurrenceId ? "Editar Ocorrência" : "Relatar Nova Ocorrência"}
                  {editingOccurrenceId && (
                    <span className="px-2 py-0.5 rounded-lg bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 text-[10px] font-black uppercase">
                      Em edição
                    </span>
                  )}
                </h3>
                {editingOccurrenceId && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Registro {occurrences.find((o) => o.id === editingOccurrenceId)?.occurrence_code || ""} •
                    código, autor, data de criação, anexos e vínculos são preservados.
                  </p>
                )}
              </div>
              <button
                type="button"
                aria-label="Fechar formulário"
                onClick={closeForm}
                className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl"
              >
                <XCircle className="w-6 h-6 text-slate-400" />
              </button>
            </div>
            <form
              onSubmit={handleSubmit}
              className="p-6 space-y-4 overflow-y-auto max-h-[80vh]"
            >
              {formError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-xs font-bold text-red-700 dark:text-red-300">
                  {formError}
                </div>
              )}
              {editingOccurrenceId && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                  Evidências e anexos já registrados são preservados; você pode adicionar novos arquivos.
                </div>
              )}
              {/* Fotos e Anexos Section */}
              <div className="space-y-4">
                <div>
                  <label className="text-[10px] font-bold text-slate-400 uppercase block mb-2">
                    Evidências Fotográficas
                  </label>
                  <div className="flex flex-wrap gap-3">
                    {formData.images?.map((img) => (
                      <div
                        key={img}
                        className="group relative w-20 h-20 rounded-2xl overflow-hidden border border-slate-100 dark:border-slate-800"
                      >
                        <img src={img} className="w-full h-full object-cover" />
                        {!editingOccurrenceId && (
                          <button
                            type="button"
                            onClick={() => removeImage(img)}
                            className="absolute top-1 right-1 p-1 bg-red-600 text-white rounded-lg opacity-0 group-hover:opacity-100 transition-opacity"
                          >
                            <XCircle className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => imageInputRef.current?.click()}
                      className="w-20 h-20 rounded-2xl border-2 border-dashed border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center text-slate-400 hover:border-red-500 transition-all"
                    >
                      <Camera className="w-6 h-6" />
                      <span className="text-[10px] mt-1">Foto</span>
                    </button>
                    <input
                      type="file"
                      ref={imageInputRef}
                      className="hidden"
                      accept="image/*"
                      onChange={handleImageUpload}
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[10px] font-bold text-slate-400 uppercase block mb-2">
                    Anexos / Documentos
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {formData.attachments?.map((att) => (
                      <div
                        key={att.id}
                        className="flex items-center gap-2 p-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 text-[10px] text-slate-600 dark:text-slate-400"
                      >
                        <Paperclip className="w-3 h-3" />
                        <span className="truncate max-w-[120px]">
                          {att.name}
                        </span>
                        {!editingOccurrenceId && (
                          <button
                            type="button"
                            title="Remover anexo"
                            onClick={() => removeAttachment(att.id)}
                            className="text-red-600 hover:text-red-700 font-bold ml-1"
                          >
                            X
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => attachInputRef.current?.click()}
                      className="px-3 py-2 rounded-xl border-2 border-dashed border-slate-200 dark:border-slate-800 flex items-center gap-2 text-[10px] font-bold text-slate-400 hover:border-red-500 transition-all"
                    >
                      <Plus className="w-3 h-3" /> Adicionar Anexo
                    </button>
                    <input
                      type="file"
                      ref={attachInputRef}
                      className="hidden"
                      onChange={handleAttachmentUpload}
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase ml-1">
                  Título da Ocorrência
                </label>
                <input
                  aria-label="Título da Ocorrência"
                  required
                  value={formData.title}
                  onChange={(e) =>
                    setFormData({ ...formData, title: e.target.value })
                  }
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 text-sm outline-hidden focus:ring-2 focus:ring-red-500"
                  placeholder="Ex: Cadeira quebrada no Lab 1"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase ml-1">
                    Tipo
                  </label>
                  <select
                    aria-label="Tipo"
                    value={formData.type}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        type: e.target.value as OccurrenceType,
                      })
                    }
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 text-sm outline-hidden focus:ring-2 focus:ring-red-500"
                  >
                    <option value="Dano">Dano / Avaria</option>
                    <option value="Perda">Perda / Extravio</option>
                    <option value="Roubo">Roubo / Furto</option>
                    <option value="Infração">Infração de Regras</option>
                    <option value="Outro">Outro</option>
                    {String(formData.type) === "Evento" && (
                      <option value="Evento">Evento</option>
                    )}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase ml-1">
                    Gravidade
                  </label>
                  <select
                    aria-label="Gravidade"
                    value={formData.severity}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        severity: e.target.value as OccurrenceSeverity,
                      })
                    }
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 text-sm outline-hidden focus:ring-2 focus:ring-red-500"
                  >
                    <option value="Baixa">Baixa</option>
                    <option value="Média">Média</option>
                    <option value="Alta">Alta</option>
                    <option value="Crítica">Crítica</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase ml-1">
                    Status
                  </label>
                  <select
                    aria-label="Status"
                    value={formData.status}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        status: e.target.value as OccurrenceStatus,
                      })
                    }
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 text-sm outline-hidden focus:ring-2 focus:ring-red-500"
                  >
                    <option value="ABERTA">Aberta</option>
                    <option value="EM_ANALISE">Em Análise</option>
                    <option value="RESOLVIDA">Resolvida</option>
                    <option value="ARQUIVADA">Arquivada</option>
                  </select>
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase ml-1">
                  Patrimônio Relacionado (Opcional)
                </label>
                <select
                  aria-label="Patrimônio Relacionado"
                  value={formData.patrimony_id ?? ""}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      patrimony_id: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 text-sm outline-hidden focus:ring-2 focus:ring-red-500"
                >
                  <option value="">Nenhum patrimônio específico</option>
                  {patrimonies.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.patrimony_code} - {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase ml-1">
                  Relato Detalhado
                </label>
                <textarea
                  aria-label="Relato Detalhado"
                  required
                  value={formData.description}
                  onChange={(e) =>
                    setFormData({ ...formData, description: e.target.value })
                  }
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800 text-sm outline-hidden focus:ring-2 focus:ring-red-500 min-h-[120px]"
                  placeholder="Descreva como, quando e onde ocorreu o incidente..."
                />
              </div>
              <div className="pt-4 flex gap-3">
                <button
                  type="button"
                  onClick={closeForm}
                  className="flex-1 px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-800 text-sm font-bold hover:bg-slate-50"
                >
                  {editingOccurrenceId ? "Cancelar edição" : "Cancelar"}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 px-4 py-3 rounded-xl bg-red-600 text-white text-sm font-bold hover:bg-red-700 shadow-lg shadow-red-500/20 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {editingOccurrenceId ? "Salvar alterações" : "Registrar Ocorrência"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {(viewingOccurrence || detailError) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-2xl my-8">
            <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <FileText className="w-5 h-5 text-red-600" />
                Detalhes da Ocorrência
              </h3>
              <button
                onClick={closeDetails}
                className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl"
              >
                <XCircle className="w-6 h-6 text-slate-400" />
              </button>
            </div>

            {detailError && !viewingOccurrence && (
              <div className="p-8 text-center">
                <AlertTriangle className="w-10 h-10 mx-auto mb-3 text-red-500 opacity-70" />
                <p className="text-sm font-bold text-red-600 dark:text-red-400">
                  {detailError}
                </p>
                <button
                  onClick={closeDetails}
                  className="mt-6 px-5 py-2.5 rounded-xl bg-red-600 text-white text-sm font-bold hover:bg-red-700"
                >
                  Fechar
                </button>
              </div>
            )}

            {viewingOccurrence &&
              (() => {
                const o = viewingOccurrence;
                const reporter = users.find((u) => u.id === o.reported_by_id);
                const patrimony = patrimonies.find(
                  (p) => p.id === o.patrimony_id,
                );
                const status = getStatusLabel(o.status);
                return (
                  <div className="p-6 space-y-5 overflow-y-auto max-h-[75vh]">
                    {detailLoading && (
                      <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                        <span className="inline-block w-3 h-3 rounded-full border-2 border-slate-300 border-t-slate-500 animate-spin" />
                        Atualizando dados pelo servidor...
                      </div>
                    )}
                    {detailError && (
                      <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs font-bold text-amber-700 dark:text-amber-300">
                        {detailError}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      {getSeverityBadge(o.severity)}
                      <span
                        className={`px-2.5 py-1 rounded-lg text-[10px] font-black border ${status.color}`}
                      >
                        {status.text.toUpperCase()}
                      </span>
                      <span className="text-[10px] text-slate-400 font-bold tracking-wider px-2 py-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                        {o.occurrence_code}
                      </span>
                    </div>

                    <div>
                      <h4 className="text-xl font-bold text-slate-900 dark:text-white">
                        {o.title}
                      </h4>
                      <div className="flex flex-wrap items-center gap-2 mt-2">
                        <span className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-500">
                          {o.type}
                        </span>
                        {patrimony && (
                          <span className="px-2 py-1 rounded-lg bg-blue-50 dark:bg-blue-900/30 border border-blue-100 dark:border-blue-800 text-[10px] font-bold text-blue-600 dark:text-blue-300">
                            {patrimony.patrimony_code} - {patrimony.name}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="text-[10px] font-bold text-slate-400 uppercase block">
                          Relatado por
                        </label>
                        <p className="text-sm font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 mt-1">
                          <User className="w-4 h-4 text-slate-400" />{" "}
                          {reporter?.name || `Usuário #${o.reported_by_id}`}
                        </p>
                      </div>
                      <div>
                        <label className="text-[10px] font-bold text-slate-400 uppercase block">
                          Data do registro
                        </label>
                        <p className="text-sm font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 mt-1">
                          <Calendar className="w-4 h-4 text-slate-400" />
                          {new Date(o.created_at).toLocaleString("pt-BR")}
                        </p>
                      </div>
                    </div>

                    <div>
                      <label className="text-[10px] font-bold text-slate-400 uppercase block mb-1.5">
                        Relato detalhado
                      </label>
                      <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-300 whitespace-pre-wrap min-h-[80px]">
                        {o.description || "Sem descrição detalhada."}
                      </div>
                    </div>

                    {o.updated_at && (
                      <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                        <History className="w-3.5 h-3.5" />
                        Última atualização:{" "}
                        {new Date(o.updated_at).toLocaleString("pt-BR")}
                      </div>
                    )}

                    {o.images && o.images.length > 0 && (
                      <div>
                        <label className="text-[10px] font-bold text-slate-400 uppercase block mb-2">
                          Evidências fotográficas
                        </label>
                        <div className="flex flex-wrap gap-3">
                          {o.images.map((img, i) => (
                            <div
                              key={i}
                              className="w-24 h-24 rounded-2xl overflow-hidden border border-slate-100 dark:border-slate-700"
                            >
                              <img
                                src={img}
                                alt=""
                                className="w-full h-full object-cover"
                              />
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {o.attachments && o.attachments.length > 0 && (
                      <div>
                        <label className="text-[10px] font-bold text-slate-400 uppercase block mb-2">
                          Anexos / Documentos
                        </label>
                        <div className="flex flex-wrap gap-2">
                          {o.attachments.map((att) => (
                            <a
                              key={att.id}
                              href={att.url}
                              target="_blank"
                              rel="noreferrer"
                              className="flex items-center gap-2 p-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 text-[10px] text-slate-600 dark:text-slate-400 hover:text-blue-600"
                            >
                              <Paperclip className="w-3 h-3" />
                              <span className="truncate max-w-[200px]">
                                {att.name}
                              </span>
                            </a>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex gap-3">
                      <button
                        type="button"
                        onClick={closeDetails}
                        className="flex-1 px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-800 text-sm font-bold hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        Fechar
                      </button>
                    </div>
                  </div>
                );
              })()}
          </div>
        </div>
      )}
    </div>
  );
};
