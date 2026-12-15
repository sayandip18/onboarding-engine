import type { Channel, RecipientRole } from './notifications.js';

export interface TemplateDef {
  name: string;
  channel: Channel;
  recipient: RecipientRole;
  subject?: string;
  body: string;
  bypassQuietHours?: boolean;
}

/** One body for phone channels and a longer one for email. */
function def(name: string, recipient: RecipientRole, text: { sms: string; email: string; subject: string }): TemplateDef[] {
  return [
    { name, recipient, channel: 'whatsapp', body: text.sms },
    { name, recipient, channel: 'sms', body: text.sms },
    { name, recipient, channel: 'email', subject: text.subject, body: text.email },
  ];
}

/**
 * Seed templates (editable in the database / config later). Variables the engine always supplies:
 * studentFirstName, parentName, croName. Seeding never overwrites an edited template.
 */
export const DEFAULT_TEMPLATES: TemplateDef[] = [
  ...(['parent', 'student', 'cro'] as const).flatMap((r) =>
    def('test-message', r, {
      subject: 'Test message from Alcovia onboarding',
      sms: 'Test message for {{studentFirstName}} ({{recipientRole}}) from Alcovia onboarding.',
      email: 'Hello,\n\nThis is a test message for {{studentFirstName}} ({{recipientRole}}) from Alcovia onboarding.\n',
    }),
  ),
  ...def('cro-delivery-failed', 'cro', {
    subject: 'Could not reach {{parentName}} for {{studentFirstName}}',
    sms: 'Alcovia: could not reach {{parentName}} (student {{studentFirstName}}). Tried: {{channelsTried}}. Reason: {{reason}}. Please contact them directly.',
    email:
      'Hi {{croName}},\n\nWe could not reach {{parentName}}, parent of {{studentFirstName}}.\nChannels tried: {{channelsTried}}\nReason: {{reason}}\n\nPlease contact them directly.\n',
  }),
];
