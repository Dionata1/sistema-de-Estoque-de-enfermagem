/**
 * CEET Estoque de Enfermagem - Schema PostgreSQL (Drizzle ORM)
 * Etapa 1: Fundação PostgreSQL (Neon).
 *
 * Decisões de modelagem:
 * - Nomes de COLUNA = nomes de CAMPO do contrato da API (/api/v1/*, src/types.ts),
 *   para que a futura Etapa 3 possa ligar os endpoints às queries sem mapeamento.
 * - Datas/horários são TEXT (ISO 8601) para preservar o contrato histórico da API.
 * - Estruturas aninhadas (items, attachments,
 *   imagens, galerias) usam JSONB para preservar o contrato JSON atual.
 * - PKs são INTEGER explícitas (o drizzle não modela sequence), mas cada `id` tem
 *   `DEFAULT nextval('<tabela>_id_seq')` criado na migration 0004: quem insere
 *   deixa o banco gerar o número, e os IDs já existentes foram preservados.
 * - CHAVES NATURAIS são garantidas por índices UNIQUE (ver cada tabela). São a
 *   defesa final contra cadastro duplicado — inclusive quando duas requisições
 *   chegam ao mesmo tempo, caso em que um `if (existing)` na aplicação falha.
 *   Os índices comparam com normalização (lower/btrim, só dígitos em CNPJ e
 *   código de barras) e são PARCIAIS quando a coluna é opcional.
 */

import {
  pgTable,
  text,
  integer,
  bigint,
  bigserial,
  index,
  doublePrecision,
  jsonb,
  boolean,
  customType,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import type { SQLWrapper } from "drizzle-orm";

/**
 * Reduz um CNPJ aos seus dígitos, de forma IMMUTABLE (aceita em índice).
 * Espelha a normalização já usada no cadastro ("só dígitos"), de modo que
 * "12.345.678/0001-99" e "12345678000199" representem o mesmo fornecedor.
 * Devolve NULL quando não sobra nenhum dígito (ex.: "S/N"), e o índice parcial
 * usa esse NULL para ignorar registros sem CNPJ real.
 */
const cnpjDigits = (col: SQLWrapper) =>
  sql`NULLIF(regexp_replace(${col}, '[^0-9]', '', 'g'), '')`;

/** Coluna de texto normalizada para comparação sem caixa e sem espaços nas pontas. */
const normText = (col: SQLWrapper) => sql`lower(btrim(${col}))`;

/**
 * COALESCE para colunas opcionais em chaves compostas: sem isso o PostgreSQL
 * trataria dois NULLs como DISTINTOS e a mesma linha poderia ser cadastrada
 * várias vezes (ex.: duas "Sala 01" sem bloco/ sala informados).
 */
const normOptional = (col: SQLWrapper) =>
  sql`COALESCE(lower(btrim(${col})), '')`;

/** Coluna bytea (BLOB) — drizzle 0.45 não expõe bytea() no pg-core; usamos customType. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
  toDriver(value: Buffer): Buffer {
    return value;
  },
  fromDriver(value: Buffer): Buffer {
    return value;
  },
});

// ---------------------------------------------------------------------------
// 1. users
// ---------------------------------------------------------------------------
export const users = pgTable(
  "users",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    role: text("role").notNull(),
    cpf: text("cpf"),
    registration_number: text("registration_number"),
    phone: text("phone"),
    department: text("department"),
    function_title: text("function_title"),
    user_type: text("user_type"),
    status: text("status").notNull(),
    active: boolean("active").notNull().default(true),
    created_at: text("created_at").notNull(),
    last_login: text("last_login"),
    password: text("password"),
    temporary_password: text("temporary_password"),
    must_change_password: boolean("must_change_password"),
    notes: text("notes"),
    photo_url: text("photo_url"),
    failed_attempts: integer("failed_attempts"),
    locked_until: text("locked_until"),
    last_password_change: text("last_password_change"),
    permissions: jsonb("permissions"), // string[]
    is_owner: boolean("is_owner").notNull().default(false),
  },
  (table) => [
    // O e-mail institucional identifica a conta: "Ana@CEET.br", " ana@ceet.br "
    // e "ANA@CEET.BR" são a MESMA pessoa e não podem virar contas distintas.
    uniqueIndex("users_email_lower_btrim_uidx").on(normText(table.email)),
    // Somente UMA conta pode ser o proprietário protegido. O índice parcial é a
    // garantia definitiva no banco, mesmo que alguma API tente contornar a regra.
    uniqueIndex("users_single_owner_uidx")
      .on(table.is_owner)
      .where(sql`${table.is_owner}`),
  ],
);

// ---------------------------------------------------------------------------
// 2. categories
// ---------------------------------------------------------------------------
export const categories = pgTable(
  "categories",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    color: text("color").notNull().default(""),
    icon: text("icon").notNull().default(""),
    active: boolean("active").notNull().default(true),
    created_at: text("created_at").notNull(),
  },
  (table) => [
    // Uma categoria é identificada pelo nome: "EPI", " epi " e "EPI " colidem.
    // Vale também para as inativas, porque o DELETE é soft-delete (active=false)
    // e a linha continua no banco ocupando a chave.
    uniqueIndex("categories_name_lower_btrim_uidx").on(normText(table.name)),
  ],
);

// ---------------------------------------------------------------------------
// 3. manufacturers
// ---------------------------------------------------------------------------
// UNIQUE no nome normalizado (LOWER(BTRIM(name))): "Fabricante ABC",
// " fabricante abc " e "FABRICANTE ABC" são o MESMO fabricante.
// A constraint no PostgreSQL é a garantia definitiva contra duplicidade —
// inclusive sob duplo clique / requisições simultâneas, situação em que uma
// verificação `if (existing)` na aplicação não segura (race condition).
export const manufacturers = pgTable(
  "manufacturers",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    name: text("name").notNull(),
    cnpj: text("cnpj"),
    phone: text("phone"),
    email: text("email"),
    address: text("address"),
    country: text("country"),
    active: boolean("active").notNull().default(true),
  },
  (table) => [
    uniqueIndex("manufacturers_name_lower_btrim_uidx").on(
      sql`lower(btrim(${table.name}))`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. suppliers
// ---------------------------------------------------------------------------
export const suppliers = pgTable(
  "suppliers",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    corporate_name: text("corporate_name").notNull(),
    trade_name: text("trade_name").notNull(),
    cnpj: text("cnpj").notNull(),
    phone: text("phone"),
    email: text("email"),
    address: text("address"),
    active: boolean("active").notNull().default(true),
  },
  (table) => [
    // A razão social identifica a empresa (RN-010): "Fornecedor ABC LTDA",
    // " fornecedor abc ltda " e "FORNECEDOR ABC LTDA" são a mesma empresa.
    uniqueIndex("suppliers_corporate_name_lower_btrim_uidx").on(
      normText(table.corporate_name),
    ),
    // O CNPJ (só dígitos) é a identidade legal da empresa: duas linhas com o
    // mesmo CNPJ são a mesma empresa mesmo com nomes escritos de formas
    // diferentes. Índice PARCIAL para não bloquear registros sem CNPJ real
    // (ex.: "S/N", que fica sem dígitos).
    uniqueIndex("suppliers_cnpj_digits_uidx")
      .on(cnpjDigits(table.cnpj))
      .where(sql`${cnpjDigits(table.cnpj)} IS NOT NULL`),
  ],
);

// ---------------------------------------------------------------------------
// 5. units
// ---------------------------------------------------------------------------
export const units = pgTable(
  "units",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    name: text("name").notNull(),
    abbreviation: text("abbreviation").notNull(),
  },
  (table) => [
    // A abreviatura é o código curto usado nos documentos ("UN", "CX", "mL"):
    // duas unidades com a mesma sigla exibem a mesma informação e são a mesma.
    uniqueIndex("units_abbreviation_lower_btrim_uidx").on(
      normText(table.abbreviation),
    ),
    // E o nome por extenso identifica a medida ("Unidade", "Caixa", "Mililitro").
    uniqueIndex("units_name_lower_btrim_uidx").on(normText(table.name)),
  ],
);

// ---------------------------------------------------------------------------
// 6. products
// ---------------------------------------------------------------------------
export const products = pgTable(
  "products",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    category_id: bigint("category_id", { mode: "number" })
      .notNull()
      .references(() => categories.id),
    manufacturer_id: bigint("manufacturer_id", { mode: "number" })
      .notNull()
      .references(() => manufacturers.id),
    supplier_id: bigint("supplier_id", { mode: "number" }).references(
      () => suppliers.id,
    ),
    unit_id: bigint("unit_id", { mode: "number" })
      .notNull()
      .references(() => units.id),
    minimum_stock: integer("minimum_stock").notNull().default(0),
    current_stock: integer("current_stock").notNull().default(0),
    location: text("location"),
    location_id: bigint("location_id", { mode: "number" }).references(
      () => locations.id,
    ),
    simulation_only: boolean("simulation_only").notNull().default(false),
    barcode: text("barcode"),
    qr_code: text("qr_code"),
    image: text("image"),
    attachments: jsonb("attachments"), // Attachment[]
    active: boolean("active").notNull().default(true),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (table) => [
    // RN-001: o código do produto é único. A garantia definitiva é este índice
    // — a checagem `if (existing)` do POST não segura duplo clique nem duas
    // requisições simultâneas.
    uniqueIndex("products_code_lower_btrim_uidx").on(normText(table.code)),
    // Código de barras identifica o item físico: dois produtos com o mesmo
    // código de barras são o mesmo item. Índice PARCIAL porque a coluna é
    // opcional (produtos sem código não devem se bloquear entre si).
    uniqueIndex("products_barcode_digits_uidx")
      .on(cnpjDigits(table.barcode))
      .where(sql`${cnpjDigits(table.barcode)} IS NOT NULL`),
  ],
);

// ---------------------------------------------------------------------------
// 7. batches
// ---------------------------------------------------------------------------
export const batches = pgTable(
  "batches",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    batch_number: text("batch_number").notNull(),
    manufacturing_date: text("manufacturing_date").notNull(),
    expiration_date: text("expiration_date").notNull(),
    quantity: integer("quantity").notNull().default(0),
    product_id: bigint("product_id", { mode: "number" })
      .notNull()
      .references(() => products.id),
    location_id: bigint("location_id", { mode: "number" }).references(
      () => locations.id,
    ),
    unit_cost: doublePrecision("unit_cost").notNull().default(0),
    created_at: text("created_at").notNull(),
  },
  (table) => [
    // O lote é identificado pelo par (produto, número do lote): o mesmo número
    // pode existir em produtos diferentes, mas dentro de um produto é o mesmo
    // lote e precisa ser único (é o que o consumo FEFO/FIFO assume).
    uniqueIndex("batches_product_batch_location_uidx").on(
      table.product_id,
      normText(table.batch_number),
      sql`COALESCE(${table.location_id}, 0)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 8. movements (StockMovement)
// ---------------------------------------------------------------------------
export const movements = pgTable("movements", {
  id: bigint("id", { mode: "number" }).primaryKey(),
  movement_type: text("movement_type").notNull(), // ENTRADA | SAIDA | AJUSTE | INVENTARIO
  product_id: bigint("product_id", { mode: "number" })
    .notNull()
    .references(() => products.id),
  product_name: text("product_name").notNull(),
  product_code: text("product_code").notNull(),
  quantity: integer("quantity").notNull(),
  balance_before: integer("balance_before").notNull().default(0),
  balance_after: integer("balance_after").notNull().default(0),
  user_id: bigint("user_id", { mode: "number" })
    .notNull()
    .references(() => users.id),
  user_name: text("user_name").notNull(),
  reason: text("reason"),
  batch_number: text("batch_number"),
  batch_id: bigint("batch_id", { mode: "number" }).references(() => batches.id),
  source_entry_id: bigint("source_entry_id", { mode: "number" }).references(() => entries.id),
  created_at: text("created_at").notNull(),
}, (t) => [
  index("movements_batch_id_idx").on(t.batch_id),
  index("movements_source_entry_id_idx").on(t.source_entry_id),
]);

// ---------------------------------------------------------------------------
// 9. entries (StockEntry)
// ---------------------------------------------------------------------------
export const entries = pgTable("entries", {
  id: bigint("id", { mode: "number" }).primaryKey(),
  supplier_id: bigint("supplier_id", { mode: "number" })
    .notNull()
    .references(() => suppliers.id),
  supplier_name: text("supplier_name"),
  invoice_number: text("invoice_number").notNull(),
  user_id: bigint("user_id", { mode: "number" })
    .notNull()
    .references(() => users.id),
  user_name: text("user_name"),
  received_at: text("received_at").notNull(),
  observations: text("observations"),
  items: jsonb("items").notNull(), // StockEntryItem[]
});

// ---------------------------------------------------------------------------
// 10. outputs (StockOutput)
// ---------------------------------------------------------------------------
export const outputs = pgTable("outputs", {
  id: bigint("id", { mode: "number" }).primaryKey(),
  destination_sector: text("destination_sector").notNull(),
  reason: text("reason").notNull(),
  user_id: bigint("user_id", { mode: "number" })
    .notNull()
    .references(() => users.id),
  user_name: text("user_name"),
  output_date: text("output_date").notNull(),
  items: jsonb("items").notNull(), // StockOutputItem[]
});

// ---------------------------------------------------------------------------
// 11. inventories (Inventory)
// ---------------------------------------------------------------------------
export const inventories = pgTable("inventories", {
  id: bigint("id", { mode: "number" }).primaryKey(),
  inventory_date: text("inventory_date").notNull(),
  responsible_user: text("responsible_user").notNull(),
  user_id: bigint("user_id", { mode: "number" })
    .notNull()
    .references(() => users.id),
  observations: text("observations"),
  items: jsonb("items").notNull(), // InventoryItem[]
});

// ---------------------------------------------------------------------------
// 12. settings (singleton - doc único "current")
// ---------------------------------------------------------------------------
export const settings = pgTable("settings", {
  id: bigint("id", { mode: "number" }).primaryKey().default(1),
  institution_name: text("institution_name").notNull(),
  logo: text("logo").notNull().default(""),
  theme: text("theme").notNull().default("light"), // light | dark | system
  expiration_alert_days: integer("expiration_alert_days").notNull().default(30),
  backup_retention_days: integer("backup_retention_days").notNull().default(30),
  fifo_mode: boolean("fifo_mode").notNull().default(true),
  session_version: integer("session_version").notNull().default(0),
});

// ---------------------------------------------------------------------------
// 13. audit_logs (AuditLog)
// ---------------------------------------------------------------------------
export const auditLogs = pgTable("audit_logs", {
  id: bigint("id", { mode: "number" }).primaryKey(),
  user_id: bigint("user_id", { mode: "number" }).notNull(),
  user_name: text("user_name").notNull(),
  user_role: text("user_role").notNull(),
  ip: text("ip").notNull(),
  action: text("action").notNull(),
  entity: text("entity").notNull(),
  entity_id: text("entity_id"), // string | number
  details: text("details").notNull(),
  result: text("result").notNull().default("SUCESSO"), // SUCESSO | FALHA
  created_at: text("created_at").notNull(),
});

// ---------------------------------------------------------------------------
// 14. patrimonies (Patrimony)
// ---------------------------------------------------------------------------
export const patrimonies = pgTable(
  "patrimonies",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    patrimony_code: text("patrimony_code").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    category_id: bigint("category_id", { mode: "number" }).references(
      () => categories.id,
    ),
    manufacturer_id: bigint("manufacturer_id", { mode: "number" }).references(
      () => manufacturers.id,
    ),
    supplier_id: bigint("supplier_id", { mode: "number" }).references(
      () => suppliers.id,
    ),
    serial_number: text("serial_number"),
    acquisition_date: text("acquisition_date"),
    acquisition_value: doublePrecision("acquisition_value"),
    condition: text("condition").notNull(),
    status: text("status").notNull(),
    location_id: bigint("location_id", { mode: "number" }).references(
      () => locations.id,
    ),
    responsible_id: bigint("responsible_id", { mode: "number" }).references(
      () => users.id,
    ),
    image_url: text("image_url"),
    images: jsonb("images"), // string[]
    qr_code: text("qr_code"),
    attachments: jsonb("attachments"), // Attachment[]
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (table) => [
    // O código do patrimônio (PAT-00027) é a plaqueta do bem e não se repete.
    uniqueIndex("patrimonies_patrimony_code_lower_btrim_uidx").on(
      normText(table.patrimony_code),
    ),
    // O número de série do fabricante identifica a peça física: dois bens com
    // o mesmo nº de série são o mesmo bem. Índice PARCIAL porque a coluna é
    // opcional (bens sem série não devem se bloquear entre si).
    uniqueIndex("patrimonies_serial_number_lower_btrim_uidx")
      .on(normText(table.serial_number))
      .where(sql`${normText(table.serial_number)} <> ''`),
  ],
);

// ---------------------------------------------------------------------------
// 15. maintenances (Maintenance)
// ---------------------------------------------------------------------------
export const maintenances = pgTable("maintenances", {
  id: bigint("id", { mode: "number" }).primaryKey(),
  patrimony_id: bigint("patrimony_id", { mode: "number" })
    .notNull()
    .references(() => patrimonies.id),
  type: text("type").notNull(),
  priority: text("priority").notNull(),
  status: text("status").notNull(),
  reason: text("reason").notNull(),
  description: text("description"),
  send_date: text("send_date").notNull(),
  expected_return_date: text("expected_return_date"),
  actual_return_date: text("actual_return_date"),
  cost: doublePrecision("cost"),
  provider: text("provider"),
  responsible_id: bigint("responsible_id", { mode: "number" })
    .notNull()
    .references(() => users.id),
  observations: text("observations"),
  before_images: jsonb("before_images"), // string[]
  during_images: jsonb("during_images"), // string[]
  after_images: jsonb("after_images"), // string[]
  attachments: jsonb("attachments"), // Attachment[]
  created_at: text("created_at").notNull(),
});

// ---------------------------------------------------------------------------
// 16. locations (InstitutionalLocation)
// ---------------------------------------------------------------------------
export const locations = pgTable(
  "locations",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    name: text("name").notNull(),
    building: text("building"),
    room: text("room"),
    responsible_id: bigint("responsible_id", { mode: "number" }).references(
      () => users.id,
    ),
    active: boolean("active").notNull().default(true),
  },
  (table) => [
    // Uma localização é o par (nome, bloco, sala): "Sala 01" pode existir no Bloco
    // A e no Bloco B sem serem a mesma sala. O COALESCE evita que duas linhas
    // idênticas com bloco/sala vazios escapem da unicidade (NULL não colide
    // com NULL no PostgreSQL).
    uniqueIndex("locations_name_building_room_uidx").on(
      normOptional(table.name),
      normOptional(table.building),
      normOptional(table.room),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 17. students (Student)
// ---------------------------------------------------------------------------
export const students = pgTable(
  "students",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    name: text("name").notNull(),
    registration_number: text("registration_number").notNull(),
    class_id: bigint("class_id", { mode: "number" }).references(
      () => classGroups.id,
    ),
    course: text("course"),
    status: text("status").notNull().default("Ativo"),
    created_at: text("created_at").notNull(),
  },
  (table) => [
    // A matrícula identifica o estudante: dois alunos com a mesma matrícula
    // são o mesmo aluno, independentemente do nome digitado.
    uniqueIndex("students_registration_number_lower_btrim_uidx").on(
      normText(table.registration_number),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 18. class_groups (ClassGroup)
// ---------------------------------------------------------------------------
export const classGroups = pgTable(
  "class_groups",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    name: text("name").notNull(),
    course: text("course").notNull(),
    year: integer("year").notNull(),
    shift: text("shift").notNull(), // Matutino | Vespertino | Noturno | Integral
    status: text("status").notNull().default("Ativo"),
    created_at: text("created_at").notNull(),
  },
  (table) => [
    // Uma turma é o par (nome, ano, turno): "2º Enfermagem A" pode existir em
    // 2025 no matutino e em 2026 no vespertino sem serem a mesma turma.
    uniqueIndex("class_groups_name_year_shift_uidx").on(
      normText(table.name),
      table.year,
      normText(table.shift),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 19. lessons (Lesson)
// ---------------------------------------------------------------------------
export const lessons = pgTable("lessons", {
  id: bigint("id", { mode: "number" }).primaryKey(),
  title: text("title").notNull(),
  subject: text("subject").notNull(),
  class_id: bigint("class_id", { mode: "number" })
    .notNull()
    .references(() => classGroups.id),
  teacher_id: bigint("teacher_id", { mode: "number" })
    .notNull()
    .references(() => users.id),
  location_id: bigint("location_id", { mode: "number" })
    .notNull()
    .references(() => locations.id),
  date: text("date").notNull(),
  start_time: text("start_time").notNull(),
  end_time: text("end_time").notNull(),
  students_count: integer("students_count"),
  status: text("status").notNull(), // LessonStatus
  observations: text("observations"),
  items: jsonb("items").notNull(), // LessonItem[]
  created_at: text("created_at").notNull(),
});

// ---------------------------------------------------------------------------
// 20. loans (Loan)
// ---------------------------------------------------------------------------
export const loans = pgTable(
  "loans",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    loan_code: text("loan_code").notNull(),
    student_id: bigint("student_id", { mode: "number" }).references(
      () => students.id,
    ),
    teacher_id: bigint("teacher_id", { mode: "number" }).references(
      () => users.id,
    ),
    class_id: bigint("class_id", { mode: "number" }).references(
      () => classGroups.id,
    ),
    responsible_id: bigint("responsible_id", { mode: "number" })
      .notNull()
      .references(() => users.id),
    loan_date: text("loan_date").notNull(),
    expected_return_date: text("expected_return_date").notNull(),
    actual_return_date: text("actual_return_date"),
    status: text("status").notNull(), // LoanStatus
    observations: text("observations"),
    acknowledgement: jsonb("acknowledgement"),
    return_events: jsonb("return_events").notNull().default([]),
    items: jsonb("items").notNull(), // LoanItem[]
    created_at: text("created_at").notNull(),
  },
  (table) => [
    // O número do empréstimo (EMP-000125) é o identificador do documento e é
    // referenciado por ocorrências. Dois empréstimos com o mesmo número seriam
    // o mesmo empréstimo — é o que evita o registro duplicado do formulário.
    uniqueIndex("loans_loan_code_lower_btrim_uidx").on(
      normText(table.loan_code),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 21. occurrences (Occurrence)
// ---------------------------------------------------------------------------
export const occurrences = pgTable(
  "occurrences",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    occurrence_code: text("occurrence_code").notNull(),
    type: text("type").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    reported_by_id: bigint("reported_by_id", { mode: "number" })
      .notNull()
      .references(() => users.id),
    severity: text("severity").notNull(),
    status: text("status").notNull(),
    patrimony_id: bigint("patrimony_id", { mode: "number" }).references(
      () => patrimonies.id,
    ),
    product_id: bigint("product_id", { mode: "number" }).references(
      () => products.id,
    ),
    loan_id: bigint("loan_id", { mode: "number" }).references(() => loans.id),
    lesson_id: bigint("lesson_id", { mode: "number" }).references(
      () => lessons.id,
    ),
    images: jsonb("images"), // string[]
    attachments: jsonb("attachments"), // Attachment[]
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (table) => [
    // O número da ocorrência (OCR-123456) identifica o registro: registrar
    // duas vezes o mesmo número seria o mesmo registro duplicado.
    uniqueIndex("occurrences_occurrence_code_lower_btrim_uidx").on(
      normText(table.occurrence_code),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 22. support_tickets (SupportTicket)
// ---------------------------------------------------------------------------
export const supportTickets = pgTable(
  "support_tickets",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    ticket_number: text("ticket_number").notNull(),
    user_id: bigint("user_id", { mode: "number" })
      .notNull()
      .references(() => users.id),
    user_name: text("user_name").notNull(),
    category: text("category").notNull(),
    priority: text("priority").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    status: text("status").notNull(),
    attachments: jsonb("attachments"), // Attachment[]
    technician_id: bigint("technician_id", { mode: "number" }).references(
      () => users.id,
    ),
    technician_name: text("technician_name"),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull(),
    closed_at: text("closed_at"),
  },
  (table) => [
    // O número do chamado (SUP-2026-000001) é o identificador visível ao
    // usuário e o que referencia mensagens e acessos remotos.
    uniqueIndex("support_tickets_ticket_number_lower_btrim_uidx").on(
      normText(table.ticket_number),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 23. support_messages (SupportMessage)
// ---------------------------------------------------------------------------
export const supportMessages = pgTable("support_messages", {
  id: bigint("id", { mode: "number" }).primaryKey(),
  ticket_id: bigint("ticket_id", { mode: "number" })
    .notNull()
    .references(() => supportTickets.id),
  author_id: bigint("author_id", { mode: "number" })
    .notNull()
    .references(() => users.id),
  author_name: text("author_name").notNull(),
  author_role: text("author_role").notNull(),
  text: text("text").notNull(),
  attachments: jsonb("attachments"), // Attachment[]
  created_at: text("created_at").notNull(),
  read: boolean("read").notNull().default(false),
});

// ---------------------------------------------------------------------------
// 24. remote_access_requests (RemoteAccessRequest)
// ---------------------------------------------------------------------------
export const remoteAccessRequests = pgTable("remote_access_requests", {
  id: bigint("id", { mode: "number" }).primaryKey(),
  ticket_id: bigint("ticket_id", { mode: "number" })
    .notNull()
    .references(() => supportTickets.id),
  requester_id: bigint("requester_id", { mode: "number" })
    .notNull()
    .references(() => users.id),
  technician_id: bigint("technician_id", { mode: "number" })
    .notNull()
    .references(() => users.id),
  reason: text("reason").notNull(),
  status: text("status").notNull().default("PENDENTE"), // PENDENTE | AUTORIZADO | RECUSADO | CONCLUIDO
  created_at: text("created_at").notNull(),
  authorized_at: text("authorized_at"),
});

// ---------------------------------------------------------------------------
// 25. files (anexos) - bytea no próprio banco, download autenticado por auth/RBAC
// ---------------------------------------------------------------------------
export const files = pgTable("files", {
  id: bigint("id", { mode: "number" }).primaryKey(),
  name: text("name").notNull(),
  mime_type: text("mime_type").notNull(),
  size: integer("size").notNull(),
  content: bytea("content").notNull(),
  user_id: bigint("user_id", { mode: "number" })
    .notNull()
    .references(() => users.id),
  created_at: text("created_at").notNull(),
});

// ---------------------------------------------------------------------------
// RELAÇÕES (documentação + futuros joins tipados)
// ---------------------------------------------------------------------------

export const usersRelations = relations(users, ({ many }) => ({
  movements: many(movements),
  entries: many(entries),
  outputs: many(outputs),
  inventories: many(inventories),
  locations: many(locations),
  patrimonies: many(patrimonies),
  maintenances: many(maintenances),
  lessonsTaught: many(lessons, { relationName: "lessons_teacher" }),
  loansResponsible: many(loans, { relationName: "loans_responsible" }),
  loansTeacher: many(loans, { relationName: "loans_teacher" }),
  occurrencesReported: many(occurrences),
  supportTickets: many(supportTickets),
  supportMessages: many(supportMessages),
  remoteAccessRequestsRequester: many(remoteAccessRequests, {
    relationName: "rar_requester",
  }),
  remoteAccessRequestsTechnician: many(remoteAccessRequests, {
    relationName: "rar_technician",
  }),
}));

export const filesRelations = relations(files, ({ one }) => ({
  owner: one(users, {
    fields: [files.user_id],
    references: [users.id],
  }),
}));

export const categoriesRelations = relations(categories, ({ many }) => ({
  products: many(products),
  patrimonies: many(patrimonies),
}));

export const manufacturersRelations = relations(manufacturers, ({ many }) => ({
  products: many(products),
  patrimonies: many(patrimonies),
}));

export const suppliersRelations = relations(suppliers, ({ many }) => ({
  products: many(products),
  patrimonies: many(patrimonies),
  entries: many(entries),
}));

export const unitsRelations = relations(units, ({ many }) => ({
  products: many(products),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  category: one(categories, {
    fields: [products.category_id],
    references: [categories.id],
  }),
  manufacturer: one(manufacturers, {
    fields: [products.manufacturer_id],
    references: [manufacturers.id],
  }),
  supplier: one(suppliers, {
    fields: [products.supplier_id],
    references: [suppliers.id],
  }),
  unit: one(units, {
    fields: [products.unit_id],
    references: [units.id],
  }),
  location: one(locations, {
    fields: [products.location_id],
    references: [locations.id],
  }),
  batches: many(batches),
  movements: many(movements),
}));

export const batchesRelations = relations(batches, ({ one }) => ({
  product: one(products, {
    fields: [batches.product_id],
    references: [products.id],
  }),
}));

export const movementsRelations = relations(movements, ({ one }) => ({
  product: one(products, {
    fields: [movements.product_id],
    references: [products.id],
  }),
  user: one(users, {
    fields: [movements.user_id],
    references: [users.id],
  }),
}));

export const entriesRelations = relations(entries, ({ one }) => ({
  supplier: one(suppliers, {
    fields: [entries.supplier_id],
    references: [suppliers.id],
  }),
  user: one(users, {
    fields: [entries.user_id],
    references: [users.id],
  }),
}));

export const outputsRelations = relations(outputs, ({ one }) => ({
  user: one(users, {
    fields: [outputs.user_id],
    references: [users.id],
  }),
}));

export const inventoriesRelations = relations(inventories, ({ one }) => ({
  user: one(users, {
    fields: [inventories.user_id],
    references: [users.id],
  }),
}));

export const locationsRelations = relations(locations, ({ one, many }) => ({
  responsible: one(users, {
    fields: [locations.responsible_id],
    references: [users.id],
  }),
  products: many(products),
  patrimonies: many(patrimonies),
  lessons: many(lessons),
}));

export const classGroupsRelations = relations(classGroups, ({ many }) => ({
  students: many(students),
  lessons: many(lessons),
  loans: many(loans),
}));

export const studentsRelations = relations(students, ({ one, many }) => ({
  classGroup: one(classGroups, {
    fields: [students.class_id],
    references: [classGroups.id],
  }),
  loans: many(loans),
}));

export const lessonsRelations = relations(lessons, ({ one, many }) => ({
  classGroup: one(classGroups, {
    fields: [lessons.class_id],
    references: [classGroups.id],
  }),
  teacher: one(users, {
    fields: [lessons.teacher_id],
    references: [users.id],
    relationName: "lessons_teacher",
  }),
  location: one(locations, {
    fields: [lessons.location_id],
    references: [locations.id],
  }),
  occurrences: many(occurrences),
}));

export const loansRelations = relations(loans, ({ one, many }) => ({
  student: one(students, {
    fields: [loans.student_id],
    references: [students.id],
  }),
  teacher: one(users, {
    fields: [loans.teacher_id],
    references: [users.id],
    relationName: "loans_teacher",
  }),
  classGroup: one(classGroups, {
    fields: [loans.class_id],
    references: [classGroups.id],
  }),
  responsible: one(users, {
    fields: [loans.responsible_id],
    references: [users.id],
    relationName: "loans_responsible",
  }),
  occurrences: many(occurrences),
}));

export const patrimoniesRelations = relations(patrimonies, ({ one, many }) => ({
  category: one(categories, {
    fields: [patrimonies.category_id],
    references: [categories.id],
  }),
  manufacturer: one(manufacturers, {
    fields: [patrimonies.manufacturer_id],
    references: [manufacturers.id],
  }),
  supplier: one(suppliers, {
    fields: [patrimonies.supplier_id],
    references: [suppliers.id],
  }),
  location: one(locations, {
    fields: [patrimonies.location_id],
    references: [locations.id],
  }),
  responsible: one(users, {
    fields: [patrimonies.responsible_id],
    references: [users.id],
  }),
  maintenances: many(maintenances),
  occurrences: many(occurrences),
}));

export const maintenancesRelations = relations(maintenances, ({ one }) => ({
  patrimony: one(patrimonies, {
    fields: [maintenances.patrimony_id],
    references: [patrimonies.id],
  }),
  responsible: one(users, {
    fields: [maintenances.responsible_id],
    references: [users.id],
  }),
}));

export const occurrencesRelations = relations(occurrences, ({ one }) => ({
  reportedBy: one(users, {
    fields: [occurrences.reported_by_id],
    references: [users.id],
  }),
  patrimony: one(patrimonies, {
    fields: [occurrences.patrimony_id],
    references: [patrimonies.id],
  }),
  product: one(products, {
    fields: [occurrences.product_id],
    references: [products.id],
  }),
  loan: one(loans, {
    fields: [occurrences.loan_id],
    references: [loans.id],
  }),
  lesson: one(lessons, {
    fields: [occurrences.lesson_id],
    references: [lessons.id],
  }),
}));

export const supportTicketsRelations = relations(
  supportTickets,
  ({ one, many }) => ({
    user: one(users, {
      fields: [supportTickets.user_id],
      references: [users.id],
    }),
    technician: one(users, {
      fields: [supportTickets.technician_id],
      references: [users.id],
    }),
    messages: many(supportMessages),
    remoteAccessRequests: many(remoteAccessRequests),
  }),
);

export const supportMessagesRelations = relations(
  supportMessages,
  ({ one }) => ({
    ticket: one(supportTickets, {
      fields: [supportMessages.ticket_id],
      references: [supportTickets.id],
    }),
    author: one(users, {
      fields: [supportMessages.author_id],
      references: [users.id],
    }),
  }),
);

export const remoteAccessRequestsRelations = relations(
  remoteAccessRequests,
  ({ one }) => ({
    ticket: one(supportTickets, {
      fields: [remoteAccessRequests.ticket_id],
      references: [supportTickets.id],
    }),
    requester: one(users, {
      fields: [remoteAccessRequests.requester_id],
      references: [users.id],
      relationName: "rar_requester",
    }),
    technician: one(users, {
      fields: [remoteAccessRequests.technician_id],
      references: [users.id],
      relationName: "rar_technician",
    }),
  }),
);
export const operationRecords = pgTable(
  "operation_records",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    status: text("status").notNull().default("Ativo"),
    data: jsonb("data").notNull().default({}),
    created_by: bigint("created_by", { mode: "number" })
      .notNull()
      .references(() => users.id),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (t) => [index("operation_records_kind_status_idx").on(t.kind, t.status)],
);
export const notificationDeliveries = pgTable("notification_deliveries", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  notification_key: text("notification_key").notNull().unique(),
  user_id: bigint("user_id", { mode: "number" })
    .notNull()
    .references(() => users.id),
  subject: text("subject").notNull(),
  status: text("status").notNull(),
  error: text("error"),
  created_at: text("created_at").notNull(),
});
export const backupRestoreSessions = pgTable("backup_restore_sessions", {
  id: text("id").primaryKey(),
  user_id: bigint("user_id", { mode: "number" })
    .notNull()
    .references(() => users.id),
  payload: jsonb("payload").notNull(),
  expires_at: text("expires_at").notNull(),
});
export const backupRestoreChunks = pgTable(
  "backup_restore_chunks",
  {
    session_id: text("session_id")
      .notNull()
      .references(() => backupRestoreSessions.id, { onDelete: "cascade" }),
    file_id: bigint("file_id", { mode: "number" }).notNull(),
    chunk_index: integer("chunk_index").notNull(),
    content: bytea("content").notNull(),
  },
  (t) => [
    uniqueIndex("backup_restore_chunk_unique").on(
      t.session_id,
      t.file_id,
      t.chunk_index,
    ),
  ],
);
