import type { Channel, ErrorClass } from '@onboarding/shared';

/** Thrown by providers. `errorClass` drives retry (transient) versus fallback (permanent). */
export class ProviderError extends Error {
  constructor(
    readonly errorClass: ErrorClass,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'ProviderError';
  }
}

export interface ProviderSendRequest {
  to: string;
  subject?: string;
  body: string;
  /** The outbox key. Real providers that honor idempotency keys will not double send on a repeat. */
  idempotencyKey: string;
  /** Used by the mock for scoped failure injection only. */
  studentId?: number;
  recipient?: 'parent' | 'student' | 'cro';
}

export interface ProviderSendResult {
  providerMessageId: string;
  /** True when the provider recognised the key and returned the earlier message. */
  deduplicated: boolean;
}

export interface ProviderClient {
  readonly channel: Channel;
  send(req: ProviderSendRequest): Promise<ProviderSendResult>;
}

export type ProviderRegistry = Record<Channel, ProviderClient>;
