# Implementation plan: Zero-Touch Onboarding Engine

Source of truth for design: `DESIGN.md`. This file is the build order. Stack: TypeScript, Temporal, Postgres, NestJS (apps/api), React + Vite (apps/web is the admin UI), zod. Package manager: npm workspaces + Turborepo.

Testing scope (deliberately lean): unit tests for pure logic, a few integration tests for the reliability guarantees, one time-skipping workflow test. No browser E2E or chaos suite. The demo script run from a clean reset is the end-to-end check.

## Fixes to DESIGN applied in this plan

1. `signalWithStart` uses an idempotent `triggered` signal. A second delivery to a running workflow is a no-op. `WorkflowExecutionAlreadyStarted` (completed workflow, reject policy) is caught and treated as success.
2. `webhook_events` has `processed_at`. A retried webhook whose first attempt died before starting the workflow finishes the job.
3. `Stalled` is a stage in the enum from the start.
4. The reminder loop lives inline in `LifecycleWorkflow` (with `continueAsNew`). Only `EngagementMonitor` is a child workflow.
5. The question engine is pure, so it is built early, alongside Phase 1.
6. Budget 20-25h, not 14.5h. The cut order in DESIGN section 9 still applies.

## Phase 0: Foundations
- Keep existing `apps/api` (NestJS) and `apps/web` (admin UI); add `apps/worker`, `packages/shared`, `db/`, `infra/docker-compose.yml`. Remove create-turbo leftovers.
- `packages/shared`: zod schemas (stage, channel, config), notification key builder.
- Env config module (zod validated) and structured logger (pino).
- SQL migrations for every table in DESIGN section 5, plus a small idempotent runner.
- Seed: 3 students, guardians, 2 CROs, default config v1.
- docker-compose: temporal, temporal-ui, postgres, api, worker, admin.
- Exit: `docker compose up` works, worker connects to Temporal, `/health` returns ok. Migrations and seed re-run safely.

## Phase 1: Trigger and workflow skeleton
- Razorpay webhook with HMAC verification, `webhook_events` dedupe, `processed_at`.
- `POST /admin/trials` with idempotency key. Shared-token admin auth.
- `startOnboarding` via `signalWithStart`, workflow ID `student-{id}`.
- `LifecycleWorkflow`: state machine, signals (triggered, formSubmitted, appInstalled, firstLogin, pause, resume, resendStep, clockChanged), `getStage` query, `recordStage` activity (one transaction).
- Alongside: question engine and validator in `packages/shared` (pure, unit tested).
- Exit: same webhook 5x concurrently gives one workflow and one stage_history start row. Worker restart resumes at the same stage.

## Phase 2: Notification engine
- Provider interface, mock SMS/WhatsApp/email with failure injection.
- Template renderer (strict).
- `sendNotification`: idempotent outbox insert, state machine, attempts, error classes, fallback order from config.
- Attention items and CRO notification. Delivery status webhook. Stale-sent sweep.
- Admin Outbox page and failure-injection toggles.
- Exit: retries, fallback and attention item visible in the outbox. Re-running the activity does not resend.

## Phase 3: Virtual clock, quiet hours, reminder loop
- `nextAllowedSendTime` (pure, IST arithmetic, table-driven tests).
- Clock table, `sleepUntil`, `clockChanged` broadcast (env-flag guarded). Admin clock control.
- Reminder loop with the escalation ladder from config, pause/resume, Stalled.
- Exit: waiting at 21:58 virtual gives the next reminder at 08:00 and the one after at 12:00 (workflow test).

## Phase 4: Parent form, APK, install, login
- Secure tokens (hashed, expiring), public form page, generic expired page, IP rate limit.
- Idempotent submit with immediate `formSubmitted` signal.
- APK link send, tracked redirect, `POST /app/register`, first-login event.
- Fake app simulator page.
- Exit: payment, form, APK, install, login reaches Adaptive intake. Expired link shows the generic page.

## Phase 5: Adaptive onboarding
- `interpretAnswer` interface with rule-based implementation.
- Versioned immutable question sets, students pinned to a version.
- Student questions page (in the Fake app), admin editor (JSON, validation, Simulate, publish).
- Completion moves the student to Active and starts `EngagementMonitor`.
- Exit: "not preparing for an exam" never shows exam content, including after editing an earlier answer.

## Phase 6: Monitoring slice
- `engagement_events`, `POST /events/session`.
- `EngagementMonitor` with the daily log rule (student, parent, CRO), date-keyed dedupe, `continueAsNew`.
- Log study button in the Fake app.
- Exit: advancing the clock gives the student nudge, the parent nudge next morning, and CRO escalation after 3 missed days.

## Phase 7: Admin completion
- Pipeline (stuck badges, filters, pagination), student detail with actions, Needs attention with resolve/retry, Config page with validation and history.
- Reconciler schedule (first to cut). IST display everywhere. Reset demo.
- Exit: an ops person can run the demo and fix a failed send without code or the Temporal UI.

## Phase 8: Demo prep
- Fill remaining test gaps, one-command demo reset, README (half page), Loom script.

## Cut order if short
Reconciler, Stage 6 session/inactivity rules, question editor UI polish, template editor, LLM implementation. Never cut: idempotency, quiet hours, virtual clock, retry and fallback, Needs attention, secure links.
