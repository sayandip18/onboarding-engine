import { describe, expect, it } from 'vitest';
import { ContactsSchema, ParentFormSchema } from './forms.js';

const ok = { school: 'DPS Pune', grade: '9' };

describe('ParentFormSchema', () => {
  it('accepts the minimum and treats blank optional fields as absent', () => {
    expect(ParentFormSchema.parse({ ...ok, studentPhone: ' ', goals: '' })).toEqual({ school: 'DPS Pune', grade: 9 });
  });
  it.each(['9811100002', '+91 98111 00002', '919811100002', '09811100002', '98111-00002'])('normalises %s', (studentPhone) => {
    expect(ParentFormSchema.parse({ ...ok, studentPhone }).studentPhone).toBe('+919811100002');
  });
  it('keeps a 10-digit number that itself starts with 91', () => {
    expect(ParentFormSchema.parse({ ...ok, studentPhone: '9123456789' }).studentPhone).toBe('+919123456789');
  });
  it('rejects bad input', () => {
    for (const bad of [{ ...ok, studentPhone: '12345' }, { ...ok, grade: '13' }, { ...ok, grade: '' }, { grade: 9 }, {}]) {
      expect(ParentFormSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('ContactsSchema', () => {
  const contacts = { studentPhone: '', parentName: 'Neha', parentPhone: '98222 00001', parentEmail: '', preferredChannel: 'whatsapp' };
  it('normalises numbers and stores blanks as null', () => {
    expect(ContactsSchema.parse(contacts)).toEqual({ ...contacts, studentPhone: null, parentPhone: '+919822200001', parentEmail: null });
  });
  it('insists on some way to reach the parent', () => {
    const r = ContactsSchema.safeParse({ ...contacts, parentPhone: ' ' });
    expect(r.error?.issues.map((i) => i.message)).toEqual(['the parent needs a phone number or an email']);
    expect(ContactsSchema.safeParse({ ...contacts, parentPhone: '12' }).success).toBe(false);
    expect(ContactsSchema.safeParse({ ...contacts, parentEmail: 'nope' }).success).toBe(false);
  });
});
