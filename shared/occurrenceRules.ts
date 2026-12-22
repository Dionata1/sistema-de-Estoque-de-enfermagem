export const OCCURRENCE_EDIT_ROLES = [
  "ADMIN",
  "ESTOQUE",
  "COORDENACAO",
] as const;

export const OCCURRENCE_TYPES = [
  "Dano",
  "Perda",
  "Roubo",
  "Infração",
  "Outro",
  "Evento",
] as const;

export const OCCURRENCE_SEVERITIES = [
  "Baixa",
  "Média",
  "Alta",
  "Crítica",
] as const;

export const OCCURRENCE_STATUSES = [
  "ABERTA",
  "EM_ANALISE",
  "RESOLVIDA",
  "ARQUIVADA",
] as const;

export type OccurrenceStatusValue = (typeof OCCURRENCE_STATUSES)[number];

export const OCCURRENCE_IMMUTABLE_STATUS: OccurrenceStatusValue = "ARQUIVADA";

const STATUS_ALIASES: Record<string, OccurrenceStatusValue> = {
  aberta: "ABERTA",
  "em analise": "EM_ANALISE",
  "em análise": "EM_ANALISE",
  em_analise: "EM_ANALISE",
  resolvida: "RESOLVIDA",
  arquivada: "ARQUIVADA",
};

export interface OccurrenceAttachment {
  id: string;
  name: string;
  url: string;
}

export interface OccurrenceRecord {
  id: number;
  occurrence_code: string;
  type: string;
  title: string;
  description: string;
  reported_by_id: number;
  severity: string;
  status: string;
  patrimony_id?: number | null;
  product_id?: number | null;
  loan_id?: number | null;
  lesson_id?: number | null;
  images?: string[];
  attachments?: OccurrenceAttachment[];
  created_at: string;
  updated_at: string;
}

export interface OccurrenceUpdateResult {
  ok: boolean;
  updated?: OccurrenceRecord;
  status?: number;
  code?: string;
  message?: string;
}

function hasOwn(obj: unknown, key: string): boolean {
  return Boolean(
    obj &&
      typeof obj === "object" &&
      Object.prototype.hasOwnProperty.call(obj, key),
  );
}

export function normalizeOccurrenceStatus(
  value: unknown,
): OccurrenceStatusValue | null {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase().replace(/[_-]+/g, " ");
  return STATUS_ALIASES[key] ?? null;
}

export function canEditOccurrence(
  role: string | undefined | null,
  occurrence: Pick<OccurrenceRecord, "status"> | null | undefined,
): boolean {
  if (!role || !(OCCURRENCE_EDIT_ROLES as readonly string[]).includes(role)) {
    return false;
  }
  if (!occurrence) return true;
  if (normalizeOccurrenceStatus(occurrence.status) === OCCURRENCE_IMMUTABLE_STATUS) {
    return false;
  }
  return String(occurrence.status ?? "").trim().toUpperCase() !== OCCURRENCE_IMMUTABLE_STATUS;
}

export function buildOccurrenceFormState(occurrence: OccurrenceRecord): {
  type: string;
  severity: string;
  status: string;
  title: string;
  description: string;
  patrimony_id: number | null;
  product_id?: number | null;
  loan_id?: number | null;
  lesson_id?: number | null;
  images: string[];
  attachments: OccurrenceAttachment[];
  reported_by_id: number;
} {
  return {
    type: occurrence.type,
    severity: occurrence.severity,
    status: normalizeOccurrenceStatus(occurrence.status) ?? occurrence.status,
    title: occurrence.title || "",
    description: occurrence.description || "",
    patrimony_id: occurrence.patrimony_id ?? null,
    product_id: occurrence.product_id ?? null,
    loan_id: occurrence.loan_id ?? null,
    lesson_id: occurrence.lesson_id ?? null,
    images: [...(occurrence.images || [])],
    attachments: [...(occurrence.attachments || [])],
    reported_by_id: occurrence.reported_by_id,
  };
}

export function validateOccurrenceDraft(form: {
  title?: unknown;
  description?: unknown;
}): { ok: boolean; message?: string } {
  const title = typeof form.title === "string" ? form.title.trim() : "";
  if (!title) {
    return { ok: false, message: "Informe o título da ocorrência." };
  }
  if (title.length > 300) {
    return { ok: false, message: "O título da ocorrência é demasiadamente longo." };
  }
  const description =
    typeof form.description === "string" ? form.description.trim() : "";
  if (!description) {
    return { ok: false, message: "Informe o relato detalhado da ocorrência." };
  }
  if (description.length > 20000) {
    return { ok: false, message: "O relato detalhado é demasiadamente longo." };
  }
  return { ok: true };
}

function invalid(message: string): OccurrenceUpdateResult {
  return { ok: false, status: 400, code: "VALIDATION_ERROR", message };
}

function mergeImages(current: string[], input: unknown): string[] | null {
  if (input === undefined) return current;
  if (!Array.isArray(input)) return null;
  const merged = [...current];
  for (const item of input) {
    if (typeof item !== "string") return null;
    const url = item.trim();
    if (url && !merged.includes(url)) merged.push(url);
  }
  return merged;
}

function mergeAttachments(
  current: OccurrenceAttachment[],
  input: unknown,
): OccurrenceAttachment[] | null {
  if (input === undefined) return current;
  if (!Array.isArray(input)) return null;
  const merged = [...current];
  for (const item of input) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const att = item as OccurrenceAttachment;
    if (typeof att.id !== "string" || typeof att.name !== "string" || typeof att.url !== "string") {
      return null;
    }
    if (!merged.some((existing) => existing.id === att.id)) merged.push(att);
  }
  return merged;
}

export function buildOccurrenceUpdate(
  current: OccurrenceRecord,
  input: Record<string, unknown> | null | undefined,
  now: string = new Date().toISOString(),
): OccurrenceUpdateResult {
  if (!canEditOccurrence("ADMIN", current)) {
    return {
      ok: false,
      status: 409,
      code: "OCCURRENCE_ARCHIVED",
      message: "Ocorrências arquivadas não podem ser editadas.",
    };
  }
  const body = input && typeof input === "object" ? input : {};

  let title = current.title;
  if (hasOwn(body, "title") && body.title !== undefined) {
    if (typeof body.title !== "string" || !body.title.trim()) {
      return invalid("Informe o título da ocorrência.");
    }
    title = body.title.trim();
    if (title.length > 300) return invalid("O título da ocorrência é demasiadamente longo.");
  }

  let description = current.description;
  if (hasOwn(body, "description") && body.description !== undefined) {
    if (typeof body.description !== "string") {
      return invalid("O relato detalhado deve ser um texto.");
    }
    description = body.description.trim();
    if (description.length > 20000) return invalid("O relato detalhado é demasiadamente longo.");
  }

  let type = current.type;
  if (hasOwn(body, "type") && body.type !== undefined && body.type !== null) {
    if (typeof body.type !== "string") return invalid("Tipo de ocorrência inválido.");
    const candidate = body.type.trim();
    if (candidate !== current.type && !(OCCURRENCE_TYPES as readonly string[]).includes(candidate)) {
      return invalid("Tipo de ocorrência inválido.");
    }
    type = candidate;
  }

  let severity = current.severity;
  if (hasOwn(body, "severity") && body.severity !== undefined && body.severity !== null) {
    if (typeof body.severity !== "string") return invalid("Gravidade inválida.");
    const candidate = body.severity.trim();
    if (candidate !== current.severity && !(OCCURRENCE_SEVERITIES as readonly string[]).includes(candidate)) {
      return invalid("Gravidade inválida.");
    }
    severity = candidate;
  }

  let status = normalizeOccurrenceStatus(current.status) ?? current.status;
  if (hasOwn(body, "status") && body.status !== undefined && body.status !== null) {
    const normalized = normalizeOccurrenceStatus(body.status);
    if (!normalized && body.status !== current.status) {
      return invalid("Status de ocorrência inválido.");
    }
    status = normalized ?? String(body.status);
  }
  if (normalizeOccurrenceStatus(status) === OCCURRENCE_IMMUTABLE_STATUS) {
    return {
      ok: false,
      status: 409,
      code: "OCCURRENCE_ARCHIVED",
      message: "Ocorrências arquivadas não podem ser editadas.",
    };
  }

  let patrimony_id = current.patrimony_id ?? null;
  if (hasOwn(body, "patrimony_id")) {
    const raw = body.patrimony_id;
    if (raw === null || raw === undefined || raw === "") {
      patrimony_id = null;
    } else {
      const numeric = Number(raw);
      if (!Number.isInteger(numeric) || numeric <= 0) {
        return invalid("Patrimônio relacionado inválido.");
      }
      patrimony_id = numeric;
    }
  }

  const images = mergeImages(current.images || [], body.images);
  if (images === null) return invalid("Evidências fotográficas inválidas.");

  const attachments = mergeAttachments(current.attachments || [], body.attachments);
  if (attachments === null) return invalid("Anexos inválidos.");

  return {
    ok: true,
    updated: {
      ...current,
      title,
      description,
      type,
      severity,
      status,
      patrimony_id,
      images,
      attachments,
      id: current.id,
      occurrence_code: current.occurrence_code,
      reported_by_id: current.reported_by_id,
      created_at: current.created_at,
      product_id: current.product_id ?? null,
      loan_id: current.loan_id ?? null,
      lesson_id: current.lesson_id ?? null,
      updated_at: now,
    },
  };
}

export function filterOccurrences<T extends OccurrenceRecord>(
  occurrences: T[],
  search: string,
  patrimonyCodes: Record<number, string> = {},
): T[] {
  const term = search.trim().toLowerCase();
  if (!term) return occurrences;
  return occurrences.filter((o) => {
    const fields = [
      o.title,
      o.description,
      o.occurrence_code,
      o.type,
      o.status,
      patrimonyCodes[Number(o.patrimony_id)] || "",
    ];
    return fields.some((field) =>
      String(field ?? "").toLowerCase().includes(term),
    );
  });
}
