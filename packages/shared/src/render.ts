// Strict template renderer: a placeholder with no value is an error, never an empty string.
export class TemplateError extends Error {
  constructor(
    message: string,
    readonly missing: string[] = [],
  ) {
    super(message);
    this.name = 'TemplateError';
  }
}

const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

export function extractVariables(template: string): string[] {
  return [...new Set([...template.matchAll(PLACEHOLDER)].map((m) => m[1]!))];
}

export function renderTemplate(template: string, vars: Record<string, string | number | null | undefined>): string {
  const leftover = template.replace(PLACEHOLDER, '');
  if (leftover.includes('{{') || leftover.includes('}}')) {
    throw new TemplateError('malformed placeholder (expected {{name}})');
  }
  const missing = extractVariables(template).filter((v) => vars[v] === undefined || vars[v] === null || vars[v] === '');
  if (missing.length) throw new TemplateError(`missing template variables: ${missing.join(', ')}`, missing);
  // Single pass over the template: substituted values are never re-scanned, so they cannot inject placeholders.
  return template.replace(PLACEHOLDER, (_, name: string) => String(vars[name]));
}
