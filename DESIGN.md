Alcovia Zero-Touch Onboarding Engine: Design and Implementation Plan
Draft v1, 15 Dec 2026. Stack: TypeScript, Temporal (self-hosted via docker-compose), Postgres, Fastify, React.

1. Purpose and scope
   Build an engine that takes a student from paid or trial-granted to onboarded and engaged with no manual chasing, with an admin panel as the single place to configure, watch and intervene.
   The submission must cover Stages 1-4 end to end, a working slice of Stage 5, a minimal admin panel (pipeline, notification history, config), one working Stage 6 rule, a way to fast-forward time, a half-page README and a 10-15 minute Loom. Judgment counts more than volume, so every cut is written down (section 9 and 10).
2. Decisions locked
   • Language: TypeScript everywhere (API, Temporal worker, admin UI, shared types).
   • Orchestration: Temporal, self-hosted with docker-compose (temporal, temporal-ui, postgres, worker, api, admin).
   • API: Fastify. Admin UI: React with Vite. Validation: zod schemas shared across packages.
   • Database: Postgres for business data, outbox, config and read models. Temporal keeps its own persistence for workflow state.
   • Providers: SMS, WhatsApp, email and Razorpay are mocked behind interfaces. An outbox view shows what would have been sent.
   • Fast-forward: a virtual clock (real time plus an offset) used by all workflow logic, controlled from the admin panel.
   • Repo layout: apps/api, apps/worker, apps/admin, packages/shared (types, quiet-hours and question-engine pure functions), infra/docker-compose.yml, db/migrations.
3. Architecture summary
   • Event sources (Razorpay webhook, admin panel, parent form, student app) hit a stateless API.
   • The API verifies and dedupes the event, then calls signalWithStart on a per-student LifecycleWorkflow (workflow ID student-{studentId}).
   • The workflow owns the state machine and all waiting: durable timers, reminder loops, pause and resume, escalation. It does no I/O itself.
   • Activities do the I/O: send notification, write stage history, load config, evaluate question engine, check engagement.
   • Postgres holds the outbox (every notification and attempt), stage history, config, templates, question sets, answers and attention items. The admin panel reads Postgres and queries live workflows when it needs exact state.
   • Stage 6 runs as a child workflow, EngagementMonitor, that loops daily and uses continueAsNew to keep history small.
   State machine: Triggered, then Awaiting form, then Awaiting install, then Awaiting first login, then Adaptive intake, then Active. Escalated to CRO is entered from any waiting state when the reminder limit is reached. Pause, resume and resend are signals valid in every state.
4. Key design decisions
   4.1 Idempotent trigger (Stage 1)
   • Workflow ID is derived from the student, with a reuse policy that rejects a second start while one is running or after completion.
   • Payment path: POST /webhooks/razorpay verifies the HMAC signature, then inserts the Razorpay event ID into webhook_events with a unique constraint. A duplicate insert returns 200 and does nothing.
   • Trial path: POST /admin/trials uses an idempotency key (studentId plus a client-generated key from the button click). Double clicks collapse to one.
   • Both paths call the same startOnboarding(student, source, idempotencyKey) function, which calls signalWithStart. From there the workflow behaves identically, with source recorded for analytics only.
   4.2 No duplicate and no silent failures (notification engine)
   • Every notification has a deterministic key, for example student-42:parent-link:email:r0 or student-42:form-reminder:whatsapp:r3.
   • The sendNotification activity first inserts the outbox row with ON CONFLICT DO NOTHING on that key. If the row already exists and is sent or delivered, the activity returns without sending. This makes Temporal's at-least-once activity execution safe across worker restarts.
   • Row states: queued, sending, sent, delivered, failed, dead. Each provider call is an attempt row with error class and provider message ID.
   • The key is also passed to the provider as an idempotency key. Honest limitation: if a real provider does not honor idempotency keys, a crash between the provider accepting and our DB write leaves a tiny window for one duplicate. The mock honors keys. This is stated in the README.
   • Failure classes: transient (timeout, 5xx, rate limit) is retried with exponential backoff, max 5 attempts, by the Temporal retry policy. Permanent (invalid number, hard-bounced email) is not retried and goes straight to fallback.
   • Fallback order is configurable. Default for phone: WhatsApp, then SMS. Email is sent in parallel for parents, not as fallback, because the spec asks for both.
   • If every channel for a message fails, the row becomes dead, an attention_items row is created (reason: invalid number, bounce, all channels failed) and the CRO is notified through the channel that still works.
   • Delivery status webhooks (POST /webhooks/provider/:name) move rows from sent to delivered or failed. A sent row that never becomes delivered within a configurable window raises an attention item.
   4.3 Quiet hours and the virtual clock
   • Quiet hours apply to every outbound notification: sends are allowed in [08:00, 20:00) IST. Config values: quietStart, quietEnd, timezone fixed to Asia/Kolkata.
   • IST has no daylight saving, so the shift function is plain arithmetic on a +05:30 offset. This avoids Intl and timezone-database behaviour inside the deterministic workflow sandbox and makes server timezone irrelevant.
   • nextAllowedSendTime(candidate, cfg) is a pure function: if the candidate is inside the window it is returned unchanged, otherwise it returns the next 08:00 IST. A reminder due at 22:00 goes out at 08:00 the next day. One due at 03:00 goes out at 08:00 the same day. One due exactly at 20:00 goes out at 08:00 next day.
   • The next reminder interval is measured from the actual send time, not the original due time. A 22:00 reminder sent at 08:00 makes the next one due at 12:00, so shifted reminders never burst.
   • Virtual clock: workflow time is Date.now() inside the workflow (deterministic) plus clockOffsetMs, held in workflow state. The offset is stored in a clock table so newly started workflows begin with the current offset.
   • Waiting uses one helper, sleepUntil(virtualTarget), built on condition(fn, ms). When a clockChanged signal arrives, the helper recomputes remaining time and re-waits. The admin panel exposes Advance by N hours and Set time to HH:MM IST, which write the offset and signal all running workflows.
   • With offset 0 the same code is production behaviour. The clock-warp broadcast is disabled by an environment flag in production.
   • Admin timestamps are shown in virtual IST time, with real time on hover.
   4.4 Reminder policy and escalation (decision and justification)
   Defaults, all editable in the admin panel:
   • Interval: 4 hours. Quiet hours: 08:00-20:00 IST. Maximum reminders per waiting stage: 6.
   • With a 12-hour window and a 4-hour interval, a parent gets at most 3 reminders a day, so 6 reminders spans about two days. That covers normal delay (parent at work, away for a weekend) without turning into harassment.
   • Escalation ladder: reminders 1-3 go to parent and CRO. At reminder 4 the CRO message changes from FYI to an action item: call the parent, with context (channels tried, delivery status, whether the link was opened). At reminder 6 an attention item of high severity is created, the escalation contact (CRO lead, configurable) is notified, and parent cadence drops to one reminder per day for up to 7 days.
   • After 7 more days the student moves to Stalled: no more automated sends, visible in Needs attention, and only an admin resend or resume restarts it.
   • Rationale: automation is good at the first nudges, humans are better after that, and unbounded automated chasing hurts the parent relationship. The ladder is data in config, not code.
   • Pause stops all sends for the student and holds timers. On resume the workflow re-evaluates what is due and applies quiet hours.
   4.5 Detecting installed and first login (Stage 4)
   An APK install on Android cannot be observed from outside, so the app has to phone home. Three signals, in increasing strength:
   • Downloaded (weak): the APK link is a tracked redirect, /d/{token}. A click records apk_downloaded. It does not stop reminders but changes the copy (Looks like you downloaded the app, please open it and log in).
   • Installed (medium): on first launch the app calls POST /app/register with the install token from the link (token embedded as a deferred parameter or entered by the user). This records the device and fires an appInstalled signal.
   • First login (authoritative): the first successful authenticated session for that student fires firstLogin. This is the only event that ends Stage 4 and moves the student to Adaptive intake.
   • For the demo, a Fake app page in the admin simulators triggers install and login.
   4.6 Secure links
   • Tokens are 32 random bytes, URL-safe. Only the SHA-256 hash is stored, together with student ID, purpose, expires_at (default 72 hours, configurable) and used_at.
   • The form page loads data by token only. It shows the student's first name and the fields to fill, nothing else. No sequential IDs appear in any URL.
   • Expired or unknown tokens return the same generic page. Rate limiting by IP on token endpoints.
   • Admin resend issues a new token and invalidates older ones. Form submit is idempotent: a second submit returns the same result and does not signal twice.
   • Submit calls the API, which writes the form data and immediately signals the workflow with formSubmitted. No polling.
   4.7 Data correctness for the admin stage
   • The workflow is the source of truth. Each transition is a single activity that appends to stage_history and updates students.current_stage and stage_entered_at in one DB transaction, called before the workflow proceeds.
   • A Temporal Schedule runs a reconciler every few minutes. It compares each active student's DB stage with the workflow's getStage query and writes a drift item to Needs attention if they differ.
   • Time in stage is virtualNow - stage_entered_at. Stuck means over a per-stage threshold set in config.
   4.8 Adaptive in-app onboarding (Stage 5)
   Question set (editable, versioned, JSON):
   • Each node has id, text, type (single, multi, text), options (each with assertTags), requires (tags that must be present), excludes (tags that must be absent), priority, branches (when answer matches, goto node) and defaultNext.
   • Content blocks (what to show) use the same requires and excludes fields.
   Engine (pure function in packages/shared):
   • Facts are the set of tags asserted by the student's answers so far.
   • A node is eligible only if all its requires are in facts and none of its excludes are. Next question is the matching branch of the current node if its target is eligible, else defaultNext if eligible, else the highest-priority eligible unanswered node.
   • Contradiction guard: eligibility is rechecked at render time against current facts. If the student edits an earlier answer, answers whose requires no longer hold are dropped and facts recomputed. Example: an answer asserting not_preparing_exam excludes every node and content block tagged exam_prep, so it can never appear.
   • Publish-time validation in the admin editor: every goto exists, no cycles, no node both requires and excludes the same tag, every node reachable, plus a Simulate path preview. Published versions are immutable. A student is pinned to the version live when they started.
   Where an LLM is used and where it is not:
   • Use the LLM for: turning free-text answers into tags from a closed enum with a confidence threshold (low confidence falls back to a neutral follow-up question), summarizing the intake profile for the CRO, and drafting message template variants offline for an admin to review.
   • Never use the LLM for: choosing the next question, gating content, quiet hours, escalation, retry or send decisions. These must be deterministic, auditable and provably free of contradictions.
   • v1: an interpretAnswer interface with a rule-based implementation and an LLM implementation behind a flag. The demo uses rules.
   4.9 Ongoing monitoring (Stage 6)
   • EngagementMonitor child workflow wakes on a configurable daily check time (virtual clock aware), reads engagement_events through an activity, evaluates rules, sends through the same notification engine, then continueAsNew.
   • Rules are data in config. Default ladder for missing daily log: nudge the student at 20:00 (inside the window) if no log by the cutoff, nudge the parent next morning if still missing, escalate to the CRO after 3 consecutive missed days with context (last login, last log, streak, parent response history).
   • Session pending or missed events arrive at POST /events/session (mock of the mentor system) and notify student, parent and CRO.
   • Dedupe keys include the date, for example student-42:daily-log-nudge:2026-12-15. Restarts cannot double send.
   • v1 working example: the daily log rule end to end. Session and inactivity rules are explained in the Loom.
   4.10 Configuration without deploys
   • Config table is versioned. The workflow loads the current config through an activity at each loop iteration and stamps config_version on every notification row.
   • Editable: reminder interval, quiet hours, max reminders, escalation ladder, link expiry, channel fallback order, stuck thresholds, message templates (with variables such as {{parentName}}, {{formLink}}), question tree, Stage 6 rules.
   • Validation on save (for example, quiet start before quiet end, interval of at least 15 minutes).
5. Data model (Postgres)
   • students, guardians (phone, email, preferred channel), cros, students.current_stage, stage_entered_at, paused.
   • stage_history (student, stage, entered_at, source, reason).
   • webhook_events (provider, event_id unique, payload, received_at).
   • onboarding_links (token_hash, student, purpose, expires_at, used_at).
   • notifications (idempotency_key unique, student, recipient, channel, template, status, config_version, due_at, sent_at, virtual timestamps) and notification_attempts (error_class, provider_message_id, response).
   • attention_items (student, reason, severity, created_at, resolved_at, notification_id).
   • config_versions, templates, question_sets (version, status, json), answers, engagement_events, clock (offset_ms).
6. Implementation phases
   Estimates assume focused work with AI coding tools. Build each admin page when its backend lands, then polish in Phase 7.
   Phase 0: Foundations (about 1h)
7. Create the monorepo and shared zod types.
8. Write docker-compose with temporal, temporal-ui, postgres, api, worker and admin.
9. Add SQL migrations and a tiny runner. Seed 3 students, guardians and 2 CROs.
10. Add structured logging and an env config module.
    Exit check: docker compose up starts everything, the worker connects to Temporal, and the API health endpoint returns ok.
    Phase 1: Trigger and workflow skeleton (about 2h)
11. Implement the Razorpay webhook with HMAC verification and webhook_events dedupe.
12. Implement the admin Grant trial endpoint with an idempotency key.
13. Implement startOnboarding with signalWithStart and the workflow ID policy.
14. Create LifecycleWorkflow with stage transitions through the recordStage activity and signal handlers (formSubmitted, appInstalled, firstLogin, pause, resume, resendStep, clockChanged) and the getStage query.
    Exit check: sending the same webhook five times concurrently produces one workflow and one start row in stage_history. Killing the worker mid-flow and restarting resumes the same student at the same stage.
    Phase 2: Notification engine (about 2h)
15. Create outbox tables and the sendNotification activity with the idempotent insert and state transitions.
16. Define the provider interface. Build mock SMS, WhatsApp and email providers with failure injection (transient errors, invalid number, bounce) controlled from the admin panel.
17. Implement the retry policy, error classification and channel fallback order from config.
18. Create attention items for all-channels-failed, invalid number and bounce. Notify the CRO.
19. Add the template renderer and the delivery status webhook.
20. Build the Outbox page in the admin panel (what was sent, channel, status, attempts).
    Exit check: with failure injection on, retries and fallback are visible in the outbox, an attention item appears, and re-running the same activity does not send twice.
    Phase 3: Virtual clock, quiet hours and reminder loop (about 2h)
21. Implement the clock table, sleepUntil, and the clockChanged broadcast.
22. Implement nextAllowedSendTime as a pure function with table-driven tests (07:59, 08:00, 19:59, 20:00, 22:00, 03:00, month and year boundaries).
23. Implement the shared reminder loop used by Stages 3 and 4: load config, compute due time from last actual send, shift for quiet hours, wait for done signal or timer, send to parent and CRO, escalate per the ladder.
24. Handle pause and resume inside the loop.
25. Add the Clock control to the admin panel (advance by N hours, set time).
    Exit check: a student waiting for the form at 21:58 virtual time gets the next reminder at 08:00, and the one after at 12:00. The same scenario passes in a unit test.
    Phase 4: Parent form, APK link, install and login detection (about 1.5h)
26. Implement secure token generation, hashing, expiry and the public form page.
27. Implement form submit with an immediate formSubmitted signal and idempotent resubmits.
28. On form completion, send the APK link to parent and student (if a student number exists), then run the same reminder loop until firstLogin.
29. Implement the tracked download redirect, POST /app/register and the first-login event.
30. Build the Fake app simulator page with Install and Login buttons.
    Exit check: payment through form, APK sent, install, and login moves the student to Adaptive intake. An expired link shows the generic page.
    Phase 5: Adaptive onboarding slice (about 1.5h)
31. Implement the question engine in packages/shared with unit tests, including the contradiction case.
32. Build the student-facing questions page (inside the Fake app) with next-question and content blocks from the engine.
33. Build the admin Questions editor (JSON with validation, Simulate path, publish).
34. On completion, move the student to Active and start EngagementMonitor.
    Exit check: answering not preparing for a competitive exam never shows an exam-prep question or content block, including after editing an earlier answer.
    Phase 6: Monitoring slice (about 1h)
35. Add engagement_events and the POST /events/session mock endpoint.
36. Implement EngagementMonitor with the daily log rule: student nudge, then parent, then CRO escalation with context.
37. Add a Log study button to the Fake app.
    Exit check: advancing the clock past the cutoff triggers the student nudge, then the parent nudge next morning, then the CRO escalation after 3 missed days.
    Phase 7: Admin panel completion and ops polish (about 2h)
38. Pipeline page: every student, current stage, time in stage, Stuck badge from thresholds, filters.
39. Student detail: timeline of stage history and notifications with attempts, and actions Pause, Resume, Resend step, Grant trial.
40. Needs attention page: failed sends, stuck students, bounces, invalid numbers, drift items, each with a resolve or retry action.
41. Config page: all values in section 4.10 with validation and version history.
42. Reconciler schedule for stage drift.
43. Simple admin auth (shared token) and IST display everywhere.
    Exit check: an ops person can run the full demo and fix a failed send without opening code or the Temporal UI.
    Phase 8: Tests, demo prep, README, Loom (about 1.5h)
44. Tests: quiet-hours table, question engine, idempotency (duplicate webhook, double trial click, replayed activity), workflow replay using the Temporal test environment with time skipping.
45. Seed script and a one-command demo reset.
46. README, half a page: how to run, assumptions, known limitations.
47. Record the Loom (script in section 7).
    Total estimate: about 14.5 hours. Section 9 lists what to cut first if time is short.
48. Demo script (Loom, 10-15 minutes)
    Part 1, demo (about 6 minutes):
49. Show the pipeline and the clock at 17:00 IST. Fire the payment webhook from the simulator, then fire it again to show nothing duplicates.
50. Show the outbox: link sent to parent by WhatsApp and email, CRO notified.
51. Advance the clock to 21:30. Show the reminder due at 22:00 queued for 08:00 and nothing sent at night. Advance to 08:00 and show the send. Show the next one due at 12:00.
52. Turn on failure injection for the parent WhatsApp. Show retries, SMS fallback and the Needs attention entry.
53. Submit the parent form. Show the immediate stage change and the APK send. Trigger install and first login in the Fake app.
54. Answer the intake questions, including the not preparing for an exam path, and show no exam content. Edit the tree in the admin panel without a redeploy and show the change.
55. Show one Stage 6 nudge by advancing the clock.
    Part 2, reasoning (about 6 minutes): why Temporal and workflow per student, idempotency layers, the outbox and its limitation, the virtual clock, the question engine and the LLM boundary, reminder policy rationale, what was cut, metrics.
56. Test plan
    • Unit: nextAllowedSendTime table, question engine eligibility and contradiction cases, config validation, token hashing and expiry.
    • Integration: duplicate webhook, double admin click, concurrent signals, worker kill and restart mid-wait, replayed activity after provider success, pause during a reminder wait.
    • Workflow tests with the Temporal test environment (time skipping) for the full happy path and the escalation ladder.
    • Manual: the demo script end to end from a clean reset.
57. Cut order if time runs short
    Cut in this order, and say so in the Loom:
58. Reconciler schedule (keep the stage_history transaction).
59. Session and inactivity rules in Stage 6 (keep daily log only).
60. Admin question editor UI (keep a JSON editor with validation, drop Simulate).
61. Template editor (keep templates seeded and editable in config JSON).
62. LLM implementation (keep the interface and rule-based version).
    Do not cut: idempotency, quiet hours, virtual clock, retry and fallback, the Needs attention page, secure links.
63. Left out of v1
    • Real provider integrations and delivery receipts beyond the mock webhook.
    • Per-parent timezone and per-parent quiet hours (the function already takes config, so this is a small change later).
    • Multiple guardians, multiple CROs per student, role-based admin access.
    • Digest mode for CRO notifications and A/B testing of message templates.
    • Real LLM interpretation in production paths.
    • Proper app deep links and deferred install attribution.
64. Metrics that tell us it works
    • Funnel: paid or trial to link sent to form done to installed to first login to onboarded, with median time between each step.
    • Percent of students onboarded within 24 hours and 72 hours of trigger.
    • Reminders sent per completed step (should fall as copy improves) and form completion rate by reminder number.
    • Delivery success per channel, fallback rate, and dead messages per 100 sent.
    • Reliability invariants, target zero: duplicate sends (outbox key collisions) and sends outside quiet hours.
    • Stuck students, open attention items and median time to resolve.
    • Escalations to CRO per 100 students and CRO response time.
    • After onboarding: daily log completion rate and 7-day active rate.
65. What breaks first at 10,000 students
66. The 08:00 thundering herd: every shifted reminder fires at once. Fix with jitter across 08:00-08:30 and per-provider rate limiters.
67. Provider throughput and rate limits (especially WhatsApp templates). Fix with a send queue with limits per channel and backoff.
68. Admin queries: pipeline and attention lists need indexes and pagination.
69. Clock-warp broadcast to all workflows. Demo-only, disabled in production.
70. Long-lived workflow history. Handled by continueAsNew in the monitor and reminder loops.
71. CRO notification fatigue. Fix with digest mode and per-CRO caps.
    Temporal itself comfortably handles tens of thousands of open workflows, so the likely first failures are the edges around it.
72. Assumptions and open questions
    Assumptions (to be written into the README):
    • Quiet hours apply to every notification, including the first onboarding link. A per-template bypassQuietHours flag exists but defaults to false.
    • The Razorpay payment carries the student ID in notes. Student phone is optional.
    • One assigned CRO per student. One guardian per student.
    • Admin auth is a single shared token in v1.
    • Providers are mocked. Admin timestamps are IST.
    Open questions to confirm before building:
    • Should the parent confirmation of payment (a transactional message) be allowed outside quiet hours?
    • Is 6 reminders then daily for 7 days then Stalled acceptable, or does the business want a different cap?
    • Who is the escalation contact above the CRO (CRO lead, ops manager)?
73. README outline (half a page)
    • Run: docker compose up, open the admin URL, click Reset demo.
    • What is where: admin panel, simulators, Temporal UI.
    • Assumptions: the list in section 13.
    • Known limitations: provider idempotency window, mocked providers, single admin token.
