import {
  condition, continueAsNew, defineQuery, defineSignal, log, ParentClosePolicy, proxyActivities, setHandler, startChild, workflowInfo,
  WorkflowIdReusePolicy,
} from '@temporalio/workflow';
import {
  monitorWorkflowIdForStudent,
  nextStage,
  QUERIES,
  SIGNALS,
  type ClockChangedPayload,
  type LifecycleEvent,
  type LifecycleInput,
  type ResendPayload,
  type StageSnapshot,
  type TriggeredPayload,
} from '@onboarding/shared/lifecycle';
import { newCycle, phaseOf, PHASE_MESSAGES, planNextAction, reminderPlan, STAGE_LABEL, type NextAction, type Phase, type ReminderCycle } from '@onboarding/shared/reminders';
import type { Stage } from '@onboarding/shared';
import type { MessageSpec, TemplateVars } from '@onboarding/shared/notify';
import type { Activities } from '../activities/index.js';
import { EngagementMonitor } from './engagement.js';
import { deliverMessage } from './notify.js';

const { recordStage, setPaused, loadConfig, raiseAttention } = proxyActivities<Activities>({
  startToCloseTimeout: '30 seconds',
  retry: { initialInterval: '1 second', maximumInterval: '30 seconds', backoffCoefficient: 2 },
});

const triggered = defineSignal<[TriggeredPayload]>(SIGNALS.triggered);
const formSubmitted = defineSignal(SIGNALS.formSubmitted);
const apkDownloaded = defineSignal(SIGNALS.apkDownloaded);
const appInstalled = defineSignal(SIGNALS.appInstalled);
const firstLogin = defineSignal(SIGNALS.firstLogin);
const intakeCompleted = defineSignal(SIGNALS.intakeCompleted);
const pause = defineSignal(SIGNALS.pause);
const resume = defineSignal(SIGNALS.resume);
const resendStep = defineSignal<[ResendPayload?]>(SIGNALS.resendStep);
const clockChanged = defineSignal<[ClockChangedPayload]>(SIGNALS.clockChanged);
const getStage = defineQuery<StageSnapshot>(QUERIES.getStage);

type QueueItem = LifecycleEvent | 'pause' | 'resume' | 'resend';

/** Continue as new beyond this many events, so a restarted worker never has long histories to replay. */
const MAX_HISTORY_EVENTS = 150;

/** Everything the workflow remembers; carried across continueAsNew. */
interface LifecycleState {
  stage: Stage | null;
  /** The waiting/working stage underneath `escalated` / `stalled`, which events are applied against. */
  baseStage: Stage | null;
  paused: boolean;
  resendPending: boolean;
  clockOffsetMs: number;
  clockEpoch: number;
  resendCount: number;
  phase: Phase | null;
  cycle: ReminderCycle;
  /** Message round; part of every outbox key, so it must never restart. */
  seq: number;
  apkDownloaded: boolean;
  nextAction: NextAction | null;
}

/**
 * Per-student state machine (DESIGN s3). Owns the stages and all waiting: durable timers, the reminder loop,
 * pause/resume and escalation. It does no I/O itself; sends, config and DB writes are activities.
 * Signals only enqueue; a single loop applies them in order, so there are no races between handlers.
 */
export async function LifecycleWorkflow(input: LifecycleInput & { state?: LifecycleState }): Promise<void> {
  const state: LifecycleState = input.state ?? {
    stage: null,
    baseStage: null,
    paused: false,
    resendPending: false,
    clockOffsetMs: input.clockOffsetMs,
    clockEpoch: 0,
    resendCount: 0,
    phase: null,
    cycle: newCycle(),
    seq: 0,
    apkDownloaded: false,
    nextAction: null,
  };
  const queue: QueueItem[] = [];

  /** Virtual time: deterministic workflow Date.now() plus the clock offset (DESIGN s4.3). */
  const nowMs = () => Date.now() + state.clockOffsetMs;
  const iso = (ms: number) => new Date(ms).toISOString();

  // The start signal carries the same data as the input. A second delivery (duplicate trigger on a
  // running workflow) is deliberately a no-op.
  setHandler(triggered, (p) => log.info('trigger signal received', { source: p.source, key: p.idempotencyKey }));
  setHandler(formSubmitted, () => void queue.push('formSubmitted'));
  setHandler(apkDownloaded, () => void (state.apkDownloaded = true)); // copy only: no stage change, no wake-up
  setHandler(appInstalled, () => void queue.push('appInstalled'));
  setHandler(firstLogin, () => void queue.push('firstLogin'));
  setHandler(intakeCompleted, () => void queue.push('intakeCompleted'));
  setHandler(pause, () => void queue.push('pause'));
  setHandler(resume, () => void queue.push('resume'));
  setHandler(resendStep, () => {
    state.resendCount += 1;
    queue.push('resend');
  });
  setHandler(clockChanged, (p) => {
    state.clockOffsetMs = p.offsetMs;
    state.clockEpoch += 1; // wakes sleepUntil so it recomputes the remaining time
  });
  setHandler(getStage, (): StageSnapshot => ({
    stage: state.stage,
    paused: state.paused,
    clockOffsetMs: state.clockOffsetMs,
    resendCount: state.resendCount,
    phase: state.phase,
    reminders: state.cycle.reminders,
    escalated: state.cycle.escalated,
    apkDownloaded: state.apkDownloaded,
    nextActionAt: state.nextAction ? iso(state.nextAction.atMs) : null,
    nextAction: state.nextAction?.action ?? null,
  }));

  async function enter(stage: Stage, reason?: string) {
    await recordStage({
      studentId: input.studentId,
      stage,
      enteredAt: iso(nowMs()),
      source: input.source,
      reason,
      triggerSource: stage === 'triggered' ? input.source : undefined,
    });
    state.stage = stage;
    if (stage !== 'escalated' && stage !== 'stalled') state.baseStage = stage;
  }

  /**
   * The one waiting helper (DESIGN s4.3): waits until a virtual time, an event arrives, or the clock is
   * changed (then it recomputes the remaining time and keeps waiting).
   */
  async function sleepUntil(targetVirtualMs: number): Promise<'timer' | 'event'> {
    for (;;) {
      const remaining = targetVirtualMs - nowMs();
      if (remaining <= 0) return 'timer';
      const epoch = state.clockEpoch;
      await condition(() => queue.length > 0 || state.clockEpoch !== epoch, remaining);
      if (queue.length > 0) return 'event';
    }
  }

  /** Starts a fresh reminder ladder for the stage we are now in. */
  function startPhase() {
    state.phase = phaseOf(state.baseStage);
    state.cycle = newCycle();
  }

  async function send(spec: Omit<MessageSpec, 'studentId' | 'virtualNow' | 'round'>, now: number, round: number) {
    return deliverMessage({ ...spec, studentId: input.studentId, round, virtualNow: iso(now) });
  }

  /** Carries out the planned action. Sends go through the notification engine; none run while paused. */
  async function perform(next: NextAction) {
    const now = nowMs();
    const stage = state.baseStage!;
    const phase = state.phase!;

    if (next.action === 'stall') {
      await enter('stalled', 'no response after escalation; automated sends stopped');
      await raiseAttention({ studentId: input.studentId, reason: 'stalled', severity: 'high', detail: { waitingOn: STAGE_LABEL[stage] } });
      return;
    }

    const round = state.seq++;
    const stageLabel = STAGE_LABEL[stage] ?? stage;
    const msgs = PHASE_MESSAGES[phase];

    if (next.action === 'initial') {
      const sends: Promise<unknown>[] = [
        send({ kind: msgs.parentInitial, recipient: 'parent', supersedeLinks: true, variables: { stageLabel } }, now, round),
        send({ kind: msgs.croInitial, recipient: 'cro', variables: { stageLabel } }, now, round),
      ];
      if (msgs.studentInitial) sends.push(send({ ...msgs.studentInitial, recipient: 'student', supersedeLinks: true, variables: { stageLabel } }, now, round));
      await Promise.all(sends);
      state.cycle.initialSent = true;
      state.cycle.lastSendMs = now;
      return;
    }

    // Reminder n. The interval to the next one is measured from this actual send time.
    const { config } = await loadConfig();
    const n = next.number!;
    const plan = reminderPlan(n, config, state.cycle.escalated);
    let reminderKind = (msgs.reminder as Record<string, string>)[stage]!;
    if (reminderKind === 'install-reminder' && state.apkDownloaded) reminderKind = 'install-reminder-downloaded';
    const vars: TemplateVars = { stageLabel, reminderNumber: n };
    const sends: Promise<unknown>[] = [send({ kind: reminderKind, recipient: 'parent', variables: vars }, now, round)];
    if (plan.cro) {
      sends.push(send({ kind: plan.cro === 'fyi' ? 'cro-fyi-reminder' : 'cro-action-required', recipient: 'cro', variables: vars }, now, round));
    }
    await Promise.all(sends);
    state.cycle.reminders = n;
    state.cycle.lastSendMs = now;
    if (state.cycle.escalated) state.cycle.postEscalationSent += 1;

    if (plan.escalate) {
      await raiseAttention({
        studentId: input.studentId,
        reason: 'reminders_exhausted',
        severity: 'high',
        detail: { waitingOn: stageLabel, reminders: n },
      });
      await send({ kind: 'cro-escalation', recipient: 'cro', croTarget: 'lead', variables: vars }, now, round);
      await enter('escalated', `reminder limit reached (${n})`);
      state.cycle.escalated = true;
      state.cycle.escalatedAtMs = now;
    }
  }

  /** Admin resend: restart the ladder, which sends the phase's first message again with a fresh key. */
  async function resend() {
    if (!state.phase) return;
    if (state.stage === 'escalated' || state.stage === 'stalled') await enter(state.baseStage!, 'restarted by admin resend');
    state.cycle = newCycle();
  }

  async function handle(item: QueueItem) {
    if (item === 'pause' || item === 'resume') {
      const wantPaused = item === 'pause';
      if (state.paused !== wantPaused) {
        await setPaused({ studentId: input.studentId, paused: wantPaused });
        state.paused = wantPaused;
      }
      if (!wantPaused && state.resendPending) {
        state.resendPending = false;
        await resend();
      }
      return;
    }
    if (item === 'resend') {
      if (state.paused) state.resendPending = true;
      else await resend();
      return;
    }

    const next = nextStage(state.baseStage ?? state.stage, item);
    if (next === null) {
      log.info('ignoring event that does not apply', { event: item, stage: state.stage });
      return;
    }
    const previousPhase = state.phase;
    const wasEscalated = state.cycle.escalated;
    await enter(next, item);
    if (next === 'active') {
      await startChild(EngagementMonitor, {
        workflowId: monitorWorkflowIdForStudent(input.studentId),
        workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY,
        parentClosePolicy: ParentClosePolicy.ABANDON,
        args: [{ studentId: input.studentId, activeSince: iso(nowMs()) }],
      });
    }
    // Moving to a new phase, or the family responding after escalation, starts a fresh ladder.
    if (phaseOf(next) !== previousPhase) startPhase();
    else if (wasEscalated) {
      // Same phase (installed after escalation): restart the count, but do not send the install link again.
      state.cycle = { ...newCycle(), initialSent: true, lastSendMs: nowMs() };
    }
  }

  if (!input.state) {
    await enter('triggered', 'onboarding started');
    await enter('awaiting_form', 'onboarding form requested');
    startPhase();
  }

  // Never true during replay, so runs started before this existed replay as they were and roll over once live.
  // That is deterministic because continueAsNew ends the run: whenever this is true, call rollOver() with no other
  // workflow command in between.
  const shouldRollOver = () => !workflowInfo().unsafe.isReplaying && workflowInfo().historyLength > MAX_HISTORY_EVENTS;
  const rollOver = () => continueAsNew<typeof LifecycleWorkflow>({ ...input, state });

  for (;;) {
    // Config (and the clock offset, which the database owns) is reloaded every iteration, so edits apply
    // without a deploy (DESIGN s4.10).
    const epochBeforeLoad = state.clockEpoch;
    const { config, clockOffsetMs } = await loadConfig();
    // Unless the clock was changed while this was loading: the signal's offset is the newer one.
    if (state.clockEpoch === epochBeforeLoad) state.clockOffsetMs = clockOffsetMs;

    if (queue.length > 0) {
      state.nextAction = null;
      await handle(queue.shift()!);
      continue;
    }
    // Only with an empty queue: every signal received so far is already part of `state`.
    if (shouldRollOver()) await rollOver();

    const canAct = state.phase !== null && !state.paused && state.stage !== 'stalled';
    state.nextAction = canAct ? planNextAction(state.cycle, config, nowMs()) : null;
    if (!state.nextAction) {
      await condition(() => queue.length > 0 || shouldRollOver());
      if (queue.length === 0) await rollOver();
      continue;
    }
    const planned = state.nextAction;
    if ((await sleepUntil(planned.atMs)) === 'timer') {
      state.nextAction = null;
      await perform(planned);
    }
  }
}
