import { ActivityFailure, proxyActivities } from '@temporalio/workflow';
import {
  NOTIFY_MAX_ATTEMPTS,
  notificationKey,
  type DeliveryResult,
  type MessageSpec,
  type SendResult,
} from '@onboarding/shared/notify';
import type { Channel } from '@onboarding/shared';
import type { Activities } from '../activities/index.js';

const db = proxyActivities<Activities>({
  startToCloseTimeout: '30 seconds',
  retry: { initialInterval: '1 second', maximumInterval: '30 seconds', backoffCoefficient: 2 },
});

/** Provider calls: transient failures retry with exponential backoff, at most 5 attempts (DESIGN s4.2). */
const provider = proxyActivities<Activities>({
  startToCloseTimeout: '30 seconds',
  retry: { initialInterval: '1 second', backoffCoefficient: 2, maximumInterval: '30 seconds', maximumAttempts: NOTIFY_MAX_ATTEMPTS },
});

/**
 * Delivers one message to one recipient with channel fallback (DESIGN s4.2). Never throws for delivery
 * problems: failures become dead rows plus attention items, and the CRO is told through a channel that works.
 * Deterministic, so safe to call from any workflow.
 */
export async function deliverMessage(spec: MessageSpec): Promise<DeliveryResult> {
  const plan = await db.planDelivery({ studentId: spec.studentId, recipient: spec.recipient, croTarget: spec.croTarget });
  if (plan.skip) return { delivered: false, skipped: true, channels: [] };

  const template = spec.template ?? spec.kind;
  const variables = { ...plan.baseVariables, ...spec.variables };

  const results = await Promise.all(
    plan.chains.map(async (chain) => {
      const tried: Channel[] = [];
      let last: SendResult | undefined;
      for (const channel of chain) {
        tried.push(channel);
        const key = notificationKey({ studentId: spec.studentId, kind: spec.kind, channel, round: spec.round, date: spec.date });
        try {
          last = await provider.sendNotification({
            key,
            studentId: spec.studentId,
            recipient: spec.recipient,
            channel,
            template,
            variables,
            croTarget: spec.croTarget,
            round: spec.round,
            supersedeLinks: spec.supersedeLinks,
            bypassQuietHours: spec.bypassQuietHours,
            configVersion: plan.configVersion,
            virtualNow: spec.virtualNow,
            virtualDueAt: spec.virtualDueAt,
          });
        } catch (err) {
          if (!(err instanceof ActivityFailure)) throw err;
          last = { outcome: 'failed', errorClass: 'transient', errorCode: 'activity_failed' };
        }
        if (last.outcome !== 'failed') return { delivered: true as const, channel, tried, last };
      }
      return { delivered: false as const, tried, last };
    }),
  );

  const anyDelivered = results.some((r) => r.delivered);
  for (const r of results) {
    if (r.delivered) continue;
    await db.recordChainFailure({
      studentId: spec.studentId,
      recipient: spec.recipient,
      kind: spec.kind,
      channelsTried: r.tried,
      lastNotificationId: r.last?.notificationId,
      errorCode: r.last?.errorCode ?? 'unknown',
      anyDelivered,
    });
  }
  if (plan.chains.length === 0) {
    await db.recordChainFailure({
      studentId: spec.studentId, recipient: spec.recipient, kind: spec.kind,
      channelsTried: [], errorCode: 'no_contact', anyDelivered: false,
    });
  }

  // Nobody was reached: tell the CRO. (A failed CRO message is only an attention item: no alert loop.)
  if (!anyDelivered && spec.recipient !== 'cro') {
    const failed = results.find((r) => !r.delivered);
    await deliverMessage({
      studentId: spec.studentId,
      kind: `cro-alert-${spec.kind}`,
      template: 'cro-delivery-failed',
      recipient: 'cro',
      round: spec.round,
      date: spec.date,
      bypassQuietHours: spec.bypassQuietHours,
      virtualNow: spec.virtualNow,
      variables: {
        channelsTried: results.flatMap((r) => r.tried).join(', ') || 'none',
        reason: failed?.last?.errorCode ?? 'no contact details',
      },
    });
  }

  return {
    delivered: anyDelivered,
    skipped: false,
    channels: results.flatMap((r) => (r.delivered ? [r.channel] : [])),
  };
}

/** One-shot delivery (admin "send test message", CRO alerts from sweeps). The workflow id is the dedupe key. */
export async function NotifyWorkflow(spec: MessageSpec): Promise<DeliveryResult> {
  return deliverMessage(spec);
}

/** Run on a schedule: raises attention items for messages that were sent but never delivered. */
export async function SweepWorkflow(): Promise<number> {
  return db.sweepStaleDeliveries();
}
