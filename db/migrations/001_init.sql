-- Business data, outbox, config and read models (DESIGN s5). Temporal keeps its own persistence.

CREATE TABLE cros (
  id          serial PRIMARY KEY,
  name        text NOT NULL,
  email       text NOT NULL UNIQUE,
  phone       text,
  is_lead     boolean NOT NULL DEFAULT false,   -- escalation contact above the CRO
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE students (
  id                serial PRIMARY KEY,
  first_name        text NOT NULL,
  last_name         text NOT NULL,
  phone             text,                        -- optional (DESIGN s12)
  email             text,
  cro_id            integer NOT NULL REFERENCES cros(id),
  current_stage     text CHECK (current_stage IN
    ('triggered','awaiting_form','awaiting_install','awaiting_first_login',
     'adaptive_intake','active','escalated','stalled')),   -- NULL until onboarding is triggered
  stage_entered_at  timestamptz,
  paused            boolean NOT NULL DEFAULT false,
  trigger_source    text CHECK (trigger_source IN ('razorpay','trial')),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX students_stage_idx ON students (current_stage, stage_entered_at);
CREATE INDEX students_cro_idx ON students (cro_id);

CREATE TABLE guardians (
  id                 serial PRIMARY KEY,
  student_id         integer NOT NULL UNIQUE REFERENCES students(id) ON DELETE CASCADE,  -- one guardian per student in v1
  name               text NOT NULL,
  phone              text,
  email              text,
  preferred_channel  text NOT NULL DEFAULT 'whatsapp' CHECK (preferred_channel IN ('whatsapp','sms','email'))
);

CREATE TABLE stage_history (
  id          bigserial PRIMARY KEY,
  student_id  integer NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  stage       text NOT NULL,
  entered_at  timestamptz NOT NULL DEFAULT now(),
  source      text NOT NULL,        -- razorpay | trial | workflow | admin | ...
  reason      text
);
CREATE INDEX stage_history_student_idx ON stage_history (student_id, entered_at);

CREATE TABLE webhook_events (
  id            bigserial PRIMARY KEY,
  provider      text NOT NULL,
  event_id      text NOT NULL,
  payload       jsonb NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,         -- set once the workflow start succeeded; lets a retry finish the job
  UNIQUE (provider, event_id)
);

CREATE TABLE idempotency_keys (
  key         text PRIMARY KEY,      -- e.g. trial:{studentId}:{clientKey}
  student_id  integer REFERENCES students(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE onboarding_links (
  id          bigserial PRIMARY KEY,
  token_hash  text NOT NULL UNIQUE,  -- SHA-256 hex of the 32-byte token; plaintext is never stored
  student_id  integer NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  purpose     text NOT NULL CHECK (purpose IN ('form','apk','install')),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX onboarding_links_student_idx ON onboarding_links (student_id, purpose);

CREATE TABLE config_versions (
  version     serial PRIMARY KEY,
  config      jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  text NOT NULL DEFAULT 'system'
);

CREATE TABLE templates (
  id          serial PRIMARY KEY,
  name        text NOT NULL,         -- parent-link, form-reminder, ...
  channel     text NOT NULL CHECK (channel IN ('whatsapp','sms','email')),
  recipient   text NOT NULL CHECK (recipient IN ('parent','student','cro')),
  subject     text,
  body        text NOT NULL,
  bypass_quiet_hours boolean NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, channel, recipient)
);

CREATE TABLE notifications (
  id               bigserial PRIMARY KEY,
  idempotency_key  text NOT NULL UNIQUE,
  student_id       integer NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  recipient        text NOT NULL,    -- parent | student | cro
  channel          text NOT NULL CHECK (channel IN ('whatsapp','sms','email')),
  template         text NOT NULL,
  status           text NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued','sending','sent','delivered','failed','dead')),
  config_version   integer REFERENCES config_versions(version),
  rendered         jsonb,            -- subject/body as sent
  due_at           timestamptz,      -- real time
  sent_at          timestamptz,
  virtual_due_at   timestamptz,      -- workflow (virtual) time, shown in admin
  virtual_sent_at  timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_student_idx ON notifications (student_id, created_at);
CREATE INDEX notifications_status_idx ON notifications (status, sent_at);

CREATE TABLE notification_attempts (
  id                   bigserial PRIMARY KEY,
  notification_id      bigint NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  attempt_no           integer NOT NULL,
  channel              text NOT NULL,
  error_class          text CHECK (error_class IN ('transient','permanent')),
  provider_message_id  text,
  response             jsonb,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notification_attempts_notification_idx ON notification_attempts (notification_id);

CREATE TABLE attention_items (
  id               bigserial PRIMARY KEY,
  student_id       integer NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  reason           text NOT NULL,
  severity         text NOT NULL DEFAULT 'normal' CHECK (severity IN ('low','normal','high')),
  detail           jsonb,
  notification_id  bigint REFERENCES notifications(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  resolved_at      timestamptz
);
CREATE INDEX attention_items_open_idx ON attention_items (created_at) WHERE resolved_at IS NULL;

CREATE TABLE question_sets (
  id            serial PRIMARY KEY,
  version       integer NOT NULL UNIQUE,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  json          jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  published_at  timestamptz
);

CREATE TABLE answers (
  id                   bigserial PRIMARY KEY,
  student_id           integer NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  question_set_version integer NOT NULL REFERENCES question_sets(version),
  question_id          text NOT NULL,
  answer               jsonb NOT NULL,
  tags                 text[] NOT NULL DEFAULT '{}',
  answered_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (student_id, question_id)
);

CREATE TABLE engagement_events (
  id           bigserial PRIMARY KEY,
  student_id   integer NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  type         text NOT NULL,        -- login | daily_log | session_pending | session_missed | ...
  occurred_at  timestamptz NOT NULL, -- virtual time
  payload      jsonb
);
CREATE INDEX engagement_events_student_idx ON engagement_events (student_id, type, occurred_at);

CREATE TABLE clock (
  id         integer PRIMARY KEY CHECK (id = 1),   -- single row
  offset_ms  bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO clock (id, offset_ms) VALUES (1, 0);
