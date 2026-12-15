import { condition, defineQuery, defineSignal, log, proxyActivities, setHandler } from '@temporalio/workflow';
import {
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
import type { Stage } from '@onboarding/shared';
import type { Activities } from '../activities/index.js';

const { recordStage, setPaused } = proxyActivities<Activities>({
  startToCloseTimeout: '30 seconds',
  retry: { initialInterval: '1 second', maximumInterval: '30 seconds', backoffCoefficient: 2 },
});

const triggered = defineSignal<[TriggeredPayload]>(SIGNALS.triggered);
const formSubmitted = defineSignal(SIGNALS.formSubmitted);
const appInstalled = defineSignal(SIGNALS.appInstalled);
const firstLogin = defineSignal(SIGNALS.firstLogin);
const intakeCompleted = defineSignal(SIGNALS.intakeCompleted);
const pause = defineSignal(SIGNALS.pause);
const resume = defineSignal(SIGNALS.resume);
const resendStep = defineSignal<[ResendPayload?]>(SIGNALS.resendStep);
const clockChanged = defineSignal<[ClockChangedPayload]>(SIGNALS.clockChanged);
const getStage = defineQuery<StageSnapshot>(QUERIES.getStage);

type QueueItem = LifecycleEvent | 'pause' | 'resume';

/**
 * Per-student state machine (DESIGN s3). Owns the stages and all waiting; does no I/O itself.
 * Signals only enqueue; one loop applies them in order, each transition through recordStage
 * before the workflow proceeds. Reminder loops, escalation and the monitor arrive in later phases.
 */
export async function LifecycleWorkflow(input: LifecycleInput): Promise<void> {
  const state = {
    stage: null as Stage | null,
    paused: false,
    clockOffsetMs: input.clockOffsetMs,
    resendCount: 0,
  };
  const queue: QueueItem[] = [];

  /** Virtual time: deterministic workflow Date.now() plus the clock offset (DESIGN s4.3). */
  const virtualNow = () => new Date(Date.now() + state.clockOffsetMs).toISOString();

  // The start signal carries the same data as the input. A second delivery (duplicate trigger on a
  // running workflow) is deliberately a no-op.
  setHandler(triggered, (p) => log.info('trigger signal received', { source: p.source, key: p.idempotencyKey }));
  setHandler(formSubmitted, () => void queue.push('formSubmitted'));
  setHandler(appInstalled, () => void queue.push('appInstalled'));
  setHandler(firstLogin, () => void queue.push('firstLogin'));
  setHandler(intakeCompleted, () => void queue.push('intakeCompleted'));
  setHandler(pause, () => void queue.push('pause'));
  setHandler(resume, () => void queue.push('resume'));
  setHandler(resendStep, () => void (state.resendCount += 1));
  setHandler(clockChanged, (p) => void (state.clockOffsetMs = p.offsetMs));
  setHandler(getStage, (): StageSnapshot => ({ ...state }));

  async function enter(stage: Stage, reason?: string) {
    await recordStage({
      studentId: input.studentId,
      stage,
      enteredAt: virtualNow(),
      source: input.source,
      reason,
      triggerSource: stage === 'triggered' ? input.source : undefined,
    });
    state.stage = stage;
  }

  await enter('triggered', 'onboarding started');
  await enter('awaiting_form', 'link sent');

  for (;;) {
    await condition(() => queue.length > 0);
    const item = queue.shift()!;

    if (item === 'pause' || item === 'resume') {
      const wantPaused = item === 'pause';
      if (state.paused !== wantPaused) {
        await setPaused({ studentId: input.studentId, paused: wantPaused });
        state.paused = wantPaused;
      }
      continue;
    }

    const next = nextStage(state.stage, item);
    if (next === null) {
      log.info('ignoring event that does not apply', { event: item, stage: state.stage });
      continue;
    }
    await enter(next, item);
  }
}
