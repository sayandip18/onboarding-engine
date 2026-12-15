import { fileURLToPath } from 'node:url';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Channel, ChainFailure, DeliveryPlan, MessageSpec, RecipientRole, SendRequest, SendResult } from '@onboarding/shared';
import type { Activities } from '../activities/index.js';

let env: TestWorkflowEnvironment;
const workflowsPath = fileURLToPath(new URL('./index.ts', import.meta.url));
beforeAll(async () => void (env = await TestWorkflowEnvironment.createTimeSkipping()), 120_000);
afterAll(async () => void (await env?.teardown()));

type Behaviour = (req: SendRequest) => SendResult;

/** Fakes for the delivery activities: plans per recipient, a scripted send behaviour, and call recorders. */
async function run(plans: Partial<Record<RecipientRole, Channel[][]>>, behave: Behaviour, spec: Partial<MessageSpec> = {}) {
  const sends: SendRequest[] = [];
  const failures: ChainFailure[] = [];
  const activities = {
    planDelivery: async ({ recipient }: { recipient: RecipientRole }): Promise<DeliveryPlan> => ({
      configVersion: 1,
      chains: plans[recipient] ?? [],
      skip: false,
      baseVariables: { studentFirstName: 'Aarav', parentName: 'Neha', croName: 'Asha', recipientRole: recipient },
    }),
    sendNotification: async (req: SendRequest) => {
      sends.push(req);
      return behave(req);
    },
    recordChainFailure: async (f: ChainFailure) => void failures.push(f),
  } as unknown as Activities;
  const queue = `q-${Math.random().toString(36).slice(2)}`;
  const worker = await Worker.create({ connection: env.nativeConnection, taskQueue: queue, workflowsPath, activities });
  const full: MessageSpec = { studentId: 1, kind: 'parent-link', recipient: 'parent', round: 0, virtualNow: new Date().toISOString(), ...spec };
  const result = await worker.runUntil(env.client.workflow.execute('NotifyWorkflow', { taskQueue: queue, workflowId: `n-${queue}`, args: [full] }));
  return { result, sends, failures };
}

const ok = (id = 1): SendResult => ({ notificationId: id, outcome: 'sent' });
const permanent = (code: string): SendResult => ({ notificationId: 9, outcome: 'failed', errorClass: 'permanent', errorCode: code });

describe('deliverMessage', () => {
  it('sends parent phone and email chains in parallel, with deterministic keys', async () => {
    const { result, sends, failures } = await run({ parent: [['whatsapp', 'sms'], ['email']] }, () => ok());
    expect(result).toMatchObject({ delivered: true, channels: ['whatsapp', 'email'] });
    expect(sends.map((s) => s.key).sort()).toEqual(['student-1:parent-link:email:r0', 'student-1:parent-link:whatsapp:r0']);
    expect(failures).toEqual([]);
  });

  it('falls back to the next channel after a permanent failure, without an attention item', async () => {
    const { result, sends, failures } = await run({ parent: [['whatsapp', 'sms']] }, (r) => (r.channel === 'whatsapp' ? permanent('invalid_number') : ok()));
    expect(sends.map((s) => s.channel)).toEqual(['whatsapp', 'sms']);
    expect(result).toMatchObject({ delivered: true, channels: ['sms'] });
    expect(failures).toEqual([]);
  });

  it('when every channel fails: records the failure and alerts the CRO via a working channel', async () => {
    const { result, sends, failures } = await run(
      { parent: [['whatsapp', 'sms']], cro: [['email']] },
      (r) => (r.recipient === 'parent' ? permanent('invalid_number') : ok(2)),
    );
    expect(result.delivered).toBe(false);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ errorCode: 'invalid_number', channelsTried: ['whatsapp', 'sms'], anyDelivered: false, recipient: 'parent' });
    const alert = sends.find((s) => s.recipient === 'cro')!;
    expect(alert.template).toBe('cro-delivery-failed');
    expect(alert.key).toBe('student-1:cro-alert-parent-link:email:r0');
    expect(alert.variables).toMatchObject({ channelsTried: 'whatsapp, sms', reason: 'invalid_number', parentName: 'Neha' });
  });

  it('flags a bounced email as an attention item (normal) when WhatsApp still reached the parent, no CRO alert', async () => {
    const { result, sends, failures } = await run({ parent: [['whatsapp'], ['email']] }, (r) => (r.channel === 'email' ? permanent('bounce') : ok()));
    expect(result.delivered).toBe(true);
    expect(failures).toEqual([expect.objectContaining({ errorCode: 'bounce', anyDelivered: true, channelsTried: ['email'] })]);
    expect(sends.some((s) => s.recipient === 'cro')).toBe(false);
  });

  it('treats a recipient with no contact details as a failure; a CRO failure never alerts the CRO again', async () => {
    const none = await run({ parent: [] , cro: [['email']] }, () => ok());
    expect(none.failures[0]).toMatchObject({ errorCode: 'no_contact' });
    expect(none.sends.map((s) => s.recipient)).toEqual(['cro']);

    const croDown = await run({ cro: [['email']] }, () => permanent('bounce'), { recipient: 'cro', kind: 'cro-fyi' });
    expect(croDown.sends).toHaveLength(1);
    expect(croDown.failures).toHaveLength(1);
  });
});
