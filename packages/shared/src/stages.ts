import { z } from 'zod';

/** Lifecycle stages (DESIGN s3). `stalled` is the terminal "needs a human" state from s4.4. */
export const STAGES = [
  'triggered',
  'awaiting_form',
  'awaiting_install',
  'awaiting_first_login',
  'adaptive_intake',
  'active',
  'escalated',
  'stalled',
] as const;

export const StageSchema = z.enum(STAGES);
export type Stage = z.infer<typeof StageSchema>;

/** Stages in which the engine is waiting on the family and runs the reminder loop. */
export const WAITING_STAGES = ['awaiting_form', 'awaiting_install', 'awaiting_first_login'] as const;
export type WaitingStage = (typeof WAITING_STAGES)[number];

export function isWaitingStage(stage: Stage): stage is WaitingStage {
  return (WAITING_STAGES as readonly string[]).includes(stage);
}

export const TRIGGER_SOURCES = ['razorpay', 'trial'] as const;
export const TriggerSourceSchema = z.enum(TRIGGER_SOURCES);
export type TriggerSource = z.infer<typeof TriggerSourceSchema>;
