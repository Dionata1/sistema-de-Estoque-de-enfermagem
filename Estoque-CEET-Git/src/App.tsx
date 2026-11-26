/**
 * Sistema de Estoque de Enfermagem CEET
 * Aplicação Principal & Gerenciamento de Estado, Módulos e Alertas Institucionais
 * Centro Estadual de Educação Técnica Giuseppe Altoé - CEET
 */

import React, { useState, useEffect } from "react";
import {
  AlertTriangle,
  Bell,
  Calendar,
  CheckCircle2,
  Clock,
  Package,
  X,
} from "lucide-react";
import { User, Role } from "./types";
import { api } from "./services/api";

// Módulos UI do Sistema CEET (Capítulo 11 - Telas)
import { Layout } from "./components/Layout";
import { DashboardView } from "./components/DashboardView";
import { ProductsView } from "./components/ProductsView";
import { StockOperationsView } from "./components/StockOperationsView";
import { InventoryAndHistoryView } from "./components/InventoryAndHistoryView";
import { PurchasesView } from "./components/PurchasesView";
import { AdminAndMasterDataView } from "./components/AdminAndMasterDataView";
import { LoginModal } from "./components/LoginModal";
import { PrivacyPolicyModal } from "./components/PrivacyPolicyModal";

// Novos Módulos Operacionais CEET (Cap. 2 / 3 / 4)
import { PatrimonyView } from "./components/PatrimonyView";
import { MaintenanceView } from "./components/MaintenanceView";
import { LessonsView } from "./components/LessonsView";
import { LoansView } from "./components/LoansView";
import { OccurrencesView } from "./components/OccurrencesView";
import { SupportView } from "./components/SupportView";
import { ManufacturersView } from "./components/ManufacturersView";
import { WorkflowsView } from "./components/WorkflowsView";
import { OnlineStatus } from "./components/OnlineStatus";
import { ReportsView } from "./components/ReportsView";

export default function App() {
  const [activeTab, setActiveTab] = useState<string>("dashboard");
  const [subFilter, setSubFilter] = useState<string | undefined>(undefined);
  // Sem token JWT não existe sessão: o app NÃO renderiza o sistema, e sim a
  // tela de login. Antes isso não existia — a SPA abria direto no Dashboard,
  // recebia 401 em cada chamada e ficava presa no esqueleto de carregamento.
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() =>
    api.hasSession(),
  );
  const [currentUser, setCurrentUser] = useState<User>({
    id: 0,
    name: "",
    email: "",
    role: "ESTOQUE",
    status: "Ativo",
    active: true,
    created_at: "",
  });
  const [isDarkMode, setIsDarkMode] = useState<boolean>(false);
  const [showNotificationsModal, setShowNotificationsModal] =
    useState<boolean>(false);
  const [showLoginModal, setShowLoginModal] = useState<boolean>(false);
  const [showPrivacyPolicyModal, setShowPrivacyPolicyModal] =
    useState<boolean>(false);
  const [alerts, setAlerts] = useState<
    {
      id: string;
      type: "CRITICO" | "VENCIDO" | "A_VENCER" | "ATRASO" | "MANUTENCAO";
      title: string;
      subtitle: string;
    }[]
  >([]);

  // Token removido em qualquer 401 (api.logout) devolve o usuário ao login.
  useEffect(() => {
    const onSessionEnd = () => {
      setIsAuthenticated(false);
      setCurrentUser((u) => ({ ...u, id: 0, name: "", email: "" }));
    };
    window.addEventListener("ceet:sessao-encerrada", onSessionEnd);
    const onStorage = (e: StorageEvent) => {
      if (e.key === "ceet_auth_token" && !e.newValue) onSessionEnd();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("ceet:sessao-encerrada", onSessionEnd);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  // Sincronizar tema no HTML
  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
  }, [isDarkMode]);

  useEffect(() => {
    if (!isAuthenticated) return;
    let alive = true;
    const load = async () => {
      try {
        const [me, notices] = await Promise.all([
          api.getMe(),
          api.action("/notifications"),
        ]);
        if (!alive) return;
        if (me?.id) {
          setCurrentUser(me);
          localStorage.setItem("ceet_active_user_name", me.name);
        }
        setAlerts(
          notices.map((n: any) => ({
            id: n.key,
            type: n.type,
            title: n.title,
            subtitle: n.detail,
          })),
        );
      } catch (error) {
        console.error("Não foi possível atualizar os avisos.", error);
      }
    };
    load();
    const timer = setInterval(load, 60000);
    window.addEventListener("ceet:data-updated", load);
    window.addEventListener("focus", load);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("ceet:data-updated", load);
      window.removeEventListener("focus", load);
    };
  }, [isAuthenticated]);

  useEffect(() => {
    const locate = () => {
      if (
        isAuthenticated &&
        /^#ceet=(product|patrimony):[0-9]+$/.test(window.location.hash)
      )
        setActiveTab("workflows");
    };
    locate();
    window.addEventListener("hashchange", locate);
    return () => window.removeEventListener("hashchange", locate);
  }, [isAuthenticated]);

  useEffect(() => {
    const navigate = (e: Event) => setActiveTab((e as CustomEvent).detail);
    window.addEventListener("ceet:navigate", navigate);
    return () => window.removeEventListener("ceet:navigate", navigate);
  }, []);

  const handleNavigate = (tab: string, filter?: string) => {
    setActiveTab(tab);
    if (filter) {
      setSubFilter(filter);
    } else {
      setSubFilter(undefined);
    }
  };

  const renderActiveView = () => {
    switch (activeTab) {
      case "dashboard":
        return <DashboardView onNavigateTab={handleNavigate} />;
      case "products":
        return (
          <ProductsView
            currentUser={currentUser}
            initialFilterStatus={subFilter}
          />
        );
      case "categories":
        return (
          <AdminAndMasterDataView
            currentUser={currentUser}
            activeSection="categories"
          />
        );
      case "manufacturers":
        return <ManufacturersView />;
      case "suppliers":
        return (
          <AdminAndMasterDataView
            currentUser={currentUser}
            activeSection="suppliers"
          />
        );
      case "locations":
        return (
          <AdminAndMasterDataView
            currentUser={currentUser}
            activeSection="locations"
          />
        );
      case "units":
        return (
          <AdminAndMasterDataView
            currentUser={currentUser}
            activeSection="units"
          />
        );
      case "class-groups":
        return (
          <AdminAndMasterDataView
            currentUser={currentUser}
            activeSection="class-groups"
          />
        );
      case "entry":
        return (
          <StockOperationsView
            currentUser={currentUser}
            initialMode="entry"
            onNavigateTab={handleNavigate}
          />
        );
      case "output":
        return (
          <StockOperationsView
            currentUser={currentUser}
            initialMode="output"
            onNavigateTab={handleNavigate}
          />
        );
      case "inventory":
        return (
          <InventoryAndHistoryView
            currentUser={currentUser}
            initialMode="inventory"
          />
        );
      case "history":
        return (
          <InventoryAndHistoryView
            currentUser={currentUser}
            initialMode="history"
          />
        );
      case "purchases":
        return <PurchasesView />;
      case "patrimony":
        return <PatrimonyView currentUser={currentUser} />;
      case "maintenance":
        return <MaintenanceView currentUser={currentUser} />;
      case "lessons":
        return <LessonsView currentUser={currentUser} />;
      case "loans":
        return <LoansView currentUser={currentUser} />;
      case "occurrences":
        return <OccurrencesView currentUser={currentUser} />;
      case "support":
        return <SupportView currentUser={currentUser} />;
      case "workflows":
        return (
          <WorkflowsView
            currentUser={currentUser}
            onNavigateTab={handleNavigate}
          />
        );
      case "reports":
        return <ReportsView onNavigateTab={handleNavigate} />;
      case "users":
        return (
          <AdminAndMasterDataView
            currentUser={currentUser}
            activeSection="users"
          />
        );
      case "audit":
        return (
          <AdminAndMasterDataView
            currentUser={currentUser}
            activeSection="audit"
          />
        );
      case "settings":
        return (
          <AdminAndMasterDataView
            currentUser={currentUser}
            activeSection="settings"
          />
        );
      default:
        return <DashboardView onNavigateTab={handleNavigate} />;
    }
  };

  const loginModal = (
    <LoginModal
      isOpen={showLoginModal || !isAuthenticated}
      onClose={() => {
        // Sem sessão não há o que fechar: o login é obrigatório.
        if (isAuthenticated) setShowLoginModal(false);
      }}
      onSuccess={(user) => {
        setCurrentUser(user);
        setIsAuthenticated(true);
        setShowLoginModal(false);
      }}
      currentUser={currentUser}
      onOpenPrivacyPolicy={() => {
        if (isAuthenticated) setShowLoginModal(false);
        setShowPrivacyPolicyModal(true);
      }}
    />
  );

  // Porta de entrada: sem token JWT o sistema NÃO é renderizado.
  if (!isAuthenticated) {
    return (
      <>
        {loginModal}
        <PrivacyPolicyModal
          isOpen={showPrivacyPolicyModal}
          onClose={() => setShowPrivacyPolicyModal(false)}
        />
      </>
    );
  }

  return (
    <Layout
      activeTab={activeTab}
      setActiveTab={(tab) => {
        setActiveTab(tab);
        setSubFilter(undefined);
      }}
      currentUser={currentUser}
      isDarkMode={isDarkMode}
      setIsDarkMode={setIsDarkMode}
      notificationCount={alerts.length}
      onOpenNotifications={() => setShowNotificationsModal(true)}
      onOpenLoginModal={() => setShowLoginModal(true)}
      onOpenPrivacyPolicy={() => setShowPrivacyPolicyModal(true)}
    >
      <OnlineStatus />
      {renderActiveView()}

      {/* MODAL OFICIAL DE ALERTAS E NOTIFICAÇÕES (RN-011 / RN-012 / RN-018 / RN-046) */}
      {showNotificationsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-xl p-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-red-100 dark:bg-red-950/40 text-red-600 dark:text-red-400">
                  <Bell className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    Central de Alertas de Estoque &bull; CEET
                  </h3>
                  <p className="text-xs text-slate-500">
                    Monitoramento contínuo de saldos críticos e vencimento de
                    lotes
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowNotificationsModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="mt-4 space-y-3 max-h-96 overflow-y-auto pr-1">
              {alerts.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto mb-2 opacity-80" />
                  Nenhum alerta crítico ou lote a vencer detectado no sistema!
                </div>
              ) : (
                alerts.map((a) => (
                  <div
                    key={a.id}
                    className={`p-4 rounded-2xl border flex items-start gap-3 transition-colors ${
                      a.type === "VENCIDO"
                        ? "border-red-200 bg-red-50/70 dark:border-red-900/40 dark:bg-red-950/20"
                        : a.type === "CRITICO"
                          ? "border-amber-200 bg-amber-50/70 dark:border-amber-900/40 dark:bg-amber-950/20"
                          : "border-blue-200 bg-blue-50/70 dark:border-blue-900/40 dark:bg-blue-950/20"
                    }`}
                  >
                    <div className="mt-0.5">
                      {a.type === "VENCIDO" ? (
                        <AlertTriangle className="w-5 h-5 text-red-600" />
                      ) : a.type === "CRITICO" ? (
                        <AlertTriangle className="w-5 h-5 text-amber-600" />
                      ) : (
                        <Calendar className="w-5 h-5 text-blue-600" />
                      )}
                    </div>
                    <div className="flex-1">
                      <div className="flex items-center justify-between">
                        <span
                          className={`text-xs font-bold ${
                            a.type === "VENCIDO"
                              ? "text-red-700 dark:text-red-300"
                              : a.type === "CRITICO"
                                ? "text-amber-700 dark:text-amber-300"
                                : "text-blue-700 dark:text-blue-300"
                          }`}
                        >
                          {a.type === "VENCIDO" && "LOTE VENCIDO"}
                          {a.type === "CRITICO" && "ESTOQUE CRÍTICO"}
                          {a.type === "ATRASO" && "DEVOLUÇÃO ATRASADA"}
                          {a.type === "MANUTENCAO" && "MANUTENÇÃO PENDENTE"}
                          {a.type === "A_VENCER" && "LOTE A VENCER"}
                        </span>
                      </div>
                      <p className="text-xs font-bold text-slate-900 dark:text-white mt-1">
                        {a.title}
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                        {a.subtitle}
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="mt-6 flex items-center justify-between pt-4 border-t border-slate-100 dark:border-slate-800">
              <span className="text-[11px] text-slate-400">
                Lotes vencidos devem ser retirados de circulação (RN-011).
              </span>
              <button
                onClick={() => {
                  setShowNotificationsModal(false);
                  handleNavigate("purchases");
                }}
                className="px-5 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white shadow-xs"
              >
                Ir para Compras e Reposição &rarr;
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL DE AUTENTICAÇÃO E SENHA FORTE COM PROTEÇÃO CEET */}
      {loginModal}

      {/* MODAL DE POLÍTICA DE PRIVACIDADE INSTITUCIONAL LGPD (LEI 13.709/2018) */}
      <PrivacyPolicyModal
        isOpen={showPrivacyPolicyModal}
        onClose={() => setShowPrivacyPolicyModal(false)}
      />
    </Layout>
  );
}
