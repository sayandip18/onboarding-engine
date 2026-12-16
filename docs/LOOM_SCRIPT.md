# Loom script (12-13 minutes)

**Before recording:** run `npm run demo:reset`. Open http://localhost:5173 with the admin token entered, browser zoom 110%, notifications off. Keep the student page open for most of the demo: it shows the stage, the next action and the messages together.

## Part 1: demo (about 7 minutes)

### 1. Start, twice (0:00)
- **Do:** Pipeline. Set the clock to **17:00**. Open **Aarav Mehta**, click **Simulate payment**, then click it again.
- **Say:** "This is a signed Razorpay webhook. The second click is the same event delivered again, and it is ignored. One payment, one workflow, however often they retry."
- **Show:** under Messages, the link went to the parent on WhatsApp and email, and the CRO was told.

### 2. Night time (1:00)
- **Do:** set the clock to **21:30**.
- **Say:** "The reminder was due at 21:00. It's night, so nothing was sent. It's waiting for 08:00."
- **Show:** "Next: Reminder at ... 08:00".
- **Do:** set **08:00**.
- **Say:** "Sent at 08:00, and the next is at 12:00: four hours from when it was actually sent, so delayed reminders never bunch up."

### 3. Things break (2:00)
- **Do:** Failure injection. Student id 1, recipient **parent**. Add **Transient error** on **whatsapp**, then **Hard bounce** on **email**. Go back to Aarav and click **+4h**.
- **Say:** "WhatsApp is timing out, so it retries with backoff, up to five times, then falls back to SMS. Email bounced, which is permanent, so there's no retry."
- **Show:** the WhatsApp row going to failed with 5 attempts (about 15 seconds; click the row), SMS delivered, email dead.
- **Do:** Failure injection, **Clear all**. Back on Aarav, change the parent email and **Save contacts**. Then Needs attention, **Retry**.
- **Say:** "An ops person corrects the address and retries, with no engineer involved. Only the email goes again, because the parent already got the SMS."

### 4. Form, app, login (3:30)
- **Do:** on Aarav, open the latest **form-reminder** row for the parent and click the link. Fill in the form and submit. Back in the admin, open the parent's **apk-link** message, click its link, then **Install** and **Log in**.
- **Say:** "The link is random, expires, and only its hash is stored. The page shows a first name and nothing else. The stage changes as soon as the form is submitted; nothing polls for it."

### 5. Questions that cannot contradict themselves (4:30)
- **Do:** choose **Preparing for a competitive exam**. Point at the exam question and the exam prep plan. Click **Change** on the first answer and pick **Building skills beyond school**.
- **Say:** "The exam question, its answer and the exam plan are all gone. Each answer adds facts, and everything on screen is checked against those facts every time."
- **Do:** finish the questions. The student is **Active**.
- **Do:** Questions tab. Change some question text, **Simulate**, then **Publish as new version**.
- **Say:** "Live with no deploy. Students already answering stay on the version they started with."

### 6. After onboarding (6:00)
- **Do:** on Aarav, set **19:00**. Nothing is sent: the first day is free. Set **19:00** again: the student is nudged. Set **08:00**: the parent is told.
- **Say:** "After three missed days the CRO gets it, with context, and the automation goes quiet. From there a person does better."

## Part 2: reasoning (about 6 minutes)

1. **Why Temporal (7:00).** Onboarding is mostly waiting, for days, across deploys and crashes. One workflow per student makes "wait until 08:00 unless the form arrives" an ordinary line of code. I killed the worker in the middle of a retry: it resumed, and the message was delivered once.
2. **Never twice, never silent (8:00).** The workflow id stops a double start. Every message has a key such as `student-1:parent-link:email:r0`, with a unique row in the outbox, and the provider gets the same key. When every channel fails, a person is told. *The honest limit:* if a real provider ignores the key, a crash in one small window could send a duplicate.
3. **The clock (9:00).** Workflow time is real time plus an offset, so the demo runs the same code as production, where the offset is zero.
4. **Where an LLM belongs (9:45).** Turning free text into tags from a fixed list: yes. Choosing questions, gating content, deciding when to send: no. Those must be predictable and explainable. Today simple rules do it, behind the same interface.
5. **Reminder policy (10:30).** Three reminders copy the CRO, from the fourth they are asked to call, the sixth escalates, then one a day for a week, then stop. Machines are good at the first nudges and people at the rest. All of it is editable in Settings.
6. **What I cut (11:15).** Session-event messages, a template editor, the LLM version. Never on the table: idempotency, quiet hours, retries and fallback, secure links.
7. **What I'd measure (11:45).** Share onboarded within 24 and 72 hours, reminders per completed step, dead messages per 100 sent. Two numbers that must stay at zero: duplicate sends and sends at night.
8. **What breaks first at 10,000 students (12:15).** The 08:00 rush, when every delayed reminder fires at once. Spread it over half an hour and rate-limit each provider. After that, provider limits and CRO message fatigue. I met a small version of this: with about a hundred students, a worker restart made every workflow replay at once and time out. Shorter histories and fewer tasks at a time fixed it.

## If something goes wrong on camera
- A page looks stale: it refreshes every 3 seconds, so wait.
- Retry is refused: it is outside 08:00-20:00 on the virtual clock.
- Start over: `npm run demo:reset`, about 3 seconds.
