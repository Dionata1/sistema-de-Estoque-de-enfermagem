-- Rastreamento explícito da origem da movimentação e do lote.
ALTER TABLE movements
  ADD COLUMN IF NOT EXISTS batch_id bigint REFERENCES batches(id),
  ADD COLUMN IF NOT EXISTS source_entry_id bigint REFERENCES entries(id) ON DELETE SET NULL;

-- Vincula movimentações antigas somente quando a combinação de usuário,
-- instante, documento, produto e quantidade identifica uma única entrada.
UPDATE movements AS m
SET source_entry_id = e.id
FROM entries AS e
WHERE m.source_entry_id IS NULL
  AND m.movement_type = 'ENTRADA'
  AND m.user_id = e.user_id
  AND m.created_at = e.received_at
  AND m.reason LIKE 'Entrada NF ' || e.invoice_number || ';%'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(e.items) AS item
    WHERE (item->>'product_id')::bigint = m.product_id
      AND (item->>'quantity')::integer = m.quantity
      AND (NULLIF(item->>'batch_number', '') IS NULL OR item->>'batch_number' = m.batch_number)
  )
  AND (
    SELECT COUNT(*) FROM entries AS candidate
    WHERE candidate.user_id = m.user_id
      AND candidate.received_at = m.created_at
      AND m.reason LIKE 'Entrada NF ' || candidate.invoice_number || ';%'
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(candidate.items) AS item
        WHERE (item->>'product_id')::bigint = m.product_id
          AND (item->>'quantity')::integer = m.quantity
          AND (NULLIF(item->>'batch_number', '') IS NULL OR item->>'batch_number' = m.batch_number)
      )
  ) = 1;

-- O lote também é preenchido apenas quando a chave produto+lote+local é única.
UPDATE movements AS m
SET batch_id = b.id
FROM batches AS b
WHERE m.batch_id IS NULL
  AND m.movement_type = 'ENTRADA'
  AND m.source_entry_id IS NOT NULL
  AND b.product_id = m.product_id
  AND lower(btrim(b.batch_number)) = lower(btrim(m.batch_number))
  AND (SELECT COUNT(*) FROM batches AS bx
       WHERE bx.product_id = m.product_id
         AND lower(btrim(bx.batch_number)) = lower(btrim(m.batch_number))) = 1;

CREATE INDEX IF NOT EXISTS movements_batch_id_idx ON movements(batch_id);
CREATE INDEX IF NOT EXISTS movements_source_entry_id_idx ON movements(source_entry_id);
