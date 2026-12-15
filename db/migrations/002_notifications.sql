-- Phase 2: notification engine support.

-- Mock-provider failure injection, controlled from the admin panel (DESIGN s6 Phase 2).
CREATE TABLE failure_injection (
  id          serial PRIMARY KEY,
  channel     text CHECK (channel IN ('whatsapp','sms','email')),   -- NULL = every channel
  student_id  integer REFERENCES students(id) ON DELETE CASCADE,    -- NULL = every student
  mode        text NOT NULL CHECK (mode IN
    ('transient_error','invalid_number','bounce','no_receipt','delivery_failed')),
  remaining   integer,                                              -- NULL = until switched off; N = next N sends
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- What the mock providers "accepted". Unique per (channel, idempotency key): the mock honors keys.
CREATE TABLE mock_provider_messages (
  id               bigserial PRIMARY KEY,
  channel          text NOT NULL,
  idempotency_key  text NOT NULL,
  message_id       text NOT NULL UNIQUE,
  to_address       text NOT NULL,
  subject          text,
  body             text NOT NULL,
  receipt_mode     text NOT NULL DEFAULT 'delivered' CHECK (receipt_mode IN ('delivered','failed','none')),
  receipt_sent_at  timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel, idempotency_key)
);

-- Delivery webhooks look rows up by provider message id.
CREATE INDEX notification_attempts_provider_msg_idx ON notification_attempts (provider_message_id);

-- At most one open attention item per (student, reason, notification): activity retries cannot duplicate it.
CREATE UNIQUE INDEX attention_items_open_unique
  ON attention_items (student_id, reason, COALESCE(notification_id, 0)) WHERE resolved_at IS NULL;
