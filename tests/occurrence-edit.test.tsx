import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  buildOccurrenceFormState,
  buildOccurrenceUpdate,
  canEditOccurrence,
  filterOccurrences,
  validateOccurrenceDraft,
  type OccurrenceRecord,
} from "../shared/occurrenceRules";

const NOW = "2026-12-22T12:00:00.000Z";

const baseOccurrence: OccurrenceRecord = {
  id: 42,
  occurrence_code: "OCR-000042",
  type: "Dano",
  title: "Cadeira quebrada",
  description: "Cadeira danificada no Lab 1",
  reported_by_id: 7,
  severity: "Média",
  status: "ABERTA",
  patrimony_id: 5,
  product_id: 9,
  loan_id: 11,
  lesson_id: 13,
  images: ["https://example.test/foto1.jpg"],
  attachments: [
    {
      id: "att-1",
      name: "laudo.pdf",
      url: "https://example.test/laudo.pdf",
    },
  ],
  created_at: "2026-01-10T10:00:00.000Z",
  updated_at: "2026-01-10T10:00:00.000Z",
};

test("1. abertura para edição carrega os dados atuais da ocorrência", () => {
  const form = buildOccurrenceFormState(baseOccurrence);
  assert.equal(form.title, "Cadeira quebrada");
  assert.equal(form.description, "Cadeira danificada no Lab 1");
  assert.equal(form.type, "Dano");
  assert.equal(form.severity, "Média");
  assert.equal(form.status, "ABERTA");
  assert.equal(form.patrimony_id, 5);
  assert.deepEqual(form.images, ["https://example.test/foto1.jpg"]);
  assert.deepEqual(form.attachments, baseOccurrence.attachments);
  assert.equal(form.reported_by_id, 7);
  assert.notEqual(form.images, baseOccurrence.images);
});

test("2. alterar a descrição e salvar preserva o restante", () => {
  const result = buildOccurrenceUpdate(
    baseOccurrence,
    { description: "  Relato corrigido após vistoria  " },
    NOW,
  );
  assert.equal(result.ok, true);
  assert.equal(result.updated?.description, "Relato corrigido após vistoria");
  assert.equal(result.updated?.title, baseOccurrence.title);
  assert.equal(result.updated?.status, "ABERTA");
  assert.equal(result.updated?.updated_at, NOW);
});

test("3. alterar o status e salvar normaliza o valor canônico", () => {
  const result = buildOccurrenceUpdate(
    baseOccurrence,
    { status: "RESOLVIDA" },
    NOW,
  );
  assert.equal(result.ok, true);
  assert.equal(result.updated?.status, "RESOLVIDA");
  assert.equal(result.updated?.description, baseOccurrence.description);
  const legacy = buildOccurrenceUpdate(baseOccurrence, { status: "Em Análise" }, NOW);
  assert.equal(legacy.ok, true);
  assert.equal(legacy.updated?.status, "EM_ANALISE");
});

test("4. cancelar uma edição não grava alterações", () => {
  const draft = buildOccurrenceFormState(baseOccurrence);
  draft.title = "Alteração descartada";
  draft.status = "RESOLVIDA";
  assert.equal(draft.title, "Alteração descartada");
  assert.equal(baseOccurrence.title, "Cadeira quebrada");
  assert.equal(baseOccurrence.status, "ABERTA");
});

test("5. impedir o envio de dados inválidos", () => {
  assert.match(validateOccurrenceDraft({ title: "   ", description: "x" }).message || "", /título/i);
  assert.match(validateOccurrenceDraft({ title: "x", description: "  " }).message || "", /relato/i);
  assert.equal(validateOccurrenceDraft({ title: "Título", description: "Relato" }).ok, true);

  assert.equal(buildOccurrenceUpdate(baseOccurrence, { title: "   " }).code, "VALIDATION_ERROR");
  assert.equal(buildOccurrenceUpdate(baseOccurrence, { type: "Inexistente" }).code, "VALIDATION_ERROR");
  assert.equal(buildOccurrenceUpdate(baseOccurrence, { severity: "Gravíssima" }).code, "VALIDATION_ERROR");
  assert.equal(buildOccurrenceUpdate(baseOccurrence, { status: "QUALQUER" }).code, "VALIDATION_ERROR");
  assert.equal(buildOccurrenceUpdate(baseOccurrence, { patrimony_id: -1 }).code, "VALIDATION_ERROR");
  assert.equal(buildOccurrenceUpdate(baseOccurrence, { images: "não-array" }).code, "VALIDATION_ERROR");
  assert.equal(buildOccurrenceUpdate(baseOccurrence, { attachments: [{ id: 1 }] }).code, "VALIDATION_ERROR");
});

test("6. preservar ID, código, autor, data de criação e anexos existentes", () => {
  const result = buildOccurrenceUpdate(
    baseOccurrence,
    {
      id: 999,
      occurrence_code: "OCR-999999",
      reported_by_id: 1,
      created_at: "2000-01-01T00:00:00.000Z",
      images: [],
      attachments: [],
    },
    NOW,
  );
  assert.equal(result.ok, true);
  const u = result.updated!;
  assert.equal(u.id, 42);
  assert.equal(u.occurrence_code, "OCR-000042");
  assert.equal(u.reported_by_id, 7);
  assert.equal(u.created_at, "2026-01-10T10:00:00.000Z");
  assert.deepEqual(u.images, ["https://example.test/foto1.jpg"]);
  assert.deepEqual(u.attachments, baseOccurrence.attachments);

  const withNewEvidence = buildOccurrenceUpdate(
    baseOccurrence,
    {
      images: ["https://example.test/foto1.jpg", "https://example.test/foto2.jpg"],
      attachments: [
        ...(baseOccurrence.attachments || []),
        { id: "att-2", name: "foto.pdf", url: "https://example.test/foto.pdf" },
      ],
    },
    NOW,
  );
  assert.equal(withNewEvidence.updated?.images?.length, 2);
  assert.equal(withNewEvidence.updated?.attachments?.length, 2);
});

test("7. preservar relacionamentos e bloquear ocorrências arquivadas", () => {
  const result = buildOccurrenceUpdate(
    baseOccurrence,
    {
      product_id: 999,
      loan_id: 999,
      lesson_id: 999,
      patrimony_id: 5,
      title: "Título atualizado",
    },
    NOW,
  );
  assert.equal(result.ok, true);
  assert.equal(result.updated?.product_id, 9);
  assert.equal(result.updated?.loan_id, 11);
  assert.equal(result.updated?.lesson_id, 13);
  assert.equal(result.updated?.patrimony_id, 5);

  const archived: OccurrenceRecord = { ...baseOccurrence, status: "ARQUIVADA" };
  assert.equal(canEditOccurrence("ADMIN", archived), false);
  assert.equal(canEditOccurrence("ESTOQUE", archived), false);
  assert.equal(buildOccurrenceUpdate(archived, { title: "Outro" }).code, "OCCURRENCE_ARCHIVED");
  assert.equal(canEditOccurrence("TECNICO", baseOccurrence), false);
  assert.equal(canEditOccurrence("ADMIN", baseOccurrence), true);
  assert.equal(canEditOccurrence("COORDENACAO", baseOccurrence), true);
  assert.equal(buildOccurrenceUpdate(baseOccurrence, { status: "ARQUIVADA" }).code, "OCCURRENCE_ARCHIVED");
});

test("8. pesquisa mantém filtros sem alterar os registros", () => {
  const archived: OccurrenceRecord = {
    ...baseOccurrence,
    id: 43,
    occurrence_code: "OCO-000043",
    title: "Dano na devolução EMP-000011",
    patrimony_id: null,
  };
  assert.equal(filterOccurrences([baseOccurrence, archived], "").length, 2);
  assert.deepEqual(
    filterOccurrences([baseOccurrence, archived], "OCR-000042", { 5: "PAT-0005" }),
    [baseOccurrence],
  );
  assert.deepEqual(
    filterOccurrences([baseOccurrence, archived], "PAT-0005", { 5: "PAT-0005" }),
    [baseOccurrence],
  );
  assert.equal(filterOccurrences([baseOccurrence, archived], "inexistente").length, 0);
});

test("9. interface: editar, salvar, cancelar, validar, atualizar lista e cadastrar", async (t) => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost/",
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
    HTMLTextAreaElement: w.HTMLTextAreaElement,
    Node: w.Node,
    Event: w.Event,
    CustomEvent: w.CustomEvent,
    DOMParser: w.DOMParser,
    FileReader: w.FileReader,
    getComputedStyle: w.getComputedStyle,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    Object.defineProperty(globalThis, key, {
      value,
      writable: true,
      configurable: true,
    });
  }
  w.matchMedia = () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  });
  const { render, screen, fireEvent, waitFor, cleanup, within } =
    await import("@testing-library/react");
  const { api } = await import("../src/services/api");
  const { OccurrencesView } = await import("../src/components/OccurrencesView");

  const admin = { id: 1, name: "Admin", role: "ADMIN" } as any;
  const archived: OccurrenceRecord = {
    ...baseOccurrence,
    id: 43,
    occurrence_code: "OCO-000043",
    title: "Ocorrência arquivada",
    status: "ARQUIVADA",
  };
  let list: OccurrenceRecord[] = [
    { ...baseOccurrence },
    { ...archived },
  ];
  const updateCalls: { id: number; data: any }[] = [];
  const createCalls: any[] = [];
  const savedGet = api.getOccurrences;
  const savedPatrimonies = api.getPatrimonies;
  const savedUsers = api.getUserOptions;
  const savedGetOne = api.getOccurrence;
  const savedUpdate = api.updateOccurrence;
  const savedCreate = api.createOccurrence;

  api.getOccurrences = async () => list.map((o) => ({ ...o })) as any;
  api.getPatrimonies = async () =>
    [{ id: 5, patrimony_code: "PAT-0005", name: "Cadeira" }] as any;
  api.getUserOptions = async () =>
    [{ id: 7, name: "Maria", role: "ESTOQUE" }] as any;
  api.getOccurrence = async (id: number) =>
    ({ success: true, data: list.find((o) => o.id === id) }) as any;
  api.updateOccurrence = async (id: number, data: any) => {
    updateCalls.push({ id, data });
    const idx = list.findIndex((o) => o.id === id);
    const result = buildOccurrenceUpdate(list[idx], data, NOW);
    if (!result.ok || !result.updated) {
      return { success: false, message: result.message, code: result.code } as any;
    }
    list[idx] = result.updated;
    return { success: true, data: result.updated } as any;
  };
  api.createOccurrence = async (data: any) => {
    createCalls.push(data);
    const created = {
      ...data,
      id: 99,
      occurrence_code: "OCR-000099",
      created_at: NOW,
      updated_at: NOW,
    } as OccurrenceRecord;
    list = [created, ...list];
    return { success: true, data: created } as any;
  };

  try {
    render(<OccurrencesView currentUser={admin} />);
    await screen.findByText("Cadeira quebrada");

    const card = screen.getByText("Cadeira quebrada").closest(".group")!;
    fireEvent.click(within(card as HTMLElement).getByRole("button", { name: "Editar" }));
    await screen.findByText("Editar Ocorrência");
    assert.ok(screen.getByText("Em edição"));

    const titleInput = screen.getByDisplayValue("Cadeira quebrada") as HTMLInputElement;
    const descInput = screen.getByDisplayValue("Cadeira danificada no Lab 1") as HTMLTextAreaElement;
    assert.equal(titleInput.value, "Cadeira quebrada");
    assert.equal(descInput.value, "Cadeira danificada no Lab 1");
    assert.equal((screen.getByLabelText("Status") as HTMLSelectElement).value, "ABERTA");
    assert.equal((screen.getByLabelText("Tipo") as HTMLSelectElement).value, "Dano");
    assert.equal((screen.getByLabelText("Gravidade") as HTMLSelectElement).value, "Média");
    assert.equal((screen.getByLabelText("Patrimônio Relacionado") as HTMLSelectElement).value, "5");
    assert.ok(screen.getByText("laudo.pdf"));
    assert.equal(screen.queryByTitle("Remover anexo"), null);
    assert.ok(screen.getByRole("button", { name: "Salvar alterações" }));
    assert.ok(screen.getByRole("button", { name: "Cancelar edição" }));

    fireEvent.change(descInput, { target: { value: "Relato editado e salvo" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
    await screen.findByText(/Ocorrência OCR-000042 atualizada com sucesso/);
    assert.equal(updateCalls.length, 1);
    assert.equal(updateCalls[0].id, 42);
    assert.equal(updateCalls[0].data.description, "Relato editado e salvo");
    assert.ok(screen.getByText("Relato editado e salvo"));
    assert.equal(screen.queryByText("Editar Ocorrência"), null);

    fireEvent.click(within(screen.getByText("Relato editado e salvo").closest(".group") as HTMLElement).getByRole("button", { name: "Editar" }));
    await screen.findByText("Editar Ocorrência");
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "RESOLVIDA" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
    await waitFor(() => assert.equal(updateCalls.length, 2));
    assert.equal(updateCalls[1].data.status, "RESOLVIDA");
    await waitFor(() => assert.equal(screen.queryByText("Editar Ocorrência"), null));

    fireEvent.click(within(screen.getByText("Relato editado e salvo").closest(".group") as HTMLElement).getByRole("button", { name: "Editar" }));
    await screen.findByText("Editar Ocorrência");
    fireEvent.change(screen.getByDisplayValue("Cadeira quebrada"), { target: { value: "Título descartado" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar edição" }));
    assert.equal(screen.queryByText("Editar Ocorrência"), null);
    assert.equal(updateCalls.length, 2);
    assert.ok(screen.getByText("Cadeira quebrada"));
    assert.equal(screen.queryByText("Título descartado"), null);

    fireEvent.click(within(screen.getByText("Cadeira quebrada").closest(".group") as HTMLElement).getByRole("button", { name: "Editar" }));
    await screen.findByText("Editar Ocorrência");
    fireEvent.change(screen.getByDisplayValue("Cadeira quebrada"), { target: { value: "  " } });
    const form = screen.getByText("Salvar alterações").closest("form")!;
    fireEvent.submit(form);
    await screen.findByText("Informe o título da ocorrência.");
    assert.equal(updateCalls.length, 2);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar edição" }));

    const search = screen.getByPlaceholderText("Pesquisar por título, código ou patrimônio...");
    fireEvent.change(search, { target: { value: "OCR-000042" } });
    assert.equal(screen.queryByText("Ocorrência arquivada"), null);
    fireEvent.click(within(screen.getByText("Cadeira quebrada").closest(".group") as HTMLElement).getByRole("button", { name: "Editar" }));
    await screen.findByText("Editar Ocorrência");
    fireEvent.change(screen.getByDisplayValue("Relato editado e salvo"), { target: { value: "Relato com filtro ativo" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
    await waitFor(() => assert.equal(updateCalls.length, 3));
    assert.equal((search as HTMLInputElement).value, "OCR-000042");
    await screen.findByText("Relato com filtro ativo");
    assert.equal(screen.queryByText("Ocorrência arquivada"), null);
    fireEvent.change(search, { target: { value: "" } });
    const archivedCard = screen.getByText("Ocorrência arquivada").closest(".group") as HTMLElement;
    assert.equal(within(archivedCard).queryByRole("button", { name: "Editar" }), null);
    assert.ok(within(archivedCard).getByRole("button", { name: "Ver Detalhes" }));

    fireEvent.click(screen.getByRole("button", { name: "Registrar Ocorrência" }));
    await screen.findByText("Relatar Nova Ocorrência");
    fireEvent.change(screen.getByPlaceholderText("Ex: Cadeira quebrada no Lab 1"), { target: { value: "Nova ocorrência" } });
    fireEvent.change(screen.getByPlaceholderText("Descreva como, quando e onde ocorreu o incidente..."), { target: { value: "Relato da nova ocorrência" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Registrar Ocorrência" })[1]);
    await waitFor(() => assert.equal(createCalls.length, 1));
    assert.equal(createCalls[0].reported_by_id, 1);
    await screen.findByText("Nova ocorrência");
  } finally {
    cleanup();
    api.getOccurrences = savedGet;
    api.getPatrimonies = savedPatrimonies;
    api.getUserOptions = savedUsers;
    api.getOccurrence = savedGetOne;
    api.updateOccurrence = savedUpdate;
    api.createOccurrence = savedCreate;
  }
});
