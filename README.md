# Zero-Touch Onboarding Engine

Takes a student from paid (or trial granted) to onboarded and studying, with nobody chasing anybody. One Temporal workflow per student owns the waiting, reminders and escalation; Postgres holds the outbox and everything the admin shows.

## Run it

You need Docker, and Node 24 for the commands (22 also works). Without Node, run `docker compose -f infra/docker-compose.yml up -d --build` and click **Reset demo**.

```sh
npm run demo        # build, start and reset to three seed students (a few minutes the first time)
npm run demo:reset  # back to a clean demo at any point
```

Open http://localhost:5173 and enter the admin token `dev-admin-token`. Start a student with **Simulate payment**, then move time with the clock at the top. Links in messages are clickable: the parent form and the student app open from there. Temporal UI: http://localhost:8233.

Tests, after `npm install`: `npm test` (unit and workflow tests, no Docker needed) and `npm run test:live` (against the running stack; ends with a demo reset).

## Where things are

| | |
|---|---|
| `apps/worker` | Workflows (`LifecycleWorkflow`, `EngagementMonitor`) and the notification engine |
| `apps/api` | Webhooks, parent form, student app and admin endpoints (NestJS) |
| `apps/web` | Admin, parent form and app simulator (React) |
| `packages/shared` | Pure logic: quiet hours, reminder ladder, question engine, config |
| `DESIGN.md` | Decisions and reasoning |

## Assumptions

- Quiet hours (08:00-20:00 IST) apply to every message, including the first link.
- The payment carries the student id in `notes.student_id`. Student phone is optional.
- One guardian and one CRO per student. One shared admin token.

## Known limitations

- SMS, WhatsApp, email and Razorpay are mocked behind interfaces. If a real provider ignores idempotency keys, a crash between it accepting a message and us recording that could send one duplicate.
- Opening the app link counts as a download, and chat link previews can trigger it. It only changes reminder wording and what the CRO sees.
- Session events are recorded but send nothing yet. Message templates are edited in the database, not the admin.
- The clock and demo controls must be off in production: `CLOCK_WARP_ENABLED=false`. Change every secret in `.env.example` too.
