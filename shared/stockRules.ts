export function domainError(
  message: string,
  code = "VALIDATION_ERROR",
  status = 400,
): never {
  throw Object.assign(new Error(message), { status, code });
}

export function integerQuantity(value: unknown, allowZero = false): number {
  const qty = Number(value);
  if (!Number.isSafeInteger(qty) || qty < (allowZero ? 0 : 1))
    domainError(
      `A quantidade deve ser um inteiro ${allowZero ? "maior ou igual a zero" : "maior que zero"}.`,
    );
  return qty;
}

export function businessDay(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function normalizeBatch(value: unknown): string | undefined {
  const batch = String(value ?? "").trim();
  return !batch || /^(fefo|fifo)(\/fifo)?(?: automático)?$/i.test(batch)
    ? undefined
    : batch;
}

export function purchaseSuggestion(current: number, minimum: number): number {
  return current <= minimum ? Math.max(0, minimum * 3 - current) : 0;
}

export function withinPeriod(value: string, start = "", end = ""): boolean {
  const parsed = value?.includes("T") ? new Date(value) : null;
  const day =
    parsed && Number.isFinite(parsed.getTime())
      ? businessDay(parsed)
      : value?.slice(0, 10);
  return !!day && (!start || day >= start) && (!end || day <= end);
}

export interface AllocatableBatch {
  id: number;
  batch_number: string;
  quantity: number;
  expiration_date: string;
  created_at?: string;
  location_id?: number | null;
  unit_cost?: number;
}

export function allocateBatches<T extends AllocatableBatch>(
  batches: T[],
  quantity: number,
  options: {
    batchNumber?: string;
    locationId?: number;
    fifo?: boolean;
    today?: string;
    allowExpired?: boolean;
  } = {},
) {
  integerQuantity(quantity);
  const today = options.today || businessDay();
  const number = normalizeBatch(options.batchNumber);
  let candidates = batches.filter(
    (b) =>
      Number(b.quantity) > 0 &&
      (!options.locationId || Number(b.location_id) === options.locationId),
  );
  if (number) {
    const matching = batches.filter(
      (b) =>
        b.batch_number.trim().toLowerCase() === number.toLowerCase() &&
        (!options.locationId || Number(b.location_id) === options.locationId),
    );
    if (!matching.length)
      domainError(
        "O lote informado não existe neste produto/local.",
        "BATCH_NOT_FOUND",
      );
    candidates = candidates.filter((b) => matching.some((m) => m.id === b.id));
  }
  candidates = candidates.filter(
    (b) =>
      options.allowExpired || !b.expiration_date || b.expiration_date >= today,
  );
  candidates.sort((a, b) => {
    const ka = options.fifo
      ? a.created_at || ""
      : a.expiration_date || "9999-12-31";
    const kb = options.fifo
      ? b.created_at || ""
      : b.expiration_date || "9999-12-31";
    return ka.localeCompare(kb) || Number(a.id) - Number(b.id);
  });
  let remaining = quantity;
  const plan: { batch: T; quantity: number }[] = [];
  for (const batch of candidates) {
    const take = Math.min(Number(batch.quantity), remaining);
    if (take) plan.push({ batch, quantity: take });
    remaining -= take;
    if (!remaining) break;
  }
  if (remaining)
    domainError(
      `Saldo utilizável insuficiente nos lotes: faltam ${remaining} unidades. Confira vencimentos e localização.`,
      "INSUFFICIENT_USABLE_STOCK",
      422,
    );
  return plan;
}

export function assertDate(value: unknown, label = "Data"): string {
  const day = String(value ?? "").slice(0, 10);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    !Number.isFinite(Date.parse(day + "T12:00:00Z")) ||
    new Date(day + "T12:00:00Z").toISOString().slice(0, 10) !== day
  )
    domainError(`${label} inválida.`);
  return day;
}

export function overlaps(
  start: string,
  end: string,
  otherStart: string,
  otherEnd: string,
): boolean {
  return start < otherEnd && end > otherStart;
}
