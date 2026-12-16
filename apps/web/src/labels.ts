export const STAGES: [string, string][] = [
  ['not_started', 'Not started'],
  ['triggered', 'Triggered'],
  ['awaiting_form', 'Waiting for form'],
  ['awaiting_install', 'Waiting for install'],
  ['awaiting_first_login', 'Waiting for first login'],
  ['adaptive_intake', 'Answering questions'],
  ['active', 'Active'],
  ['escalated', 'Escalated to CRO'],
  ['stalled', 'Stalled'],
]
const STAGE_NAMES = new Map(STAGES)
export const stageLabel = (stage: string | null) => STAGE_NAMES.get(stage ?? 'not_started') ?? stage ?? ''

const REASONS: Record<string, string> = {
  invalid_number: 'Invalid phone number',
  bounce: 'Email bounced',
  all_channels_failed: 'Message could not be delivered',
  delivery_timeout: 'No delivery confirmation',
  stuck: 'Too long in one stage',
  stage_drift: 'Database and workflow disagree',
  reminders_exhausted: 'No response after all reminders',
  stalled: 'Stalled: automatic messages stopped',
  missed_daily_log: 'Stopped logging study',
}
export const reasonLabel = (reason: string) => REASONS[reason] ?? reason

/** 95 -> "1m", 3700 -> "1h 1m", 200000 -> "2d 7h". */
export function duration(seconds: number | null): string {
  if (seconds === null) return '-'
  const m = Math.floor(seconds / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`
}

/** Can the step be sent again? Only while the engine is waiting on the family. */
export const canResend = (stage: string | null) =>
  ['awaiting_form', 'awaiting_install', 'awaiting_first_login', 'escalated', 'stalled'].includes(stage ?? '')
