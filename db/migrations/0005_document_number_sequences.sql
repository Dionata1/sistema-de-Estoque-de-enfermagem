-- ===========================================================================
-- NÚMEROS DE DOCUMENTO POR SEQUÊNCIA (empréstimo, ocorrência, chamado)
-- ===========================================================================
-- A migration 0004 tornou única a coluna do número do documento
-- (loans_loan_code, occurrences_occurrence_code, support_tickets_ticket_number).
-- Só que a aplicação gerava esses números assim:
--
--   loans / occurrences : 'EMP-' || Date.now().slice(-6)   (no navegador)
--   support_tickets     : 'SUP-' || ano || (linhas + 1)   (no servidor)
--
-- Os dois jeitos colidem — e a colisão passou a ser um PROBLEMA: o índice UNIQUE
-- agora RECUSA um cadastro legítimo. Um 'Date.now()' repetido no mesmo
-- milissegundo, ou dois chamados abertos depois de uma exclusão (a contagem
-- "linhas + 1" volta), fazem o usuário tentar registrar algo novo e receber
-- "já existe".
--
-- Aqui cada número passa a vir de uma SEQUÊNCIA do próprio PostgreSQL: o
-- próximo número é reservado dentro da transação, sem colisão e sem lock. As
-- sequences são globais (não reiniciam a cada ano), o que só reforça a
-- unicidade do número completo, já que o ano faz parte do texto.
--
-- Cada sequence começa ACIMA do maior sufixo numérico já existente, para que
-- esta migration possa ser aplicada sobre um banco que já tem documentos. Nenhuma
-- linha é alterada e nenhum ID é reescrito.
CREATE SEQUENCE IF NOT EXISTS "loans_code_seq" AS bigint START WITH 1 INCREMENT BY 1;--> statement-breakpoint
CREATE SEQUENCE IF NOT EXISTS "occurrences_code_seq" AS bigint START WITH 1 INCREMENT BY 1;--> statement-breakpoint
CREATE SEQUENCE IF NOT EXISTS "support_tickets_code_seq" AS bigint START WITH 1 INCREMENT BY 1;--> statement-breakpoint
DO $$
DECLARE
  loans_max        bigint;
  occurrences_max  bigint;
  tickets_max      bigint;
BEGIN
  -- Suffix numérico = dígitos do FIM do número ("EMP-000123" -> 123).
  SELECT COALESCE(MAX(NULLIF(substring("loan_code" from '[0-9]+$'), '')::bigint), 0)
    INTO loans_max FROM "loans";
  SELECT COALESCE(MAX(NULLIF(substring("occurrence_code" from '[0-9]+$'), '')::bigint), 0)
    INTO occurrences_max FROM "occurrences";
  SELECT COALESCE(MAX(NULLIF(substring("ticket_number" from '[0-9]+$'), '')::bigint), 0)
    INTO tickets_max FROM "support_tickets";

  -- is_called = true: o próximo nextval() devolve o maior + 1.
  PERFORM setval('loans_code_seq', GREATEST(loans_max, 0) + 1, loans_max > 0);
  PERFORM setval('occurrences_code_seq', GREATEST(occurrences_max, 0) + 1, occurrences_max > 0);
  PERFORM setval('support_tickets_code_seq', GREATEST(tickets_max, 0) + 1, tickets_max > 0);
END $$;
