import type { Page } from '@playwright/test';

export interface Component {
  kind: 'heading' | 'navigation' | 'form' | 'input' | 'dropdown' | 'button' | 'link' | 'table' | 'message';
  name: string; locator: string; details: Record<string, unknown>;
}

/** Reads what a page offers. It only reads: nothing is clicked, typed or submitted. */
export function inspectPage(page: Page): Promise<{ components: Component[]; links: { href: string; label: string }[] }> {
  return page.evaluate(() => {
    const text = (value: string | null | undefined, limit = 200) => (value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
    const quote = (value: string) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
    const visible = (e: Element) => (e as HTMLElement).checkVisibility?.({ visibilityProperty: true }) ?? true;
    const all = <T extends Element>(selector: string, root: ParentNode = document) => [...root.querySelectorAll<T>(selector)].filter(visible);
    const labelOf = (e: Element): string => {
      const by = e.getAttribute('aria-labelledby')?.split(/\s+/).map((id) => document.getElementById(id)?.textContent).join(' ');
      const own = (e as HTMLInputElement).labels?.[0];
      const copy = own?.cloneNode(true) as HTMLElement | undefined;
      copy?.querySelectorAll('input, select, textarea').forEach((x) => x.remove());
      return text(e.getAttribute('aria-label') ?? by ?? copy?.textContent);
    };
    const components: any[] = [];
    const add = (kind: string, name: string, locator: string, details: object = {}) => {
      if (components.length < 500) components.push({ kind, name: name || '(no name)', locator: locator.slice(0, 1000), details });
    };

    for (const h of all('h1, h2, h3, [role=heading]')) if (text(h.textContent)) add('heading', text(h.textContent), `getByRole('heading', { name: ${quote(text(h.textContent))} })`, { level: Number(h.tagName[1]) || Number(h.getAttribute('aria-level')) || null });
    for (const n of all('nav, [role=navigation]')) add('navigation', labelOf(n) || 'Navigation', `getByRole('navigation')`, { items: all('a', n).map((a) => text(a.textContent, 80)).slice(0, 50) });

    const fields = 'input:not([type=hidden], [type=submit], [type=button], [type=reset], [type=image]), textarea, select, [role=combobox]:not(input)';
    const nameOf = (e: Element) => labelOf(e) || text(e.getAttribute('placeholder')) || text(e.getAttribute('name')) || text(e.id);
    all<HTMLFormElement>('form').forEach((f, i) => add('form', labelOf(f) || text(f.getAttribute('name')) || text(f.querySelector('h1, h2, h3, legend')?.textContent) || `Form ${i + 1}`, `locator('form').nth(${i})`, {
      method: (f.getAttribute('method') ?? 'get').toLowerCase(), action: f.getAttribute('action') ?? '', fields: all(fields, f).map(nameOf),
    }));
    for (const e of all<HTMLInputElement>(fields)) {
      const label = labelOf(e);
      const placeholder = text(e.getAttribute('placeholder'));
      const locator = label ? `getByLabel(${quote(label)})` : placeholder ? `getByPlaceholder(${quote(placeholder)})`
        : e.getAttribute('name') ? `locator(${quote(`[name="${e.getAttribute('name')}"]`)})` : e.id ? `locator(${quote(`#${CSS.escape(e.id)}`)})` : '';
      const options = e instanceof HTMLSelectElement ? [...(e as unknown as HTMLSelectElement).options].map((o) => text(o.text, 80)).slice(0, 100) : undefined;
      add(options || e.getAttribute('role') === 'combobox' ? 'dropdown' : 'input', nameOf(e), locator, {
        type: options ? 'select' : e.getAttribute('type') ?? e.tagName.toLowerCase(), required: e.required || e.getAttribute('aria-required') === 'true',
        ...(options && { options }), ...(e.pattern && { pattern: e.pattern }), ...(e.min && { min: e.min }), ...(e.max && { max: e.max }),
        ...(e.maxLength > 0 && { maxLength: e.maxLength }), ...(e.minLength > 0 && { minLength: e.minLength }),
        // What the browser would say if the form were submitted now.
        ...(e.validationMessage && { validationMessage: e.validationMessage }),
      });
    }
    for (const b of all<HTMLElement>('button, input[type=submit], input[type=button], [role=button]')) {
      const name = labelOf(b) || text(b.textContent) || text((b as HTMLInputElement).value) || text(b.title);
      add('button', name, name ? `getByRole('button', { name: ${quote(name)} })` : '', { submits: (b as HTMLButtonElement).type === 'submit' && !!(b as HTMLButtonElement).form, disabled: (b as HTMLButtonElement).disabled === true });
    }
    for (const t of all<HTMLTableElement>('table, [role=grid], [role=table]')) add('table', text(t.querySelector('caption')?.textContent) || labelOf(t) || 'Table', `getByRole('table')`, {
      columns: [...t.querySelectorAll('th, [role=columnheader]')].map((h) => text(h.textContent, 80)).slice(0, 50), rows: t.querySelectorAll('tbody tr, [role=row]').length,
    });
    for (const m of all('[role=alert], [role=status], [aria-live], .error, .invalid-feedback')) if (text(m.textContent)) add('message', text(m.textContent), `getByText(${quote(text(m.textContent))})`, { role: m.getAttribute('role') });
    const links: { href: string; label: string }[] = [];
    const listed = new Set<string>();
    for (const a of all<HTMLAnchorElement>('a[href]')) {
      const label = labelOf(a) || text(a.textContent) || text(a.querySelector('img')?.alt);
      if (!/^https?:/.test(a.href)) continue;
      links.push({ href: a.href, label });
      if (!listed.has(label) && listed.add(label)) add('link', label, label ? `getByRole('link', { name: ${quote(label)} })` : '', { href: a.getAttribute('href') });
    }
    return { components, links };
  }) as Promise<{ components: Component[]; links: { href: string; label: string }[] }>;
}
