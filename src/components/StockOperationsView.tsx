/**
 * Sistema de Estoque de Enfermagem CEET
 * Telas TEL-008 e TEL-009 - Controle de Entradas e Saídas de Estoque com FEFO/FIFO e Proteção de Saldo Negativo
 * (RF-005 / RF-006 / RN-005 a RN-008 / RN-013 a RN-016)
 */

import React, { useState, useEffect } from "react";
import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  FileSpreadsheet,
  PackageMinus,
  PackagePlus,
  Pencil,
  Plus,
  Trash2,
  Truck,
} from "lucide-react";
import {
  Product,
  Supplier,
  StockEntryItem,
  StockEntry,
  StockOutputItem,
  User,
  Batch,
  InstitutionalLocation as AppLocation,
} from "../types";
import {
  businessDay,
  formatEntryDate,
  normalizeStockEntryItems,
  sortStockEntriesByReceivedAt,
} from "../../shared/stockRules";
import { api } from "../services/api";

interface StockOperationsViewProps {
  currentUser: User;
  initialMode?: "entry" | "output";
  onNavigateTab?: (tab: string, filter?: string) => void;
}

export const StockOperationsView: React.FC<StockOperationsViewProps> = ({
  currentUser,
  initialMode = "entry",
}) => {
  const [activeTab, setActiveTab] = useState<"entry" | "output">(initialMode);
  const [products, setProducts] = useState<Product[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [appLocations, setAppLocations] = useState<AppLocation[]>([]);
  const [loading, setLoading] = useState(true);
  const [fifoMode, setFifoMode] = useState(false);

  // Estados de ENTRADA (TEL-008 / RF-005)
  const [supplierId, setSupplierId] = useState<number>(1);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [entryItems, setEntryItems] = useState<StockEntryItem[]>([]);
  const [stockEntries, setStockEntries] = useState<StockEntry[]>([]);
  const [entriesPage, setEntriesPage] = useState(1);
  const [entriesPageSize, setEntriesPageSize] = useState(20);
  const [editingEntryId, setEditingEntryId] = useState<number | null>(null);
  const [editingEntryItemIndex, setEditingEntryItemIndex] = useState<number | null>(null);
  const [entryProductId, setEntryProductId] = useState<number>(1);
  const [entryQty, setEntryQty] = useState<number>(10);
  const [entryBatch, setEntryBatch] = useState("");
  const [entryMfgDate, setEntryMfgDate] = useState(
    new Date().toISOString().split("T")[0],
  );
  const [entryExpDate, setEntryExpDate] = useState("");
  const [entryUnitPrice, setEntryUnitPrice] = useState(0);
  const [entryLocationId, setEntryLocationId] = useState<number>(0);
  const [sourceLocationId, setSourceLocationId] = useState<number>(0);
  const [entryObs, setEntryObs] = useState("");

  // Estados de SAÍDA (TEL-009 / RF-006)
  const [destLocationId, setDestLocationId] = useState<number>(1);
  const [outputReason, setOutputReason] = useState(
    "Consumo em reserva de laboratório",
  );
  const [outputItems, setOutputItems] = useState<StockOutputItem[]>([]);
  const [outputProductId, setOutputProductId] = useState<number>(1);
  const [outputQty, setOutputQty] = useState<number>(5);
  const [selectedBatchNumber, setSelectedBatchNumber] = useState<string>(""); // Opção FEFO ou lote específico

  const [formError, setFormError] = useState("");
  const [formSuccess, setFormSuccess] = useState("");
  const [saving, setSaving] = useState(false);

  const sortedEntries = sortStockEntriesByReceivedAt(stockEntries);
  const entriesTotal = sortedEntries.length;
  const totalPages = Math.max(1, Math.ceil(entriesTotal / entriesPageSize));
  const safePage = Math.min(entriesPage, totalPages);
  const pageStart = (safePage - 1) * entriesPageSize;
  const pageItems = sortedEntries.slice(pageStart, pageStart + entriesPageSize);
  const pageFrom = entriesTotal === 0 ? 0 : pageStart + 1;
  const pageTo = pageStart + pageItems.length;
  const activeEditingItemIndex =
    editingEntryItemIndex !== null && entryItems[editingEntryItemIndex]
      ? editingEntryItemIndex
      : null;

  useEffect(() => {
    if (editingEntryItemIndex !== null && activeEditingItemIndex === null) {
      setEditingEntryItemIndex(null);
    }
  }, [editingEntryItemIndex, activeEditingItemIndex]);

  const loadData = async () => {
    setLoading(true);
    try {
      const [prods, sups, locs, config, entries] = await Promise.all([
        api.getProducts(),
        api.getSuppliers(),
        api.getLocations(),
        api.getSettings(),
        api.getStockEntries(),
      ]);
      setFifoMode(!!config.fifo_mode);
      setProducts(prods);
      setSuppliers(sups);
      setAppLocations(locs);
      setStockEntries(entries);
      setEntriesPage(1);

      if (prods.length > 0) {
        setEntryProductId(prods[0].id);
        setOutputProductId(prods[0].id);
      }
      if (sups.length > 0) {
        setSupplierId(sups[0].id);
      }
      if (locs.length > 0) {
        setDestLocationId(locs[0].id);
      }
    } catch (err) {
      console.error("Erro ao carregar dados para movimentação CEET:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    setActiveTab(initialMode);
  }, [initialMode]);

  const resetEntryItemForm = () => {
    setEntryProductId(products[0]?.id || 1);
    setEntryQty(10);
    setEntryBatch("");
    setEntryMfgDate(new Date().toISOString().split("T")[0]);
    setEntryExpDate("");
    setEntryUnitPrice(0);
    setEntryLocationId(0);
  };

  // ADICIONAR/ATUALIZAR ITEM NA LISTA DE ENTRADA
  const handleAddEntryItem = () => {
    setFormError("");
    if (!Number.isSafeInteger(entryQty) || entryQty <= 0) {
      setFormError("A quantidade da entrada deve ser maior que zero (RN-006).");
      return;
    }
    const prod = products.find((p) => p.id === entryProductId);
    if (!prod) return;

    if (entryMfgDate && entryExpDate && new Date(entryExpDate) < new Date(entryMfgDate)) {
      setFormError("A data de validade não pode ser anterior à data de fabricação (RN-014).");
      return;
    }

    const newItem: StockEntryItem = {
      product_id: prod.id,
      product_name: prod.name,
      product_code: prod.code,
      // Lote em branco = o SERVIDOR gera. O antigo `L-${Date.now()}` repetia no
      // mesmo milissegundo, e com o índice UNIQUE (product_id, batch_number) isso
      // passaria a recusar uma entrada legítima do MESMO produto.
      batch_number: entryBatch.trim(),
      manufacturing_date: entryMfgDate,
      expiration_date: entryExpDate,
      quantity: entryQty,
      unit_price: entryUnitPrice,
      location_id: entryLocationId || undefined,
    };

    if (activeEditingItemIndex !== null) {
      setEntryItems((prev) =>
        prev.map((it, i) => (i === activeEditingItemIndex ? { ...it, ...newItem } : it)),
      );
      setEditingEntryItemIndex(null);
      setFormSuccess("Material atualizado na lista. Revise e salve a entrada para aplicar.");

    } else {
      setEditingEntryItemIndex(null);
      setEntryItems((prev) => [...prev, newItem]);
    }
    resetEntryItemForm();

  };

  const handleEditEntryItem = (index: number) => {
    const item = entryItems[index];
    if (!item) {
      setEditingEntryItemIndex(null);
      return;
    }

    setFormError("");
    setEditingEntryItemIndex(index);
    setEntryProductId(item.product_id);
    setEntryQty(Number(item.quantity));
    setEntryBatch(item.batch_number || "");
    setEntryMfgDate(item.manufacturing_date || "");
    setEntryExpDate(item.expiration_date || "");
    setEntryUnitPrice(Number(item.unit_price ?? item.unit_cost ?? 0));
    setEntryLocationId(item.location_id ? Number(item.location_id) : 0);
    requestAnimationFrame(() => {
      document.getElementById("stock-entry-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const handleCancelEntryItemEdit = () => {
    setEditingEntryItemIndex(null);
    resetEntryItemForm();
    setFormError("");
  };

  // ADICIONAR ITEM À LISTA DE SAÍDA (Com validação RN-005 - Nunca Negativo)
  const handleAddOutputItem = () => {
    setFormError("");
    if (!Number.isSafeInteger(outputQty) || outputQty <= 0) {
      setFormError("A quantidade da saída deve ser maior que zero (RN-007).");
      return;
    }
    const prod = products.find((p) => p.id === outputProductId);
    if (!prod) return;

    // Calcular quanto já foi adicionado deste produto na lista atual
    const alreadyAdded = outputItems
      .filter((i) => i.product_id === prod.id)
      .reduce((acc, i) => acc + i.quantity, 0);

    const totalRequested = alreadyAdded + outputQty;

    // REGRA DE NEGÓCIO CRÍTICA RN-005: Estoque Nunca Negativo
    if (totalRequested > prod.current_stock) {
      setFormError(
        `Estoque insuficiente (RN-005)! Saldo disponível de [${prod.code}] é ${prod.current_stock} un. Você está tentando retirar ${totalRequested} un.`,
      );
      return;
    }

    const newItem: StockOutputItem = {
      product_id: prod.id,
      product_name: prod.name,
      product_code: prod.code,
      batch_number: selectedBatchNumber || undefined,
      source_location_id: sourceLocationId || undefined,
      quantity: outputQty,
    };

    setOutputItems([...outputItems, newItem]);
    setOutputQty(1);
    setSelectedBatchNumber("");
  };

  const handleEditEntry = (entry: StockEntry) => {
    setActiveTab("entry");
    setEditingEntryId(entry.id);
    setEditingEntryItemIndex(null);
    setSupplierId(entry.supplier_id);
    setInvoiceNumber(entry.invoice_number || "");
    setEntryObs(entry.observations || "");
    setEntryItems(normalizeStockEntryItems(entry.items, products));

    resetEntryItemForm();
    setFormError("");
    setFormSuccess(`Editando a entrada #${entry.id}. Revise os dados e salve a correção.`);
    requestAnimationFrame(() => {
      document.getElementById("stock-entry-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const handleCancelEntryEdit = () => {
    setEditingEntryId(null);
    setEditingEntryItemIndex(null);
    setEntryItems([]);
    setSupplierId(suppliers[0]?.id || 0);
    resetEntryItemForm();
    setInvoiceNumber("");
    setEntryObs("");
    setFormError("");
    setFormSuccess("Edição cancelada. Nenhuma alteração foi aplicada.");
  };

  // SUBMETER ENTRADA AO SERVIDOR (RF-005 / RN-008)
  const handleSubmitEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    setFormSuccess("");

    if (activeEditingItemIndex !== null) {
      setFormError("Conclua ou cancele a edição do material antes de salvar a entrada.");
      return;
    }

    if (entryItems.length === 0) {
      setFormError(
        "Adicione ao menos um item de material à entrada de estoque.",
      );
      return;
    }

    // Um duplo clique criaria duas entradas e dobraria o saldo do material.
    if (saving) return;
    setSaving(true);

    try {
      const wasEditing = editingEntryId !== null;
      const payload = {
        supplier_id: supplierId,
        invoice_number: invoiceNumber || "S/N",
        observations: entryObs,
        items: entryItems,
      };
      const res = editingEntryId
        ? await api.updateStockEntry(editingEntryId, payload)
        : await api.createStockEntry(payload);

      if (!res.success) {
        setFormError(res.message || "Erro ao registrar entrada.");
        return;
      }

      setFormSuccess(
        editingEntryId
          ? `Entrada #${editingEntryId} corrigida. Saldos, lotes e histórico foram atualizados.`
          : `Entrada registrada com sucesso! ${entryItems.length} material(is) abastecido(s).`,
      );
      setEditingEntryId(null);
      setEditingEntryItemIndex(null);
      setEntryItems([]);
      setInvoiceNumber("");
      setEntryObs("");
      await loadData();
      if (wasEditing) {
        requestAnimationFrame(() => {
          document.getElementById("stock-entries-list")?.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      }
    } catch (err) {
      setFormError("Falha de conexão ao processar entrada.");
    } finally {
      setSaving(false);
    }
  };

  // SUBMETER SAÍDA AO SERVIDOR (RF-006 / RN-005 / RN-016 FEFO)
  const handleSubmitOutput = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    setFormSuccess("");

    if (outputItems.length === 0) {
      setFormError(
        "Adicione ao menos um item de material para registrar a saída.",
      );
      return;
    }

    // Um duplo clique geraria duas saídas e baixaria o estoque duas vezes.
    if (saving) return;
    setSaving(true);

    try {
      const destLocation = appLocations.find((l) => l.id === destLocationId);
      const res = await api.createStockOutput({
        destination_sector: destLocation?.name || "Setor Não Identificado",
        reason: outputReason,
        items: outputItems,
      });

      if (!res.success) {
        setFormError(
          res.message ||
            "A operação foi cancelada pelo servidor por violação da regra RN-005 (Estoque Nunca Negativo).",
        );
        return;
      }

      setFormSuccess(
        `✅ Saída de estoque concluída com sucesso (${outputItems.length} materiais enviados para ${destLocation?.name})!`,
      );
      setOutputItems([]);
      await loadData();
    } catch (err) {
      setFormError("Não foi possível registrar a saída.");
    } finally {
      setSaving(false);
    }
  };

  const selectedProdForOutput = products.find((p) => p.id === outputProductId);

  return (
    <div className="space-y-6">
      {/* CABEÇALHO DA TELA */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
            <span>Enfermagem CEET</span>
            <span>&bull;</span>
            <span className="text-blue-600 dark:text-blue-400">
              TEL-008 e TEL-009
            </span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white mt-1">
            Movimentação Operacional de Estoque
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Realize entradas com notas fiscais, controle de lotes e saídas para
            reservas de laboratório com regra FEFO/FIFO.
          </p>
        </div>

        {/* ABAS DE ALTERNÂNCIA ENTRADA / SAÍDA */}
        <div className="inline-flex rounded-2xl bg-slate-200/70 dark:bg-slate-800 p-1">
          <button
            onClick={() => {
              setActiveTab("entry");
              setFormError("");
              setFormSuccess("");
            }}
            className={`flex items-center gap-2 px-5 py-2 rounded-xl text-xs font-bold transition-all ${
              activeTab === "entry"
                ? "bg-blue-600 text-white shadow-md shadow-blue-500/20"
                : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
            }`}
          >
            <PackagePlus className="w-4 h-4" />
            <span>Entrada de Estoque (TEL-008)</span>
          </button>
          <button
            onClick={() => {
              setActiveTab("output");
              setFormError("");
              setFormSuccess("");
            }}
            className={`flex items-center gap-2 px-5 py-2 rounded-xl text-xs font-bold transition-all ${
              activeTab === "output"
                ? "bg-blue-600 text-white shadow-md shadow-blue-500/20"
                : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
            }`}
          >
            <PackageMinus className="w-4 h-4" />
            <span>Saída de Aulas / Consumo (TEL-009)</span>
          </button>
        </div>
      </div>

      {formError && (
        <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 flex items-center gap-3 text-xs text-red-700 dark:text-red-300 font-semibold">
          <AlertCircle className="w-5 h-5 shrink-0 text-red-500" />
          <span>{formError}</span>
        </div>
      )}

      {formSuccess && (
        <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 flex items-center gap-3 text-xs text-emerald-800 dark:text-emerald-300 font-bold">
          <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-500" />
          <span>{formSuccess}</span>
        </div>
      )}

      {/* TELA DE ENTRADA (TEL-008) */}
      {activeTab === "entry" ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Coluna da Esquerda: Formulário de adição de item (2 colunas) */}
          <div id="stock-entry-form" className="lg:col-span-2 bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-xs">
            <h3 className="text-base font-bold text-slate-900 dark:text-white mb-1 flex items-center gap-2">
              <PackagePlus className="w-5 h-5 text-blue-600" />
              <span>
                {editingEntryId
                  ? `Corrigir Entrada #${editingEntryId}`
                  : "Dados do Recebimento • Entrada no Estoque (RF-005)"}
              </span>
            </h3>
            <p className="text-xs text-slate-500 mb-5">
              Selecione o fornecedor, informe o número do documento/NF e
              adicione os lotes de recebimento. Entradas anteriores podem ser corrigidas com rastreabilidade.
            </p>
            {editingEntryId && (
              <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                A correção será registrada no histórico. Se um lote já tiver sido consumido, o sistema bloqueará alterações que possam comprometer a rastreabilidade ou deixar o saldo negativo.
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Fornecedor *
                </label>
                <select
                  value={supplierId}
                  onChange={(e) => setSupplierId(Number(e.target.value))}
                  className="w-full px-3 py-2.5 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold"
                >
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.trade_name} ({s.cnpj})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Nota Fiscal / Nº Fatura *
                </label>
                <input
                  type="text"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  placeholder="Ex: NF-e 45892 / CEET-2026"
                  className="w-full px-3 py-2.5 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className={`p-4 rounded-2xl border space-y-4 ${activeEditingItemIndex !== null ? "bg-amber-50/60 dark:bg-amber-950/20 border-amber-300 dark:border-amber-800" : "bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700/80"}`}>
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  {activeEditingItemIndex !== null ? `Editando material #${activeEditingItemIndex + 1} da fatura` : "Adicionar Material à Fatura (RN-015 Lotes & RN-014 Validade)"}
                </h4>
                {activeEditingItemIndex !== null && (

                  <span className="text-[10px] font-bold px-2 py-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">Edição individual</span>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Selecione o Material de Enfermagem *
                </label>
                <select
                  value={entryProductId}
                  onChange={(e) => setEntryProductId(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-semibold"
                >
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      [{p.code}] {p.name} (Saldo atual: {p.current_stock}{" "}
                      {p.unit_abbreviation})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Quantidade *
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={entryQty}
                    onChange={(e) => setEntryQty(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-bold"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Nº do Lote (RN-015)
                  </label>
                  <input
                    type="text"
                    value={entryBatch}
                    onChange={(e) => setEntryBatch(e.target.value)}
                    placeholder="L2026-X"
                    className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white uppercase"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Fabricação (RN-014)
                  </label>
                  <input
                    type="date"
                    value={entryMfgDate}
                    onChange={(e) => setEntryMfgDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Validade (RN-014) *
                  </label>
                  <input
                    type="date"
                    value={entryExpDate}
                    onChange={(e) => setEntryExpDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-semibold"
                  />
                </div>
              </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                  Local de armazenamento
                  <select
                    value={entryLocationId}
                    onChange={(e) => setEntryLocationId(Number(e.target.value))}
                    className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                  >
                    <option value={0}>Local padrão do material</option>
                    {appLocations.map((l) => (
                      <option key={l.id} value={l.id}>{l.name}</option>
                    ))}
                  </select>
                </label>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                  Custo unitário (R$)
                  <input type="number" min="0" step="0.01" value={entryUnitPrice} onChange={(e) => setEntryUnitPrice(Number(e.target.value))} className="w-full mt-1 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 bg-white dark:bg-slate-800 text-slate-900 dark:text-white" />
                </label>
                <div className="flex gap-2 justify-end">
                  {activeEditingItemIndex !== null && (
                    <button type="button" onClick={handleCancelEntryItemEdit} className="px-4 py-2 rounded-xl text-xs font-bold border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300">Cancelar edição</button>
                  )}
                  <button type="button" onClick={handleAddEntryItem} className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold text-white shadow-sm ${activeEditingItemIndex !== null ? "bg-amber-600 hover:bg-amber-700" : "bg-blue-600 hover:bg-blue-700"}`}>
                    <Plus className="w-4 h-4" />
                    <span>{activeEditingItemIndex !== null ? "Atualizar Material" : "Adicionar à Lista de Entrada"}</span>

                  </button>
                </div>
              </div>
            </div>

            <div className="mt-4">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Observações Operacionais
              </label>
              <textarea
                rows={2}
                value={entryObs}
                onChange={(e) => setEntryObs(e.target.value)}
                placeholder="Ex: Entrega conferida no laboratório pelo Setor de Estoque..."
                className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
              />
            </div>

            <div id="stock-entries-list" className="mt-6 border-t border-slate-200 dark:border-slate-800 pt-5">
              <div className="flex items-center justify-between gap-3 mb-3">
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">Entradas já registradas</h4>
              <span className="text-[11px] text-slate-500">{entriesTotal} registro(s) no total</span>
              </div>
              {entriesTotal === 0 ? (
                <p className="text-xs text-slate-500">Nenhuma entrada registrada.</p>
              ) : (
                <>
                  <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                    {pageItems.map((entry) => (
                      <div key={entry.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 p-3">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-900 dark:text-white">NF {entry.invoice_number} • Entrada #{entry.id}</p>
                          <p className="text-[11px] text-slate-500">{entry.supplier_name || suppliers.find((s) => s.id === entry.supplier_id)?.trade_name || "Fornecedor"} • {formatEntryDate(entry.received_at)} • {normalizeStockEntryItems(entry.items).length} item(ns)</p>
                        </div>
                        <button type="button" onClick={() => handleEditEntry(entry)} disabled={saving} className="shrink-0 rounded-lg px-3 py-2 text-[11px] font-bold bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-950/40 dark:text-blue-300">Editar Entrada</button>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span>Mostrando {pageFrom}-{pageTo} de {entriesTotal} entrada(s)</span>
                    <div className="flex items-center gap-2 flex-wrap">
                      <label className="flex items-center gap-1">
                        <span>Por página:</span>
                        <select
                          value={entriesPageSize >= 999999 ? "all" : String(entriesPageSize)}
                          onChange={(e) => { const v = e.target.value; setEntriesPageSize(v === "all" ? 999999 : Number(v)); setEntriesPage(1); }}
                          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] text-slate-700 dark:text-slate-200"
                        >
                          {[10, 20, 50, 100].map((n) => (
                            <option key={n} value={n}>{n}</option>
                          ))}
                          <option value="all">Todos</option>
                        </select>
                      </label>
                      <button type="button" onClick={() => setEntriesPage(1)} disabled={safePage <= 1} className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40">«</button>
                      <button type="button" onClick={() => setEntriesPage((p) => Math.max(1, p - 1))} disabled={safePage <= 1} className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40">Anterior</button>
                      <span className="px-1">Página {safePage} de {totalPages}</span>
                      <button type="button" onClick={() => setEntriesPage((p) => Math.min(totalPages, p + 1))} disabled={safePage >= totalPages} className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40">Próxima</button>
                      <button type="button" onClick={() => setEntriesPage(totalPages)} disabled={safePage >= totalPages} className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40">»</button>
                    </div>
                  </div>
                </>
              )}

            </div>
          </div>

          {/* Coluna da Direita: Lista de Itens Prontos para Gravar */}
          <div className="bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-1">
                Itens na Fatura ({entryItems.length})
              </h3>
              <p className="text-xs text-slate-500 mb-4">
                Confira os produtos antes de confirmar a gravação do saldo.
              </p>

              {entryItems.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400 border-2 border-dashed border-slate-200 dark:border-slate-800 rounded-2xl">
                  Nenhum material adicionado ainda.
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {entryItems.map((item, idx) => {
                    const product = products.find((p) => p.id === item.product_id);
                    const isEditing = activeEditingItemIndex === idx;

                    return (
                      <div
                        key={`${item.product_id}-${item.batch_number || "sem-lote"}-${idx}`}
                        className={`p-3 rounded-xl border flex items-center gap-3 ${isEditing ? "border-amber-400 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-700 ring-1 ring-amber-300" : "border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40"}`}
                      >
                        <div className="w-10 h-10 rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 shrink-0">
                          {product?.image ? (
                            <img src={product.image} className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full bg-slate-100 dark:bg-slate-700 flex items-center justify-center text-slate-300">
                              <Plus className="w-4 h-4" />
                            </div>
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-bold text-slate-900 dark:text-white truncate">[{item.product_code || product?.code || "SEM CÓDIGO"}] {item.product_name || product?.name || "Material sem identificação"}</p>

                          <p className="text-[11px] text-slate-500">Lote: {item.batch_number || "automático"} &bull; Validade: {item.expiration_date || "?"} &bull; Qtd: {item.quantity}</p>
                          {isEditing && <p className="text-[10px] font-bold text-amber-700 dark:text-amber-300 mt-0.5">Editando este material</p>}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-xs font-bold text-blue-600 dark:text-blue-400">+{item.quantity} un</span>
                          <button type="button" aria-label={`Editar material ${item.product_name || product?.name || item.product_code || product?.code || idx + 1}`} onClick={() => handleEditEntryItem(idx)} disabled={saving} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/40 dark:text-blue-300 disabled:opacity-50">

                            <Pencil className="w-3.5 h-3.5" /><span>Editar</span>
                          </button>
                          <button type="button" aria-label={`Excluir material ${item.product_name || product?.name || item.product_code || product?.code || idx + 1}`} onClick={() => { setEntryItems((prev) => prev.filter((_, i) => i !== idx)); if (activeEditingItemIndex === idx) handleCancelEntryItemEdit(); else if (activeEditingItemIndex !== null && idx < activeEditingItemIndex) setEditingEntryItemIndex(activeEditingItemIndex - 1); }} disabled={saving} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-red-600 bg-red-50 hover:bg-red-100 dark:bg-red-950/30 dark:text-red-300 disabled:opacity-50">

                            <Trash2 className="w-3.5 h-3.5" /><span>Excluir</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 mt-4">
              <button
                type="button"
                onClick={handleSubmitEntry}
                disabled={entryItems.length === 0 || saving}
                className="w-full py-3 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 dark:disabled:bg-slate-800 text-white shadow-md shadow-emerald-500/20 transition-all disabled:cursor-not-allowed"
              >
                {editingEntryId ? "Salvar Correções da Entrada" : "Confirmar Entrada de Estoque (RF-005)"}
              </button>
              {editingEntryId && (
                <button
                  type="button"
                  onClick={handleCancelEntryEdit}
                  disabled={saving}
                  className="w-full mt-2 py-2 rounded-xl text-xs font-bold border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                >
                  Cancelar Edição
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* TELA DE SAÍDA / CONSUMO EM RESERVA DE LABORATÓRIO (TEL-009 / RF-006 / RN-016 FEFO) */
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Coluna da Esquerda: Formulário de Saída */}
          <div className="lg:col-span-2 bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-xs">
            <h3 className="text-base font-bold text-slate-900 dark:text-white mb-1 flex items-center gap-2">
              <PackageMinus className="w-5 h-5 text-amber-600" />
              <span>Saída para Reserva de Laboratório (RF-006)</span>
            </h3>
            <p className="text-xs text-slate-500 mb-5">
              Toda saída consome prioritariamente o lote com vencimento mais
              próximo segundo a regra FEFO/FIFO (RN-016).
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Setor / Laboratório de Destino *
                </label>
                <select
                  value={destLocationId}
                  onChange={(e) => setDestLocationId(Number(e.target.value))}
                  className="w-full px-3 py-2.5 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold"
                >
                  {appLocations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Finalidade / Disciplina *
                </label>
                <input
                  type="text"
                  value={outputReason}
                  onChange={(e) => setOutputReason(e.target.value)}
                  placeholder="Ex: Aula de Punção Venosa / Curativos"
                  className="w-full px-3 py-2.5 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-amber-50/40 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/40 space-y-4">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                  Selecionar Material para Saída (RN-005: Estoque Nunca
                  Negativo)
                </h4>
                <span className="text-[11px] font-bold text-slate-500">
                  Regra ativa:{" "}
                  <strong className="text-blue-600">
                    {fifoMode
                      ? "FIFO (ordem de entrada)"
                      : "FEFO (validade mais próxima)"}
                  </strong>
                </span>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Material de Enfermagem *
                </label>
                <select
                  value={outputProductId}
                  onChange={(e) => setOutputProductId(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-semibold"
                >
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      [{p.code}] {p.name} (Disponível: {p.current_stock}{" "}
                      {p.unit_abbreviation})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Quantidade Solicitada *
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={selectedProdForOutput?.current_stock || 1000}
                    value={outputQty}
                    onChange={(e) => setOutputQty(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-bold"
                  />
                </div>

                <label className="block text-xs font-bold">
                  Retirar de qual local?
                  <select
                    value={sourceLocationId}
                    onChange={(e) => {
                      setSourceLocationId(Number(e.target.value));
                      setSelectedBatchNumber("");
                    }}
                    className="w-full rounded-xl border p-2 dark:bg-slate-900"
                  >
                    <option value={0}>Todos os locais disponíveis</option>
                    {appLocations.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Lote Específico (Opcional - Padrão é FEFO)
                  </label>
                  <select
                    value={selectedBatchNumber}
                    onChange={(e) => setSelectedBatchNumber(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
                  >
                    <option value="">
                      Consumir automaticamente ({fifoMode ? "FIFO" : "FEFO"})
                    </option>
                    {selectedProdForOutput?.batches
                      ?.filter(
                        (b) =>
                          b.quantity > 0 &&
                          (!sourceLocationId ||
                            Number(b.location_id) === sourceLocationId) &&
                          (selectedProdForOutput.simulation_only ||
                            !b.expiration_date ||
                            b.expiration_date >= businessDay()),
                      )
                      .map((b) => (
                        <option key={b.id} value={b.batch_number}>
                          Lote {b.batch_number} / local{" "}
                          {b.location_id || "padrão"} (Validade:{" "}
                          {b.expiration_date || "sem validade"} &bull; Saldo:{" "}
                          {b.quantity})
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div className="flex justify-between items-center pt-2">
                <span className="text-xs text-slate-500">
                  Saldo após essa retirada:{" "}
                  <strong className="text-slate-900 dark:text-white">
                    {selectedProdForOutput
                      ? Math.max(
                          0,
                          selectedProdForOutput.current_stock - outputQty,
                        )
                      : 0}{" "}
                    {selectedProdForOutput?.unit_abbreviation}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={handleAddOutputItem}
                  className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-sm"
                >
                  <Plus className="w-4 h-4" />
                  <span>Adicionar à Saída</span>
                </button>
              </div>
            </div>
          </div>

          {/* Coluna da Direita: Lista de Materiais para Saída */}
          <div className="bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-1">
                Materiais da Aula / Consumo ({outputItems.length})
              </h3>
              <p className="text-xs text-slate-500 mb-4">
                Verifique os itens e o laboratório antes de confirmar a baixa.
              </p>

              {outputItems.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400 border-2 border-dashed border-slate-200 dark:border-slate-800 rounded-2xl">
                  Nenhum material adicionado ainda.
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {outputItems.map((item, idx) => {
                    const product = products.find(
                      (p) => p.id === item.product_id,
                    );
                    return (
                      <div
                        key={idx}
                        className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 flex items-center gap-3"
                      >
                        <div className="w-10 h-10 rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 shrink-0">
                          {product?.image ? (
                            <img
                              src={product.image}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full bg-slate-100 dark:bg-slate-700 flex items-center justify-center text-slate-300">
                              <Plus className="w-4 h-4" />
                            </div>
                          )}
                        </div>
                        <div className="flex-1">
                          <p className="text-xs font-bold text-slate-900 dark:text-white">
                            [{item.product_code}] {item.product_name}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            Política: {item.batch_number}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-amber-600 dark:text-amber-400">
                            -{item.quantity} un
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setOutputItems(
                                outputItems.filter((_, i) => i !== idx),
                              )
                            }
                            className="text-slate-400 hover:text-red-500"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 mt-4">
              <button
                type="button"
                onClick={handleSubmitOutput}
                disabled={outputItems.length === 0 || saving}
                className="w-full py-3 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 dark:disabled:bg-slate-800 text-white shadow-md shadow-blue-500/20 transition-all disabled:cursor-not-allowed"
              >
                Confirmar Saída de Estoque (RF-006)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
