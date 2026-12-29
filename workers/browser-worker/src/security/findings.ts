/** Turns the reports of the scanners into findings of one form. No programs run here, so everything can be tested by itself. */
export interface Finding {
  fingerprint: string; tool: 'zap' | 'trivy' | 'gitleaks'; category: 'web' | 'dependency' | 'configuration' | 'secret'; rule: string; title: string; severity: 'info' | 'low' | 'medium' | 'high' | 'critical';
  confidence: string; description: string; solution: string; location: string; target: string; details: Record<string, unknown>;
}
export interface Component { name: string; version: string; kind: string; licences: string[]; purl: string }
type Json = any;

const cut = (value: unknown, length: number): string => { const text = String(value ?? '').trim(); return text.length > length ? `${text.slice(0, length - 2)} …` : text; };
/** ZAP writes paragraphs as HTML. */
export const plain = (html: unknown): string => String(html ?? '').replace(/<\/p>\s*<p>/g, '\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').trim();
const links = (all: unknown[]): string[] => [...new Set(all.map(String).filter((u) => /^https?:\/\/[^\s"'<>]+$/.test(u) && u.length < 500))].slice(0, 10);
/** The page without the values of its parameters, which are made up by the scanner. */
export function place(uri: string): string { try { const u = new URL(uri); const names = [...new Set(u.searchParams.keys())]; return u.origin + u.pathname + (names.length ? `?${names.map((n) => `${encodeURIComponent(n)}=1`).join('&')}` : ''); } catch { return uri.split('?')[0]!; } }

export function zapFindings(report: Json, base: string): Finding[] {
  const origin = new URL(base).origin;
  const found = new Map<string, Finding>();
  for (const site of report.site ?? []) {
    if (site['@name'] !== origin) continue; // links lead elsewhere, but only the permitted address counts
    for (const a of site.alerts ?? []) {
      // What ZAP saw by looking is one finding for the site. What it found by attacking is one for each place that has to be repaired.
      const groups = new Map<string, Json[]>();
      for (const i of a.instances ?? []) {
        const where = new URL(i.uri, base).pathname;
        const key = i.attack ? `${i.method} ${where} ${i.param}` : '';
        groups.set(key, [...(groups.get(key) ?? []), i]);
      }
      for (const [key, instances] of groups) {
        const places = [...new Map(instances.map((i) => [`${i.method} ${place(i.uri)} ${i.param}`, { method: cut(i.method, 10), url: cut(place(i.uri), 900), param: cut(i.param, 200), attack: cut(i.attack, 400), evidence: cut(i.evidence, 400) }])).values()];
        const fingerprint = `zap:${a.alertRef ?? a.pluginid}:${key}`.slice(0, 600);
        found.set(fingerprint, {
          fingerprint, tool: 'zap', category: 'web', rule: String(a.alertRef ?? a.pluginid), title: cut(a.name ?? a.alert, 500), severity: (['info', 'low', 'medium', 'high'] as const)[Number(a.riskcode)] ?? 'info',
          confidence: ({ 1: 'Low', 2: 'Medium', 3: 'High', 4: 'Confirmed' } as Record<string, string>)[a.confidence] ?? '', description: cut(plain(a.desc), 4000), solution: cut(plain(a.solution), 3000),
          location: cut(`${places[0]?.method ?? ''} ${places[0]?.url ?? ''}${places.length > 1 ? ` and ${places.length - 1} more` : ''}`, 1000), target: origin,
          details: { places: places.slice(0, 20), count: instances.length, cwe: Number(a.cweid) > 0 ? [`CWE-${a.cweid}`] : [], links: links(plain(a.reference).split(/\s+/)), other: cut(plain(a.otherinfo), 1000) },
        });
      }
    }
  }
  return [...found.values()];
}

const SEVERITY: Record<string, Finding['severity']> = { CRITICAL: 'critical', HIGH: 'high', MEDIUM: 'medium', LOW: 'low', UNKNOWN: 'info' };

export function trivyFindings(report: Json, target: string): Finding[] {
  return (report.Results ?? []).flatMap((r: Json): Finding[] => [
    ...(r.Vulnerabilities ?? []).map((v: Json): Finding => ({
      // Without the version: an update that does not help is the same finding.
      fingerprint: `trivy:${v.VulnerabilityID}:${v.PkgName}:${r.Class === 'os-pkgs' ? 'system' : r.Target}${v.PkgPath ? `:${v.PkgPath}` : ''}`.slice(0, 600),
      tool: 'trivy', category: 'dependency', rule: cut(v.VulnerabilityID, 200), title: cut(`${v.PkgName} ${v.InstalledVersion}: ${v.Title || v.VulnerabilityID}`, 500), severity: SEVERITY[v.Severity] ?? 'info', confidence: '',
      description: cut(v.Description, 3000), solution: v.FixedVersion ? `Update ${v.PkgName} to ${v.FixedVersion}${/,/.test(v.FixedVersion) ? ', whichever belongs to the line you use' : ''}.` : `No repaired version of ${v.PkgName} is known yet. Consider another package, or check whether the weak part is used at all.`,
      location: cut(v.PkgPath || r.Target, 1000), target,
      details: { package: cut(v.PkgName, 300), installed: cut(v.InstalledVersion, 100), fixed: cut(v.FixedVersion, 300), purl: v.PkgIdentifier?.PURL ?? '', cwe: (v.CweIDs ?? []).slice(0, 10), score: Math.max(0, ...Object.values(v.CVSS ?? {}).map((c: Json) => Number(c.V3Score ?? c.V2Score) || 0)) || null, links: links([v.PrimaryURL, ...(v.References ?? [])]) },
    })),
    ...(r.Misconfigurations ?? []).filter((m: Json) => m.Status !== 'PASS').map((m: Json): Finding => ({
      fingerprint: `trivy:${m.ID}:${r.Target}:${cut(m.CauseMetadata?.Resource, 200)}`.slice(0, 600), tool: 'trivy', category: 'configuration', rule: cut(m.ID, 200), title: cut(m.Title, 500), severity: SEVERITY[m.Severity] ?? 'info', confidence: '',
      description: cut(`${m.Message ? `${m.Message}\n` : ''}${m.Description ?? ''}`, 3000), solution: cut(m.Resolution, 2000), location: cut(`${r.Target}${m.CauseMetadata?.StartLine ? `, line ${m.CauseMetadata.StartLine}` : ''}`, 1000), target,
      details: { links: links([m.PrimaryURL, ...(m.References ?? [])]) },
    })),
  ]);
}

/** Gitleaks already leaves the secrets out of its report. */
export function secretFindings(report: Json[], target: string): Finding[] {
  return report.map((l): Finding => ({
    fingerprint: `gitleaks:${l.Fingerprint}`.slice(0, 600), tool: 'gitleaks', category: 'secret', rule: cut(l.RuleID, 200), title: cut(`Secret in ${l.File}: ${String(l.RuleID).replace(/-/g, ' ')}`, 500), severity: 'high', confidence: '',
    description: cut(l.Description, 2000), solution: 'Withdraw this key or password where it was issued and use a new one. Deleting it from the file is not enough, because it stays in the history of the repository.',
    location: cut(`${l.File}, line ${l.StartLine}, commit ${String(l.Commit).slice(0, 12)}`, 1000), target, details: { commit: cut(l.Commit, 64), author: cut(l.Author, 200), date: cut(l.Date, 40), links: [] },
  }));
}

export function components(sbom: Json): Component[] {
  const all = (sbom.components ?? []).filter((c: Json) => c.purl && c.name).map((c: Json): Component => ({
    name: cut(c.group ? `${c.group}/${c.name}` : c.name, 300), version: cut(c.version, 100), kind: String(/^pkg:([^/]+)\//.exec(c.purl)?.[1] ?? ''), purl: cut(c.purl, 1000),
    licences: (c.licenses ?? []).map((l: Json) => cut(l.license?.id ?? l.license?.name ?? l.expression, 100)).filter(Boolean).slice(0, 10),
  }));
  return [...new Map(all.map((c: Component) => [c.purl, c])).values()] as Component[];
}

/** The plan that ZAP follows. JSON is valid YAML. */
export function zapPlan(o: { base: string; active: boolean; api?: string; exclude: string[]; minutes: number; known: { url: string; method: string }[]; header?: { name: string; value: string }; out: string }): object {
  const base = new URL(o.base);
  const root = base.origin + base.pathname.replace(/\/+$/, '');
  const quote = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // After the address comes the end, a path, or a question. Never more of the host name.
  const inside = `${quote(root)}([/?].*)?`;
  const jobs: object[] = [{ type: 'passiveScan-config', parameters: { maxAlertsPerRule: 30, scanOnlyInScope: true, maxBodySizeInBytesToScan: 2_000_000 } }];
  if (o.header) jobs.push({ type: 'replacer', parameters: { deleteAllRules: true }, rules: [{ description: 'sign-in', url: inside, matchType: 'req_header', matchString: o.header.name, matchRegex: false, replacementString: o.header.value }] });
  const known = o.known.filter((k) => k.url === root || k.url.startsWith(`${root}/`) || k.url.startsWith(`${root}?`));
  if (known.length) jobs.push({ type: 'requestor', parameters: {}, requests: known.map((k) => ({ url: k.url, method: k.method })) });
  if (o.api) jobs.push({ type: 'openapi', parameters: { apiUrl: root + o.api, targetUrl: root, context: 'target' } });
  // Only a scan that may attack also fills in and sends forms.
  else jobs.push({ type: 'spider', parameters: { context: 'target', url: `${root}/`, maxDuration: Math.min(10, o.minutes), maxChildren: 200, postForm: o.active, processForm: o.active } });
  jobs.push({ type: 'passiveScan-wait', parameters: { maxDuration: 5 } });
  if (o.active) jobs.push({ type: 'activeScan', parameters: { context: 'target', maxScanDurationInMins: o.minutes, threadPerHost: 2 } });
  for (const [template, reportFile] of [['traditional-json', 'zap.json'], ['traditional-html', 'zap.html']]) jobs.push({ type: 'report', parameters: { template, reportDir: o.out, reportFile, reportTitle: 'TestiQ security scan', displayReport: false } });
  return {
    env: {
      contexts: [{ name: 'target', urls: [`${root}/`], includePaths: [inside], excludePaths: ['(?i).*(log-?out|sign-?out|log-?off).*', ...o.exclude.map((p) => `${quote(root + p)}.*`)] }],
      parameters: { failOnError: true, failOnWarning: false, progressToStdout: true },
    },
    jobs,
  };
}
