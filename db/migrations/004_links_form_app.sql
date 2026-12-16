-- Phase 4: secure links, parent form, app install and login.

ALTER TABLE onboarding_links
  ADD COLUMN round      integer NOT NULL DEFAULT 0,  -- workflow message round that issued it; a resend revokes lower rounds
  ADD COLUMN opened_at  timestamptz,                 -- first open (virtual time), shown to the CRO as context
  ADD COLUMN revoked_at timestamptz;

CREATE TABLE form_submissions (
  student_id    integer PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
  data          jsonb NOT NULL,
  submitted_at  timestamptz NOT NULL                 -- virtual time
);

-- One row per installed app. The app authenticates with a random device token; only its hash is stored.
CREATE TABLE app_devices (
  id              bigserial PRIMARY KEY,
  student_id      integer NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  device_id       text NOT NULL,
  link_id         bigint REFERENCES onboarding_links(id) ON DELETE SET NULL,
  token_hash      text NOT NULL UNIQUE,
  registered_at   timestamptz NOT NULL,              -- virtual time
  first_login_at  timestamptz,
  UNIQUE (student_id, device_id)
);

-- Family events that must reach the workflow. signalled_at is set only after the signal succeeded, so a retry
-- finishes a half-done request and a repeat does not signal twice (same idea as webhook_events.processed_at).
CREATE TABLE lifecycle_events (
  student_id    integer NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  event         text NOT NULL CHECK (event IN ('formSubmitted','apkDownloaded','appInstalled','firstLogin')),
  occurred_at   timestamptz NOT NULL,                -- virtual time
  signalled_at  timestamptz,
  PRIMARY KEY (student_id, event)
);
