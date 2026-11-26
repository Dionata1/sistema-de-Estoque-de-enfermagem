ALTER TABLE "users" ADD COLUMN "is_owner" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "users_single_owner_uidx" ON "users" USING btree ("is_owner") WHERE "users"."is_owner";--> statement-breakpoint
-- ===========================================================================
-- PROPRIETÁRIO PROTEGIDO (OWNER)
-- ===========================================================================
-- A condição é persistida em users.is_owner e o índice parcial acima garante
-- que exista NO MÁXIMO UM proprietário. O papel continua ADMIN: login, senha,
-- hash bcrypt, JWT, sessões e session_version NÃO são alterados por esta
-- migration (nenhuma linha é excluída e nenhuma senha é reescrita).
--
-- A associação à conta institucional só acontece quando a identidade é
-- inequívoca: exatamente UMA conta ativa, com papel ADMIN, e-mail igual a
-- admin@ceet.edu.br e senha já armazenada como hash bcrypt. Se não houver
-- correspondência única, a migration termina com aviso e não altera ninguém —
-- a atribuição deve então ser feita manualmente após conferência.
--
-- Reversível: execute db/migrations/0010_owner_principal_down.sql.
-- Antes de aplicar em produção, faça cópia completa (npm run backup).
DO $$
DECLARE
  matched integer;
BEGIN
  SELECT count(*)::integer INTO matched
  FROM "users"
  WHERE lower(btrim("email")) = 'admin@ceet.edu.br'
    AND "role" = 'ADMIN'
    AND "status" = 'Ativo'
    AND "active" = true
    AND "password" LIKE '$2%';

  IF matched = 1 THEN
    UPDATE "users"
       SET "is_owner" = true
     WHERE lower(btrim("email")) = 'admin@ceet.edu.br'
       AND "role" = 'ADMIN'
       AND "status" = 'Ativo'
       AND "active" = true
       AND "password" LIKE '$2%';
    RAISE NOTICE 'OWNER protegido associado a admin@ceet.edu.br.';
  ELSE
    RAISE WARNING 'OWNER nao atribuido: esperada 1 conta ADMIN ativa admin@ceet.edu.br com hash bcrypt; encontradas %. Atribua is_owner manualmente apos conferir a identidade.', matched;
  END IF;
END $$;
