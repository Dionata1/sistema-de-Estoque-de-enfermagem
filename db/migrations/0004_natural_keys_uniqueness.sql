CREATE UNIQUE INDEX "batches_product_batch_uidx" ON "batches" USING btree ("product_id",lower(btrim("batch_number")));--> statement-breakpoint
CREATE UNIQUE INDEX "categories_name_lower_btrim_uidx" ON "categories" USING btree (lower(btrim("name")));--> statement-breakpoint
CREATE UNIQUE INDEX "class_groups_name_year_shift_uidx" ON "class_groups" USING btree (lower(btrim("name")),"year",lower(btrim("shift")));--> statement-breakpoint
CREATE UNIQUE INDEX "loans_loan_code_lower_btrim_uidx" ON "loans" USING btree (lower(btrim("loan_code")));--> statement-breakpoint
CREATE UNIQUE INDEX "locations_name_building_room_uidx" ON "locations" USING btree (COALESCE(lower(btrim("name")), ''),COALESCE(lower(btrim("building")), ''),COALESCE(lower(btrim("room")), ''));--> statement-breakpoint
CREATE UNIQUE INDEX "occurrences_occurrence_code_lower_btrim_uidx" ON "occurrences" USING btree (lower(btrim("occurrence_code")));--> statement-breakpoint
CREATE UNIQUE INDEX "patrimonies_patrimony_code_lower_btrim_uidx" ON "patrimonies" USING btree (lower(btrim("patrimony_code")));--> statement-breakpoint
CREATE UNIQUE INDEX "patrimonies_serial_number_lower_btrim_uidx" ON "patrimonies" USING btree (lower(btrim("serial_number"))) WHERE lower(btrim("patrimonies"."serial_number")) <> '';--> statement-breakpoint
CREATE UNIQUE INDEX "products_code_lower_btrim_uidx" ON "products" USING btree (lower(btrim("code")));--> statement-breakpoint
CREATE UNIQUE INDEX "products_barcode_digits_uidx" ON "products" USING btree (NULLIF(regexp_replace("barcode", '[^0-9]', '', 'g'), '')) WHERE NULLIF(regexp_replace("products"."barcode", '[^0-9]', '', 'g'), '') IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "students_registration_number_lower_btrim_uidx" ON "students" USING btree (lower(btrim("registration_number")));--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_corporate_name_lower_btrim_uidx" ON "suppliers" USING btree (lower(btrim("corporate_name")));--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_cnpj_digits_uidx" ON "suppliers" USING btree (NULLIF(regexp_replace("cnpj", '[^0-9]', '', 'g'), '')) WHERE NULLIF(regexp_replace("suppliers"."cnpj", '[^0-9]', '', 'g'), '') IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "support_tickets_ticket_number_lower_btrim_uidx" ON "support_tickets" USING btree (lower(btrim("ticket_number")));--> statement-breakpoint
CREATE UNIQUE INDEX "units_abbreviation_lower_btrim_uidx" ON "units" USING btree (lower(btrim("abbreviation")));--> statement-breakpoint
CREATE UNIQUE INDEX "units_name_lower_btrim_uidx" ON "units" USING btree (lower(btrim("name")));--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_btrim_uidx" ON "users" USING btree (lower(btrim("email")));
-- ===========================================================================
-- ATRIBUIÇÃO DE ID PELO BANCO (sequences) — elimina o max(id)+1
-- ===========================================================================
-- Até aqui os IDs eram calculados pela aplicação com max(id)+1. Isso obriga o
-- servidor a "adivinhar" o próximo ID: em dois computadores criando linhas ao
-- mesmo tempo, os dois calculam o mesmo valor e um cadastro é perdido (ou
-- sobrescreve o outro). A sequência do PostgreSQL resolve o número dentro de
-- uma transação, sem lock artificial e sem colisão.
--
-- A coluna `id` continua INTEGER explícita e os IDs já existentes são
-- preservados: a sequência é criada e posicionada logo após o maior id atual
-- (setval com is_called = true), então o próximo nextval() devolve MAX(id)+1.
-- Quando o INSERT ainda informa `id` explicitamente, o DEFAULT é ignorado — a
-- aplicação continua podendo importar ids previamente gravados.
--
-- Tabelas sem chave natural própria (movements, entries, outputs, inventories,
-- maintenances, lessons, support_messages, remote_access_requests, files,
-- settings, audit_logs) também recebem sequência: o requisito vale para TODA
-- criação de linha, não só para as tabelas com unicidade.
DO $$
DECLARE
  t       text;
  seq     text;
  max_id  bigint;
  tables_to_sequence text[] := ARRAY[
    'users', 'categories', 'manufacturers', 'suppliers', 'units', 'products',
    'batches', 'movements', 'entries', 'outputs', 'inventories', 'settings',
    'audit_logs', 'patrimonies', 'maintenances', 'locations', 'students',
    'class_groups', 'lessons', 'loans', 'occurrences', 'support_tickets',
    'support_messages', 'remote_access_requests', 'files'
  ];
BEGIN
  FOREACH t IN ARRAY tables_to_sequence LOOP
    seq := t || '_id_seq';
    EXECUTE format('CREATE SEQUENCE IF NOT EXISTS %I AS bigint START WITH 1 INCREMENT BY 1', seq);
    EXECUTE format('SELECT COALESCE(MAX("id"), 0) FROM %I', t) INTO max_id;
    IF max_id > 0 THEN
      -- is_called = true: o próximo nextval() devolve max_id + 1.
      EXECUTE format('SELECT setval(%L, %L, true)', seq, max_id);
    ELSE
      -- Tabela vazia: o próximo nextval() devolve 1.
      EXECUTE format('SELECT setval(%L, 1, false)', seq);
    END IF;
    EXECUTE format('ALTER TABLE %I ALTER COLUMN "id" SET DEFAULT nextval(%L)', t, seq);
    EXECUTE format('ALTER SEQUENCE %I OWNED BY %I."id"', seq, t);
  END LOOP;
END $$;