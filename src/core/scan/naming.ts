import { buildComponents } from './components';
import { AMBIGUOUS, markStates, resolveStateValue } from './states';

export interface NamingIssue { path: string; name: string; kind: string; where: 'name' | 'label' | 'flow condition' | 'code literal'; token: string; state: string; severity: 'error' | 'warning' }
export interface NamingOptions { /** Tokens to ignore, for example IN, OR, CO. */ allow?: string[] }
export interface NamingReport { ok: boolean; components: number; issues: NamingIssue[] }

/** Engine rule: no state code or name in a component name or label, a flow condition or an Apex string literal. Ambiguous codes (IN, OR, PA) are warnings. */
export function checkNaming(files: { path: string; content: string }[], options: NamingOptions = {}): NamingReport {
  const allow = new Set(options.allow ?? []);
  const { comps } = buildComponents(files);
  const issues: NamingIssue[] = [];
  for (const c of comps) {
    const seen = new Set<string>();
    for (const [where, text] of [['name', c.name], ['label', c.label]] as const) {
      if (where === 'label' && (!text || text === c.name)) continue;
      for (const t of markStates(text)) {
        if (!t.code || allow.has(t.text) || seen.has(`${where}${t.code}`)) continue;
        seen.add(`${where}${t.code}`);
        issues.push({ path: c.path, name: c.name, kind: c.kind, where, token: t.text, state: t.code, severity: AMBIGUOUS.has(t.code) && t.via === 'code' ? 'warning' : 'error' });
      }
    }
    if (c.flow) for (const t of c.flow.stateTests) issues.push({ path: c.path, name: c.name, kind: c.kind, where: 'flow condition', token: t.value, state: t.code, severity: 'error' });
    if (c.kind === 'apex') for (const t of c.tests) issues.push({ path: c.path, name: c.name, kind: c.kind, where: 'code literal', token: t.value, state: t.code, severity: 'error' });
    if (c.kind === 'apex') {
      for (const [k, v] of c.consts) { if (!k.startsWith('lit')) continue; const code = resolveStateValue(v.value); if (code && !AMBIGUOUS.has(code) && !allow.has(v.value) && !issues.some((i) => i.path === c.path && i.where === 'code literal' && i.state === code)) issues.push({ path: c.path, name: c.name, kind: c.kind, where: 'code literal', token: v.value, state: code, severity: 'error' }); }
    }
  }
  issues.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.where < b.where ? -1 : a.token < b.token ? -1 : 1));
  return { ok: !issues.some((i) => i.severity === 'error'), components: comps.length, issues };
}
