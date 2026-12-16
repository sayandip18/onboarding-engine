import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { WorkflowExecutionAlreadyStartedError, WorkflowIdReusePolicy, type Client } from '@temporalio/client';
import type pg from 'pg';
import {
  LIFECYCLE_WORKFLOW_TYPE,
  SIGNALS,
  workflowIdForStudent,
  type LifecycleInput,
  type TriggeredPayload,
} from '@onboarding/shared/lifecycle';
import type { TriggerSource } from '@onboarding/shared';
import type { Logger } from '@onboarding/shared/node';
import { ENV, LOGGER, PG_POOL, TEMPORAL_CLIENT } from '../infra/infra.module.js';
import type { ApiEnv } from '../env.js';

export interface StartResult {
  workflowId: string;
  /** True when the workflow already existed (running, or finished and rejected by the reuse policy). */
  alreadyOnboarding: boolean;
}

@Injectable()
export class OnboardingService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(TEMPORAL_CLIENT) private readonly client: Client,
    @Inject(ENV) private readonly env: ApiEnv,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  async currentClockOffsetMs(): Promise<number> {
    const { rows } = await this.pool.query<{ offset_ms: string }>('SELECT offset_ms FROM clock WHERE id = 1');
    return Number(rows[0]?.offset_ms ?? 0);
  }

  /**
   * The single entry point for both the payment and trial paths (DESIGN s4.1). Safe to call any
   * number of times for the same student: signalWithStart creates the workflow once, a repeat only
   * delivers an idempotent `triggered` signal, and a finished workflow is rejected by the reuse policy.
   */
  async startOnboarding(studentId: number, source: TriggerSource, idempotencyKey: string): Promise<StartResult> {
    const { rowCount } = await this.pool.query('SELECT 1 FROM students WHERE id = $1', [studentId]);
    if (!rowCount) throw new NotFoundException(`student ${studentId} not found`);

    const workflowId = workflowIdForStudent(studentId);
    const payload: TriggeredPayload = { source, idempotencyKey };
    const input: LifecycleInput = {
      studentId,
      source,
      idempotencyKey,
      clockOffsetMs: await this.currentClockOffsetMs(),
    };

    try {
      await this.client.workflow.signalWithStart(LIFECYCLE_WORKFLOW_TYPE, {
        workflowId,
        taskQueue: this.env.TEMPORAL_TASK_QUEUE,
        // Running or completed: never a second run. Only one a person terminated (demo reset) may start again.
        workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY,
        args: [input],
        signal: SIGNALS.triggered,
        signalArgs: [payload],
      });
      return { workflowId, alreadyOnboarding: false };
    } catch (err) {
      // A completed workflow with the same ID is exactly the "already onboarded" case: success, not failure.
      if (err instanceof WorkflowExecutionAlreadyStartedError) {
        this.log.info({ studentId, source }, 'onboarding already started; treating as success');
        return { workflowId, alreadyOnboarding: true };
      }
      throw err;
    }
  }
}
