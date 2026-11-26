-- REVERSÃO da migration 0010_owner_principal (NÃO faz parte do journal do Drizzle).
-- Uso: aplicar somente após decidir, com segurança, que o proprietário protegido
-- deve deixar de existir. Não altera senhas, papéis, sessões nem dados de estoque.
--
-- psql "$DATABASE_URL" -f db/migrations/0010_owner_principal_down.sql

UPDATE "users" SET "is_owner" = false WHERE "is_owner" = true;
DROP INDEX IF EXISTS "users_single_owner_uidx";
ALTER TABLE "users" DROP COLUMN IF EXISTS "is_owner";
