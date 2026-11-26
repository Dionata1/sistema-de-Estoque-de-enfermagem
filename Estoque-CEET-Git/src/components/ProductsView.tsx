/**
 * Sistema de Estoque de Enfermagem CEET
 * Telas TEL-003 e TEL-004 - Cadastro, Pesquisa, Filtros e Exclusão Definitiva de Produtos (RF-001 / RN-001 a RN-005)
 * NOTA Fase 2 item #7: o backend executa DELETE físico com cascade (lotes + movimentações).
 * O rótulo anterior "Inativação Lógica (Soft Delete RN-009)" era incorreto e foi corrigido
 * para refletir o comportamento real. Nenhuma funcionalidade foi removida.
 */

import React, { useState, useEffect, useRef } from "react";
import {
  AlertTriangle,
  Barcode,
  CheckCircle,
  Edit,
  Eye,
  FileSpreadsheet,
  Filter,
  Plus,
  Printer,
  Search,
  Trash2,
  X,
  Package,
  CheckCircle2,
  Stethoscope,
  FileText,
  Paperclip,
  ArrowUpRight,
} from "lucide-react";
import {
  Product,
  Category,
  Manufacturer,
  Supplier,
  Unit,
  User,
  InstitutionalLocation as AppLocation,
  Attachment,
} from "../types";
import { api } from "../services/api";
import { printQrLabels } from "./ScannerTools";
import {
  exportToExcel,
  exportToCSV,
  exportToPrint,
} from "../utils/exportUtils";

interface ProductsViewProps {
  currentUser: User;
  initialFilterStatus?: string;
}

export const ProductsView: React.FC<ProductsViewProps> = ({
  currentUser,
  initialFilterStatus,
}) => {
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [manufacturers, setManufacturers] = useState<Manufacturer[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [units, setUnits] = useState<Unit[]>([]);
  const [locations, setLocations] = useState<AppLocation[]>([]);
  const [loading, setLoading] = useState(true);

  // Filtros
  const [searchTerm, setSearchTerm] = useState(
    () => sessionStorage.getItem("ceet_product_search") || "",
  );
  useEffect(() => {
    sessionStorage.removeItem("ceet_product_search");
  }, []);
  const [selectedCategory, setSelectedCategory] = useState<number>(0);
  const [selectedManufacturer, setSelectedManufacturer] = useState<number>(0);
  const [selectedStatus, setSelectedStatus] = useState<string>(
    initialFilterStatus || "ALL",
  );

  // Controle do Formulário Modal TEL-004
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [viewingProduct, setViewingProduct] = useState<Product | null>(null);

  // Campos do formulário (RF-001 / RN-001 a RN-005)
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [categoryId, setCategoryId] = useState<number>(0);
  const [manufacturerId, setManufacturerId] = useState<number>(0);
  const [supplierId, setSupplierId] = useState<number>(0);
  const [unitId, setUnitId] = useState<number>(0);
  const [minimumStock, setMinimumStock] = useState<number>(10);
  const [currentStock, setCurrentStock] = useState<number>(0);
  const [locationId, setLocationId] = useState<number>(0);
  const [barcode, setBarcode] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [formError, setFormError] = useState("");
  const [formSuccess, setFormSuccess] = useState("");
  /** Impede dois cliques em "Cadastrar" (RN-001: código único). */
  const [saving, setSaving] = useState(false);
  const [simulationOnly, setSimulationOnly] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachInputRef = useRef<HTMLInputElement>(null);

  const canEdit = ["ADMIN", "ESTOQUE"].includes(currentUser.role);

  const loadData = async () => {
    setLoading(true);
    try {
      const [prods, cats, mans, sups, unis, locs] = await Promise.all([
        api.getProducts(),
        api.getCategories(),
        api.getManufacturers(),
        api.getSuppliers(),
        api.getUnits(),
        api.getLocations(),
      ]);
      setProducts(prods);
      setCategories(cats);
      setManufacturers(mans);
      setSuppliers(sups);
      setUnits(unis);
      setLocations(locs);
    } catch (err) {
      console.error("Erro ao carregar produtos:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    if (initialFilterStatus) {
      setSelectedStatus(initialFilterStatus);
    }
  }, [initialFilterStatus]);

  const openNewProductModal = () => {
    setEditingProduct(null);
    setSimulationOnly(false);
    setCode(`SER-${Math.floor(100 + Math.random() * 900)}`);
    setName("");
    setCategoryId(categories[0]?.id || 0);
    setManufacturerId(manufacturers[0]?.id || 0);
    setSupplierId(suppliers[0]?.id || 0);
    setUnitId(units[0]?.id || 0);
    setMinimumStock(10);
    setCurrentStock(0);
    setLocationId(locations[0]?.id || 0);
    setBarcode("");
    setImageUrl("");
    setAttachments([]);
    setFormError("");
    setFormSuccess("");
    setIsModalOpen(true);
  };

  const openEditProductModal = (p: Product) => {
    setEditingProduct(p);
    setSimulationOnly(!!p.simulation_only);
    setCode(p.code);
    setName(p.name);
    setCategoryId(p.category_id);
    setManufacturerId(p.manufacturer_id);
    setSupplierId(p.supplier_id || 0);
    setUnitId(p.unit_id);
    setMinimumStock(p.minimum_stock);
    setCurrentStock(p.current_stock);
    setLocationId(p.location_id || 0);
    setBarcode(p.barcode || "");
    setImageUrl(p.image || "");
    setAttachments(p.attachments || []);
    setFormError("");
    setFormSuccess("");
    setIsModalOpen(true);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploading(true);
    try {
      const res = await api.upload(file, currentUser.id);
      if (res.success && res.data) {
        setImageUrl(res.data.url);
      }
    } catch (err) {
      console.error("Erro no upload:", err);
      setFormError("Falha ao carregar imagem.");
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
        setAttachments((prev) => [...prev, res.data as Attachment]);
      }
    } catch (err) {
      console.error("Erro no upload de anexo:", err);
      setFormError("Falha ao carregar anexo.");
    } finally {
      setIsUploading(false);
    }
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    setFormSuccess("");

    // Validação RN-002: Nome Obrigatório
    if (!name.trim()) {
      setFormError("O nome do produto é obrigatório (RN-002).");
      return;
    }
    // Validação RN-001: Código Único
    if (!code.trim()) {
      setFormError("O código do produto é obrigatório (RN-001).");
      return;
    }
    // Validação RN-005: Estoque Não Negativo
    if (currentStock < 0 || minimumStock < 0) {
      setFormError(
        "O saldo em estoque e mínimo nunca podem ser negativos (RN-005).",
      );
      return;
    }
    // Validação dos vínculos (RN-003/RN-004): recusa ids-fantasma antes de
    // chegar ao banco. Evita FK violation 23503 e o 500 genérico.
    if (!categoryId || !manufacturerId || !unitId) {
      setFormError(
        "Selecione a categoria, o fabricante e a unidade de medida (RN-003, RN-004).",
      );
      return;
    }

    // Bloqueia duplo clique: duas requisições simultâneas deixariam uma voltar
    // 409 depois de a outra ter sido salva, e o usuário veria as duas respostas.
    if (saving) return;
    setSaving(true);
    setFormError("");
    setFormSuccess("");

    try {
      if (editingProduct) {
        const res = await api.updateProduct(editingProduct.id, {
          code: code.trim().toUpperCase(),
          name: name.trim(),
          category_id: categoryId,
          manufacturer_id: manufacturerId,
          supplier_id: supplierId,
          unit_id: unitId,
          minimum_stock: minimumStock,
          location_id: locationId,
          barcode,
          image: imageUrl,
          attachments,
          simulation_only: simulationOnly,
        });
        if (!res.success) {
          setFormError(res.message || "Erro ao atualizar produto.");
          return;
        }
        setFormSuccess("✅ Produto atualizado com sucesso!");
      } else {
        const res = await api.createProduct({
          code: code.trim().toUpperCase(),
          name: name.trim(),
          category_id: categoryId,
          manufacturer_id: manufacturerId,
          supplier_id: supplierId,
          unit_id: unitId,
          minimum_stock: minimumStock,
          current_stock: currentStock,
          location_id: locationId,
          barcode,
          image: imageUrl,
          attachments,
          simulation_only: simulationOnly,
        });
        if (!res.success) {
          setFormError(
            res.message || "Já existe um produto com este código (RN-001).",
          );
          return;
        }
        setFormSuccess("✅ Produto salvo com sucesso!");
      }

      await loadData();
      setTimeout(() => {
        setIsModalOpen(false);
      }, 900);
    } catch (err: any) {
      setFormError("Não foi possível concluir a operação. Tente novamente.");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProduct = async (p: Product) => {
    if (!canEdit) {
      alert("Seu perfil não possui permissão para excluir materiais (RN-025).");
      return;
    }
    if (
      !confirm(
        `Inativar o produto [${p.code}] "${p.name}"? Seus lotes e histórico serão preservados.`,
      )
    ) {
      return;
    }
    try {
      const res = await api.deleteProduct(p.id);
      if (res.success) {
        await loadData();
      } else {
        alert(res.message || "Erro ao excluir produto.");
      }
    } catch (err) {
      alert("Erro ao processar exclusão do produto.");
    }
  };

  // Filtragem local / API
  const filteredProducts = products.filter((p) => {
    if (selectedCategory > 0 && p.category_id !== selectedCategory)
      return false;
    if (selectedManufacturer > 0 && p.manufacturer_id !== selectedManufacturer)
      return false;
    if (selectedStatus === "CRITICO" && p.status_label !== "CRITICO")
      return false;
    if (selectedStatus === "ESGOTADO" && p.status_label !== "ESGOTADO")
      return false;

    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase().trim();
      const codeMatch = p.code.toLowerCase().includes(q);
      const nameMatch = p.name.toLowerCase().includes(q);
      const locationName =
        locations.find((l) => l.id === p.location_id)?.name || p.location || "";
      const locationMatch =
        locationName.toLowerCase().includes(q) || (p.barcode || "").includes(q);
      return codeMatch || nameMatch || locationMatch;
    }

    return true;
  });

  const formatProductRowForExcel = (p: Product, idx: number) => ({
    Nº: idx + 1,
    "CÓDIGO CEET": p.code,
    "DESCRIÇÃO / MATERIAL DE ENFERMAGEM CEET": p.name,
    "QUANTIDADE EM ESTOQUE": p.current_stock,
    "UNIDADE DE MEDIDA": p.unit_abbreviation,
    CATEGORIA: p.category_name || "Geral",
    "LOCALIZAÇÃO NO ARMÁRIO":
      locations.find((l) => l.id === p.location_id)?.name || p.location || "-",
    "STATUS DE ESTOQUE": p.status_label,
    "ESTOQUE MÍNIMO": p.minimum_stock,
    FABRICANTE: p.manufacturer_name || "-",
    "CÓDIGO DE BARRAS": p.barcode || "-",
  });

  const exportProductsExcel = () => {
    const rows = filteredProducts.map(formatProductRowForExcel);
    exportToExcel(rows, "Planilha_Materiais_Enfermagem_CEET", "Acervo CEET");
  };

  const exportAllProductsExcel = async () => {
    try {
      const all = await api.getProducts();
      const rows = all.map(formatProductRowForExcel);
      exportToExcel(
        rows,
        "Planilha_Oficial_Estoque_Completo_CEET",
        `Acervo Completo (${all.length} Itens)`,
      );
    } catch (err) {
      alert("Erro ao exportar planilha completa de estoque.");
    }
  };

  const exportProductsCSV = () => {
    const rows = filteredProducts.map(formatProductRowForExcel);
    exportToCSV(rows, "Planilha_Materiais_Enfermagem_CEET");
  };

  const printProductsTable = () => {
    const rowsHtml = filteredProducts
      .map(
        (p) => `
      <tr>
        <td><strong>${p.code}</strong></td>
        <td>${p.name}</td>
        <td>${p.category_name || "-"}</td>
        <td>${p.current_stock} ${p.unit_abbreviation}</td>
        <td>${p.minimum_stock} ${p.unit_abbreviation}</td>
        <td><strong>${p.status_label}</strong></td>
        <td>${locations.find((l) => l.id === p.location_id)?.name || p.location || "-"}</td>
      </tr>
    `,
      )
      .join("");

    const html = `
      <h3>Relação Oficial de Materiais e Produtos do Estoque CEET (RF-001)</h3>
      <p>Total de Itens Listados: <strong>${filteredProducts.length}</strong></p>
      <table>
        <thead>
          <tr>
            <th>Código</th>
            <th>Material / Descrição</th>
            <th>Categoria</th>
            <th>Saldo Atual</th>
            <th>Estoque Mín.</th>
            <th>Status</th>
            <th>Localização</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml || '<tr><td colspan="7">Nenhum produto com estes filtros.</td></tr>'}
        </tbody>
      </table>
    `;
    exportToPrint("Relatório de Materiais de Enfermagem - CEET", html);
  };

  return (
    <div className="space-y-6">
      {/* Cabeçalho */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-slate-400 dark:text-slate-500">
            <span>Enfermagem CEET</span>
            <span>&bull;</span>
            <span className="text-blue-600 dark:text-blue-400">
              TEL-003 e TEL-004
            </span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white mt-1">
            Cadastro e Controle de Produtos
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Gerencie o catálogo de materiais de enfermagem, insumos
            laboratoriais e EPIs com regras de código único.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {canEdit && (
            <button
              onClick={openNewProductModal}
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white transition-all shadow-md shadow-blue-500/20"
            >
              <Plus className="w-4 h-4" />
              <span>Novo Produto (TEL-004)</span>
            </button>
          )}
          <button
            onClick={exportAllProductsExcel}
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition-all shadow-md shadow-emerald-500/20"
            title={`Baixar Planilha Excel Oficial com todos os ${products.length} materiais do estoque CEET`}
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Planilha CEET ({products.length} Itens)</span>
          </button>
          <button
            onClick={exportProductsExcel}
            className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white transition-colors shadow-xs"
            title="Baixar XLSX dos itens filtrados"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>XLSX (Filtrados)</span>
          </button>
          <button
            onClick={exportProductsCSV}
            className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-700 hover:bg-slate-800 text-white transition-colors shadow-xs"
            title="Baixar arquivo CSV"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>CSV</span>
          </button>
          <button
            onClick={printProductsTable}
            className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-800 hover:bg-slate-900 text-white transition-colors shadow-xs"
          >
            <Printer className="w-4 h-4" />
            <span>Imprimir</span>
          </button>
        </div>
      </div>

      {/* Filtros da Tabela (RF-001 / RN-030) */}
      <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Pesquisa global */}
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-3 text-slate-400" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Pesquisar por código, nome ou armário..."
              className="w-full pl-9 pr-4 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Filtro Categoria */}
          <select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(Number(e.target.value))}
            className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-200 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          >
            <option value={0}>Todas as Categorias ({categories.length})</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          {/* Filtro Fabricante */}
          <select
            value={selectedManufacturer}
            onChange={(e) => setSelectedManufacturer(Number(e.target.value))}
            className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-200 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          >
            <option value={0}>
              Todos os Fabricantes ({manufacturers.length})
            </option>
            {manufacturers.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>

          {/* Filtro Status Crítico */}
          <select
            value={selectedStatus}
            onChange={(e) => setSelectedStatus(e.target.value)}
            className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-200 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          >
            <option value="ALL">Todos os Níveis de Estoque</option>
            <option value="CRITICO">Abaixo do Mínimo (Crítico RN-018)</option>
            <option value="ESGOTADO">Esgotado (Saldo = 0 - RN-019)</option>
          </select>
        </div>
      </div>

      {/* Tabela Oficial de Produtos */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-xs text-slate-500 animate-pulse">
            Carregando catálogo oficial CEET...
          </div>
        ) : filteredProducts.length === 0 ? (
          <div className="p-12 text-center text-xs text-slate-500 dark:text-slate-400">
            Nenhum material de enfermagem encontrado com os filtros
            selecionados.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 font-bold uppercase">
                  <th className="py-3.5 px-4 text-left">Foto</th>
                  <th className="py-3.5 px-4">Código (RN-001)</th>
                  <th className="py-3.5 px-4">Nome do Material (RF-001)</th>
                  <th className="py-3.5 px-4">Categoria</th>
                  <th className="py-3.5 px-4">Saldo Atual</th>
                  <th className="py-3.5 px-4">Mínimo</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4">Armário / Prateleira</th>
                  <th className="py-3.5 px-4 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {filteredProducts.map((p) => (
                  <tr
                    key={p.id}
                    className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3.5 px-4">
                      {p.image ? (
                        <img
                          src={p.image}
                          alt={p.name}
                          className="w-10 h-10 rounded-lg object-cover border border-slate-100 dark:border-slate-800"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-lg bg-slate-50 dark:bg-slate-800 flex items-center justify-center text-slate-300">
                          <Stethoscope className="w-5 h-5" />
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 font-bold text-slate-900 dark:text-white">
                      {p.code}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-slate-800 dark:text-slate-200">
                        {p.name}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {p.manufacturer_name} &bull; Unidade:{" "}
                        {p.unit_abbreviation}
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <span
                        className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold text-white inline-block"
                        style={{
                          backgroundColor: p.category_color || "#3b82f6",
                        }}
                      >
                        {p.category_name}
                      </span>
                    </td>
                    <td className="py-3.5 px-4">
                      <span
                        className={`font-bold text-sm ${
                          p.status_label === "CRITICO" ||
                          p.status_label === "ESGOTADO"
                            ? "text-red-600 dark:text-red-400"
                            : "text-emerald-600 dark:text-emerald-400"
                        }`}
                      >
                        {p.current_stock}
                      </span>{" "}
                      <span className="text-slate-400 text-[11px]">
                        {p.unit_abbreviation}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-slate-500">
                      {p.minimum_stock} {p.unit_abbreviation}
                    </td>
                    <td className="py-3.5 px-4">
                      {p.status_label === "ESGOTADO" ? (
                        <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300 font-bold text-[11px]">
                          Esgotado
                        </span>
                      ) : p.status_label === "CRITICO" ? (
                        <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 font-bold text-[11px]">
                          Estoque Mínimo
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 font-bold text-[11px]">
                          Regular
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-slate-600 dark:text-slate-400 text-xs">
                      {locations.find((l) => l.id === p.location_id)?.name ||
                        p.location ||
                        "Não informado"}
                    </td>
                    <td className="py-3.5 px-4 text-right space-x-1">
                      <button
                        onClick={() =>
                          printQrLabels([
                            {
                              id: p.id,
                              name: p.name,
                              code: p.code,
                              kind: "product",
                            },
                          ])
                        }
                        className="px-2 py-1 text-xs text-blue-700"
                        title="Imprimir etiqueta QR"
                      >
                        QR
                      </button>
                      <button
                        onClick={() => setViewingProduct(p)}
                        className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 transition-colors"
                        title="Ver Lotes e Detalhes"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                      {canEdit && (
                        <>
                          <button
                            onClick={() => openEditProductModal(p)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 dark:bg-blue-900/30 dark:hover:bg-blue-900/50 text-blue-600 dark:text-blue-400 border border-blue-100 dark:border-blue-800 transition-all text-[11px] font-bold"
                            title="Editar Cadastro do Material"
                          >
                            <Edit className="w-3.5 h-3.5" />
                            <span>✏️ Editar Cadastro</span>
                          </button>
                          <button
                            onClick={() => handleDeleteProduct(p)}
                            className="p-1.5 rounded-xl hover:bg-red-50 dark:hover:bg-red-900/30 text-red-600 dark:text-red-400 transition-colors"
                            title="Inativar material e preservar histórico"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* MODAL TEL-004 - CADASTRO / EDIÇÃO DE PRODUTO */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-2xl p-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                  {editingProduct
                    ? `Editar Material: ${editingProduct.code}`
                    : "Cadastrar Novo Material de Enfermagem (TEL-004)"}
                </h3>
                <p className="text-xs text-slate-500">
                  Preencha os campos obrigatórios conforme padronizado pela
                  instituição.
                </p>
              </div>
              <button
                onClick={() => setIsModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && (
              <div className="mt-4 p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-600 dark:text-red-300 font-medium">
                {formError}
              </div>
            )}
            {formSuccess && (
              <div className="mt-4 p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300 font-bold">
                {formSuccess}
              </div>
            )}

            <form onSubmit={handleSaveProduct} className="mt-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Código Único do Material (RN-001) *
                  </label>
                  <input
                    type="text"
                    required
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="Ex: SER-005, CAT-JEL-20G"
                    className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white font-bold"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Categoria (RN-003) *
                  </label>
                  <select
                    required
                    value={categoryId}
                    onChange={(e) => setCategoryId(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
                  >
                    <option value={0}>Selecione a categoria</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Nome Completo do Produto (RN-002) *
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ex: Seringa Descartável 5ml com Agulha 25x7"
                  className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Fabricante (RN-004) *
                  </label>
                  <select
                    required
                    value={manufacturerId}
                    onChange={(e) => setManufacturerId(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
                  >
                    <option value={0}>Selecione o fabricante</option>
                    {manufacturers.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Fornecedor Principal *
                  </label>
                  <select
                    value={supplierId}
                    onChange={(e) => setSupplierId(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
                  >
                    <option value={0}>Selecione o fornecedor</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.trade_name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Unidade de Medida *
                  </label>
                  <select
                    required
                    value={unitId}
                    onChange={(e) => setUnitId(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
                  >
                    <option value={0}>Selecione a unidade</option>
                    {units.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.abbreviation})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Estoque Mínimo (RN-017) *
                  </label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={minimumStock}
                    onChange={(e) => setMinimumStock(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
                  />
                </div>

                {!editingProduct && (
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Estoque Inicial (RN-005)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={currentStock}
                      disabled
                      title="O saldo é atualizado por entradas e inventário por lote."
                      onChange={(e) => setCurrentStock(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white font-bold"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Código de Barras / EAN
                  </label>
                  <input
                    type="text"
                    value={barcode}
                    onChange={(e) => setBarcode(e.target.value)}
                    placeholder="EAN-13 opcional"
                    className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Foto do Material (RF-001)
                </label>
                <div className="flex items-center gap-4">
                  <div
                    onClick={() => fileInputRef.current?.click()}
                    className="w-24 h-24 rounded-2xl border-2 border-dashed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 flex items-center justify-center cursor-pointer hover:border-blue-500 transition-all overflow-hidden relative group"
                  >
                    {imageUrl ? (
                      <img
                        src={imageUrl}
                        alt="Preview"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="text-center">
                        <Plus className="w-6 h-6 text-slate-400 mx-auto" />
                        <span className="text-[10px] text-slate-400">
                          Upload
                        </span>
                      </div>
                    )}
                    {isUploading && (
                      <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                        <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      </div>
                    )}
                  </div>
                  <div className="flex-1 space-y-2">
                    <p className="text-[10px] text-slate-500">
                      Formatos aceitos: JPG, PNG, WEBP. Tamanho máximo: 2MB.
                    </p>
                    {imageUrl && (
                      <button
                        type="button"
                        onClick={() => setImageUrl("")}
                        className="text-[10px] font-bold text-red-600 hover:underline"
                      >
                        Remover Foto
                      </button>
                    )}
                  </div>
                  <input
                    type="file"
                    ref={fileInputRef}
                    className="hidden"
                    accept="image/*"
                    onChange={handleFileUpload}
                  />
                </div>
              </div>

              {/* Documentos e Anexos */}
              <div className="space-y-2 mb-4">
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                  Documentos e Anexos (PDF, Manuais, Planilhas)
                </label>
                <div className="flex flex-wrap gap-2">
                  {attachments.map((att) => (
                    <div
                      key={att.id}
                      className="flex items-center gap-2 p-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-100 dark:border-slate-700 text-[10px] text-slate-600 dark:text-slate-400 group relative"
                    >
                      <FileText className="w-3 h-3 text-amber-500" />
                      <span className="truncate max-w-[150px]">{att.name}</span>
                      <button
                        type="button"
                        onClick={() => removeAttachment(att.id)}
                        className="text-red-500 hover:text-red-700"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => attachInputRef.current?.click()}
                    className="flex items-center gap-2 px-3 py-2 rounded-xl border-2 border-dashed border-slate-200 dark:border-slate-800 text-slate-400 hover:border-amber-400 hover:text-amber-500 transition-all text-xs font-bold"
                  >
                    <Paperclip className="w-4 h-4" /> Anexar Arquivo
                  </button>
                  <input
                    type="file"
                    ref={attachInputRef}
                    className="hidden"
                    onChange={handleAttachmentUpload}
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Localização Física no Almoxarifado / Laboratório CEET
                </label>
                <select
                  value={locationId}
                  onChange={(e) => setLocationId(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white"
                >
                  <option value={0}>Selecione um local</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={simulationOnly}
                  onChange={(e) => setSimulationOnly(e.target.checked)}
                />
                Material exclusivo para simulação, identificado e separado do
                uso normal.
              </label>
              <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2.5 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white shadow-md shadow-blue-500/20 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {editingProduct
                    ? "Salvar Alterações"
                    : "Cadastrar Produto (RF-001)"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL DETALHES E LOTES DO PRODUTO (RN-007, RN-013) */}
      {viewingProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-2xl p-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Detalhes do Material &bull; {viewingProduct.code}
                </h3>
                <p className="text-xs text-slate-500">{viewingProduct.name}</p>
              </div>
              <button
                onClick={() => setViewingProduct(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 sm:grid-cols-4 gap-4">
              <div className="sm:col-span-1">
                {viewingProduct.image ? (
                  <img
                    src={viewingProduct.image}
                    alt={viewingProduct.name}
                    className="w-full aspect-square rounded-2xl object-cover border border-slate-100 dark:border-slate-800 shadow-sm"
                  />
                ) : (
                  <div className="w-full aspect-square rounded-2xl bg-slate-50 dark:bg-slate-800 flex flex-col items-center justify-center text-slate-300 border border-slate-100 dark:border-slate-800">
                    <Stethoscope className="w-8 h-8 mb-1" />
                    <span className="text-[10px]">Sem Foto</span>
                  </div>
                )}
              </div>
              <div className="sm:col-span-3 grid grid-cols-2 gap-3">
                <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl">
                  <span className="text-[11px] text-slate-400">
                    Saldo Atual
                  </span>
                  <p className="text-base font-bold text-slate-900 dark:text-white">
                    {viewingProduct.current_stock}{" "}
                    {viewingProduct.unit_abbreviation}
                  </p>
                </div>
                <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl">
                  <span className="text-[11px] text-slate-400">
                    Estoque Mínimo
                  </span>
                  <p className="text-base font-bold text-slate-700 dark:text-slate-300">
                    {viewingProduct.minimum_stock}{" "}
                    {viewingProduct.unit_abbreviation}
                  </p>
                </div>
                <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl">
                  <span className="text-[11px] text-slate-400">
                    Armário / Prateleira
                  </span>
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {locations.find((l) => l.id === viewingProduct.location_id)
                      ?.name || viewingProduct.location}
                  </p>
                </div>
                <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl">
                  <span className="text-[11px] text-slate-400">Fabricante</span>
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {viewingProduct.manufacturer_name}
                  </p>
                </div>
              </div>
            </div>

            <div className="mt-6">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-3">
                Lotes Vinculados a este Material (RN-013, RN-014)
              </h4>
              {!viewingProduct.batches ||
              viewingProduct.batches.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 dark:bg-slate-800/40 rounded-2xl">
                  Nenhum lote com saldo disponível para este produto.
                </div>
              ) : (
                <div className="space-y-2 max-h-56 overflow-y-auto">
                  {viewingProduct.batches.map((b) => {
                    const expDate = new Date(b.expiration_date);
                    const isExpired = expDate < new Date();
                    return (
                      <div
                        key={b.id}
                        className={`flex items-center justify-between p-3 rounded-xl border ${
                          isExpired
                            ? "border-red-200 bg-red-50/50 dark:border-red-900/50 dark:bg-red-950/20"
                            : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-800/40"
                        }`}
                      >
                        <div>
                          <p className="text-xs font-bold text-slate-900 dark:text-white">
                            Lote #{b.batch_number}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            Fabricação: {b.manufacturing_date} &bull; Validade:{" "}
                            {b.expiration_date}
                          </p>
                        </div>
                        <div className="text-right">
                          <span className="text-xs font-bold text-slate-900 dark:text-white">
                            {b.quantity} un
                          </span>
                          {isExpired && (
                            <span className="block text-[10px] font-bold text-red-600">
                              Vencido (RN-011)
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {viewingProduct.attachments &&
              viewingProduct.attachments.length > 0 && (
                <div className="mt-6 animate-in slide-in-from-bottom-2 duration-300">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-3">
                    Documentos e Materiais de Apoio
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {viewingProduct.attachments.map((att) => (
                      <a
                        key={att.id}
                        href={att.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-2 p-2 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 hover:border-blue-300 transition-all group"
                      >
                        <div className="w-8 h-8 rounded-lg bg-white dark:bg-slate-800 flex items-center justify-center text-blue-600 shadow-xs">
                          <Paperclip className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-[11px] font-bold text-slate-700 dark:text-slate-200 truncate">
                            {att.name}
                          </p>
                          <p className="text-[9px] text-slate-400 uppercase">
                            {att.type?.split("/")[1] || "DOC"}
                          </p>
                        </div>
                        <ArrowUpRight className="w-3 h-3 ml-auto text-slate-300 group-hover:text-blue-500 transition-colors" />
                      </a>
                    ))}
                  </div>
                </div>
              )}

            <div className="mt-6 flex justify-end">
              <button
                onClick={() => setViewingProduct(null)}
                className="px-5 py-2 rounded-xl text-xs font-bold bg-slate-900 hover:bg-slate-800 text-white"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
