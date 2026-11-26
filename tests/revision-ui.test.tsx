import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const base = process.env.CEET_UI_BASE_URL;
if (!base || !["localhost", "127.0.0.1"].includes(new URL(base).hostname))
  throw new Error(
    "A interface de teste exige CEET_UI_BASE_URL em localhost e o banco descartável da suíte de integração.",
  );
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: base,
  pretendToBeVisual: true,
});
const w = dom.window as any;
for (const [key, value] of Object.entries({
  window: w,
  document: w.document,
  navigator: w.navigator,
  location: w.location,
  localStorage: w.localStorage,
  sessionStorage: w.sessionStorage,
  HTMLElement: w.HTMLElement,
  HTMLInputElement: w.HTMLInputElement,
  HTMLButtonElement: w.HTMLButtonElement,
  HTMLSelectElement: w.HTMLSelectElement,
  Node: w.Node,
  Event: w.Event,
  CustomEvent: w.CustomEvent,
  DOMParser: w.DOMParser,
  FileReader: w.FileReader,
  getComputedStyle: w.getComputedStyle,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, {
    value,
    writable: true,
    configurable: true,
  });
w.matchMedia = () => ({
  matches: false,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {},
});
w.File.prototype.arrayBuffer = function () {
  return new Promise((resolve, reject) => {
    const reader = new w.FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsArrayBuffer(this);
  });
};
const actualFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = ((input: any, init: any) =>
  actualFetch(
    typeof input === "string" && input.startsWith("/") ? base + input : input,
    init,
  )) as any;
const { render, screen, within, waitFor, cleanup, act } =
  await import("@testing-library/react");
const userEvent = (await import("@testing-library/user-event")).default;
const { api } = await import("../src/services/api");
const { WorkflowsView } = await import("../src/components/WorkflowsView");
const { LessonsView } = await import("../src/components/LessonsView");
const { InventoryAndHistoryView } =
  await import("../src/components/InventoryAndHistoryView");
const { ReportsView } = await import("../src/components/ReportsView");
const { printQrLabels } = await import("../src/components/ScannerTools");
const { Layout } = await import("../src/components/Layout");

test("formulários integrados no DOM, com API e banco reais de teste", async (t) => {
  const user = userEvent.setup({ document: w.document });
  const login = await api.login("revision@example.invalid", "Test!123456");
  assert.equal(login.success, true);
  const currentUser = login.data!.user;
  localStorage.setItem("ceet_active_user_name", currentUser.name);
  await t.test("navega pelas onze rotinas sem falha de dados", async () => {
    render(
      <WorkflowsView currentUser={currentUser} onNavigateTab={() => {}} />,
    );
    await screen.findByText("Aluno teste", {});
    const nav = screen.getByRole("navigation", { name: "Rotinas" });
    for (const label of [
      "Alunos",
      "Importar planilha",
      "Kits por aula",
      "Reservas",
      "Pedidos e cotações",
      "Manutenção recorrente",
      "Estoque por local",
      "Consumo e custos",
      "Avisos",
      "Leitor e etiquetas",
      "Materiais inativos",
    ]) {
      await user.click(within(nav).getByRole("button", { name: label }));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 60));
      });
      assert.equal(
        screen.queryAllByRole("alert").length,
        0,
        "Erro na tela " + label,
      );
    }
  });
  await t.test("importa alunos após conferir a prévia", async () => {
    await user.click(screen.getByRole("button", { name: "Importar planilha" }));
    await user.selectOptions(
      screen.getByLabelText("O que importar"),
      "students",
    );
    const file = new w.File(
      ["Matrícula,Nome,Curso\nTEST-DOM-01,Aluno DOM,Enfermagem\n"],
      "alunos.csv",
      { type: "text/csv" },
    );
    await user.upload(screen.getByLabelText("Arquivo XLSX ou CSV"), file);
    await waitFor(() =>
      assert.ok(
        screen.getByRole("button", { name: "Gerar prévia (1 linhas)" }),
      ),
    );
    await user.click(screen.getByRole("button", { name: /Gerar prévia/ }));
    await screen.findByText("Aluno DOM", {});
    w.confirm = () => true;
    await waitFor(() =>
      assert.equal(
        screen
          .getByRole("button", { name: "Confirmar importação" })
          .hasAttribute("disabled"),
        false,
      ),
    );
    await user.click(
      screen.getByRole("button", { name: "Confirmar importação" }),
    );
    await screen.findByText("Importação concluída.", {});
  });
  await t.test("salva kit com seleção de material", async () => {
    await user.click(screen.getByRole("button", { name: "Kits por aula" }));
    await user.type(screen.getByLabelText("Título", {}), "Kit DOM");
    await user.selectOptions(
      screen.getByLabelText("Adicionar item", {}),
      screen.getByRole("option", { name: "Material revisão" }),
    );
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    await screen.findByText("Alteração salva.", {});
    await screen.findByText("Kit DOM", {});
    cleanup();
  });
  await t.test("aplica o kit no planejamento da aula", async () => {
    render(<LessonsView currentUser={currentUser} />);
    await user.click(screen.getByRole("button", { name: "Agendar aula" }));
    await screen.findByRole("option", { name: "Kit DOM | base: 20 alunos" });
    await user.selectOptions(
      screen.getByLabelText("Usar kit de materiais"),
      screen.getByRole("option", {
        name: "Kit DOM | base: 20 alunos",
      }),
    );
    assert.ok(screen.getByText("Material revisão", {}));
    cleanup();
  });
  await t.test("inventário exige quantidades por lote", async () => {
    render(
      <InventoryAndHistoryView
        currentUser={currentUser}
        initialMode="inventory"
      />,
    );
    await screen.findByText("REV-001 | Material revisão", {});
    assert.ok(screen.getAllByLabelText("Quantidade contada").length >= 2);
    cleanup();
  });
  await t.test(
    "relatórios usam período e produzem tela de impressão",
    async () => {
      let popup: any;
      w.open = () => {
        popup = new JSDOM("<html><body></body></html>", { url: base });
        popup.window.print = () => {};
        return popup.window;
      };
      render(<ReportsView />);
      await user.click(
        screen.getAllByRole("button", {
          name: "Imprimir / PDF",
        })[0],
      );
      await waitFor(() =>
        assert.ok(
          popup?.window.document.body.textContent.includes("Material revisão"),
        ),
      );
      assert.ok(
        popup.window.document.body.textContent.includes(currentUser.name),
      );
      cleanup();
    },
  );
  await t.test("etiqueta contém QR local e identificação correta", async () => {
    let popup: any;
    w.open = () => {
      popup = new JSDOM("<html><body></body></html>", { url: base });
      popup.window.print = () => {};
      return popup.window;
    };
    await printQrLabels([
      { id: 1, name: "Material revisão", code: "REV-001", kind: "product" },
    ]);
    assert.ok(
      popup.window.document
        .querySelector("img")
        .src.startsWith("data:image/png;base64,"),
    );
    assert.ok(popup.window.document.body.textContent.includes("REV-001"));
  });
  await t.test("menu para celular abre, navega e fecha", async () => {
    render(
      <Layout
        activeTab="dashboard"
        setActiveTab={() => {}}
        currentUser={currentUser}
        isDarkMode={false}
        setIsDarkMode={() => {}}
        notificationCount={0}
        onOpenNotifications={() => {}}
      >
        <div>Conteúdo de teste</div>
      </Layout>,
    );
    await user.click(
      screen.getByRole("button", { name: "Abrir menu principal" }),
    );
    assert.equal(
      screen
        .getByRole("button", { name: "Fechar menu principal" })
        .getAttribute("aria-expanded"),
      "true",
    );
    await user.keyboard("{Escape}");
    assert.equal(
      screen
        .getByRole("button", { name: "Abrir menu principal" })
        .getAttribute("aria-expanded"),
      "false",
    );
    cleanup();
  });
  cleanup();
  dom.window.close();
});
