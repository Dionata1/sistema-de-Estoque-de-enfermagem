-- Impede o cadastro repetido do mesmo fabricante: o nome é único quando
-- normalizado com LOWER + BTRIM, ou seja, "Fabricante ABC", " fabricante abc "
-- e "FABRICANTE ABC" colidem. Esta é a garantia DEFINITIVA contra duplicidade
-- (um "if (existing)" na aplicação não segura duas requisições simultâneas).
--
-- PRÉ-REQUISITO: se já existirem fabricantes duplicados, esta migration falha
-- (comportamento desejado — o erro é explícito e nada é apagado
-- silenciosamente). Resolva antes com o script auditável:
--   npm run db:dedupe-manufacturers
CREATE UNIQUE INDEX "manufacturers_name_lower_btrim_uidx" ON "manufacturers" USING btree (lower(btrim("name")));
