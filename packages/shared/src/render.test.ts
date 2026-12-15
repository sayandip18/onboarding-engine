import { describe, expect, it } from 'vitest';
import { extractVariables, renderTemplate, TemplateError } from './render.js';
import { DEFAULT_TEMPLATES } from './templates.js';

describe('renderTemplate', () => {
  it('substitutes variables, tolerating inner spaces', () => {
    expect(renderTemplate('Hi {{ parentName }}, {{studentFirstName}} is {{age}}', { parentName: 'Neha', studentFirstName: 'Aarav', age: 15 }))
      .toBe('Hi Neha, Aarav is 15');
  });
  it('fails loudly on every missing variable', () => {
    try {
      renderTemplate('{{a}} {{b}} {{c}}', { a: 'x', c: '' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(TemplateError);
      expect((e as TemplateError).missing).toEqual(['b', 'c']);
    }
  });
  it('rejects malformed placeholders', () => {
    expect(() => renderTemplate('Hi {{ bad-name }}', { 'bad-name': 'x' })).toThrow(TemplateError);
    expect(() => renderTemplate('Hi {{name', { name: 'x' })).toThrow(TemplateError);
  });
  it('never re-scans substituted values', () => {
    expect(renderTemplate('{{a}}', { a: '{{b}}', b: 'LEAK' })).toBe('{{b}}');
  });
  it('extracts unique variable names', () => {
    expect(extractVariables('{{a}} {{b}} {{a}}')).toEqual(['a', 'b']);
  });
});

describe('DEFAULT_TEMPLATES', () => {
  it('are well formed and unique per (name, channel, recipient)', () => {
    const keys = DEFAULT_TEMPLATES.map((t) => `${t.name}|${t.channel}|${t.recipient}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const t of DEFAULT_TEMPLATES) {
      expect(() => extractVariables(t.body)).not.toThrow();
      expect(t.channel === 'email' ? !!t.subject : true).toBe(true);
    }
  });
});
