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
  ...def('parent-link', 'parent', {
    subject: 'Complete {{studentFirstName}}\'s Alcovia onboarding',
    sms: 'Hi {{parentName}}, welcome to Alcovia! Please complete {{studentFirstName}}\'s onboarding form: {{formLink}}',
    email: 'Hi {{parentName}},\n\nWelcome to Alcovia! Please complete {{studentFirstName}}\'s onboarding form:\n{{formLink}}\n',
  }),
  ...def('cro-fyi-started', 'cro', {
    subject: 'Onboarding started for {{studentFirstName}}',
    sms: 'FYI {{croName}}: onboarding started for {{studentFirstName}}; the family has been sent the form.',
    email: 'Hi {{croName}},\n\nOnboarding started for {{studentFirstName}}. The family has been sent the form link.\n',
  }),
  ...def('form-reminder', 'parent', {
    subject: 'Reminder: {{studentFirstName}}\'s onboarding form',
    sms: 'Reminder {{reminderNumber}}: {{parentName}}, please complete {{studentFirstName}}\'s onboarding form: {{formLink}}',
    email: 'Hi {{parentName}},\n\nA gentle reminder to complete {{studentFirstName}}\'s onboarding form:\n{{formLink}}\n',
  }),
  ...def('apk-link', 'parent', {
    subject: 'Install the Alcovia app for {{studentFirstName}}',
    sms: 'Hi {{parentName}}, thanks! Please install the Alcovia app for {{studentFirstName}}: {{apkLink}}',
    email: 'Hi {{parentName}},\n\nThank you for the form. Please install the Alcovia app for {{studentFirstName}}:\n{{apkLink}}\n',
  }),
  ...def('apk-link', 'student', {
    subject: 'Install the Alcovia app',
    sms: 'Hi {{studentFirstName}}, install the Alcovia app and log in: {{apkLink}}',
    email: 'Hi {{studentFirstName}},\n\nInstall the Alcovia app and log in:\n{{apkLink}}\n',
  }),
  ...def('cro-fyi-apk', 'cro', {
    subject: 'Form received for {{studentFirstName}}',
    sms: 'FYI {{croName}}: form received for {{studentFirstName}}; app install link sent.',
    email: 'Hi {{croName}},\n\nThe form for {{studentFirstName}} is in and the app install link has been sent.\n',
  }),
  ...def('install-reminder', 'parent', {
    subject: 'Reminder: install the Alcovia app',
    sms: 'Reminder {{reminderNumber}}: {{parentName}}, please install the Alcovia app for {{studentFirstName}}: {{apkLink}}',
    email: 'Hi {{parentName}},\n\nA reminder to install the Alcovia app for {{studentFirstName}}:\n{{apkLink}}\n',
  }),
  ...def('install-reminder-downloaded', 'parent', {
    subject: 'Reminder: open the Alcovia app',
    sms: 'Reminder {{reminderNumber}}: {{parentName}}, looks like you downloaded the Alcovia app. Please open it and log in with {{studentFirstName}}. Need it again? {{apkLink}}',
    email: 'Hi {{parentName}},\n\nLooks like you downloaded the Alcovia app. Please open it and log in with {{studentFirstName}}.\nNeed the link again?\n{{apkLink}}\n',
  }),
  ...def('login-reminder', 'parent', {
    subject: 'Reminder: log in to the Alcovia app',
    sms: 'Reminder {{reminderNumber}}: {{studentFirstName}} has the app but has not logged in yet. Please open it and log in.',
    email: 'Hi {{parentName}},\n\n{{studentFirstName}} has the app but has not logged in yet. Please open it and log in.\n',
  }),
  ...def('cro-fyi-reminder', 'cro', {
    subject: 'Reminder {{reminderNumber}} sent for {{studentFirstName}}',
    sms: 'FYI: reminder {{reminderNumber}} sent to {{parentName}} for {{studentFirstName}} ({{stageLabel}}). {{contextSummary}}',
    email: 'Hi {{croName}},\n\nReminder {{reminderNumber}} was sent to {{parentName}} for {{studentFirstName}} (waiting on: {{stageLabel}}).\nDelivery: {{contextSummary}}\n',
  }),
  ...def('cro-action-required', 'cro', {
    subject: 'Action needed: call {{parentName}} about {{studentFirstName}}',
    sms: 'ACTION: please call {{parentName}} about {{studentFirstName}} ({{stageLabel}}). Reminders sent: {{reminderNumber}}. Delivery: {{contextSummary}}',
    email: 'Hi {{croName}},\n\nPlease call {{parentName}} about {{studentFirstName}} (waiting on: {{stageLabel}}).\nReminders sent so far: {{reminderNumber}}\nDelivery: {{contextSummary}}\n',
  }),
  ...def('cro-escalation', 'cro', {
    subject: 'Escalation: {{studentFirstName}} is stuck at {{stageLabel}}',
    sms: 'ESCALATION: {{studentFirstName}} ({{stageLabel}}) has not progressed after {{reminderNumber}} reminders. Assigned CRO: {{assignedCroName}}. Delivery: {{contextSummary}}',
    email: 'Hi {{croName}},\n\n{{studentFirstName}} has not progressed past {{stageLabel}} after {{reminderNumber}} reminders.\nAssigned CRO: {{assignedCroName}}\nDelivery: {{contextSummary}}\n\nParent reminders now drop to once a day.\n',
  }),
  ...def('daily-log-nudge', 'student', {
    subject: 'Log today\'s study',
    sms: 'Hi {{studentFirstName}}, you have not logged your study today. It takes a few seconds: open the Alcovia app and tap Log study.',
    email: 'Hi {{studentFirstName}},\n\nYou have not logged your study today. It takes a few seconds: open the Alcovia app and tap Log study.\n',
  }),
  ...def('daily-log-parent', 'parent', {
    subject: '{{studentFirstName}} did not log any study yesterday',
    sms: 'Hi {{parentName}}, {{studentFirstName}} did not log any study yesterday (missed: {{missedDaysText}}). A quick reminder from you can help.',
    email: 'Hi {{parentName}},\n\n{{studentFirstName}} did not log any study yesterday (missed: {{missedDaysText}}). A quick reminder from you can help.\n',
  }),
  ...def('cro-missed-logs', 'cro', {
    subject: 'Action needed: {{studentFirstName}} has stopped logging study',
    sms: 'ACTION: {{studentFirstName}} has missed the daily log {{missedDaysText}}. Last log: {{lastLog}}. Last login: {{lastLogin}}. Automatic nudges are paused until the next log. Messages: {{contextSummary}}',
    email: 'Hi {{croName}},\n\n{{studentFirstName}} has missed the daily study log {{missedDaysText}}.\nLast log: {{lastLog}}\nLast login: {{lastLogin}}\nMessages to the family: {{contextSummary}}\n\nPlease call {{parentName}}. Automatic nudges are paused until the next log.\n',
  }),
];
