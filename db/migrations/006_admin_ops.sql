-- Phase 7: admin completion.

-- Real time plus the virtual clock's offset (DESIGN s4.3).
CREATE FUNCTION virtual_now() RETURNS timestamptz LANGUAGE sql STABLE AS
  $$ SELECT now() + make_interval(secs => (SELECT offset_ms FROM clock WHERE id = 1) / 1000.0) $$;

-- Admin pages show virtual time; created_at stays real.
ALTER TABLE attention_items ADD COLUMN virtual_created_at timestamptz;
UPDATE attention_items SET virtual_created_at = created_at;
ALTER TABLE attention_items ALTER COLUMN virtual_created_at SET DEFAULT virtual_now();

-- What the message was about (kind, variables, round, date), so an admin can send it again after fixing the cause.
-- Never contains links or tokens. NULL on rows from before this migration: those cannot be retried.
ALTER TABLE notifications ADD COLUMN origin jsonb;
