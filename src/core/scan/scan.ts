import { buildComponents, type Comp, type ComponentKind, type Skipped } from './components';
import { similarity } from './flow';
import { AMBIGUOUS, CODE_TO_NAME, markStates, resolveStateValue, type Tok } from './states';
import { draftSpecs, type DraftFile } from './draft';

export interface MetadataFile { path: string; content: string | null }
export interface ScanOptions {
  /** Flows with at least this structural similarity (0 to 1) are one copy group. Default 0.75. */
  similarityThreshold?: number;
  /** Flows with fewer elements than this are not compared. Default 3. */
  minFlowElements?: number;
  /** Tokens that are never read as a state code, for example IN, OR, CO. */
  allow?: string[];
  /** How many findings the text report prints. Default 10. */
  topFindings?: number;
}

export type Verdict = 'near-copy' | 'drifted' | 'different-structure' | 'name-pattern';

export interface GroupMember { path: string; name: string; kind: ComponentKind; state: string | null; label: string }
export interface ConstantDiff {
  /** Position of the value inside the component, stable across copies. */
  key: string;
  /** The field or variable the value belongs to, when known. */
  context: string;
  location: string;
  /** Value per state (or per member name when no state is known). null means the copy has no such value. */
  values: Record<string, string | null>;
  /** True when each copy holds its own state code or name. That is the state itself, not a rule. */
  stateSelector: boolean;
}
export interface CopyGroup {
  id: string;
  kind: ComponentKind;
  stem: string;
  members: GroupMember[];
  states: string[];
  similarity: { min: number; avg: number } | null;
  verdict: Verdict;
  constants: ConstantDiff[];
  structuralDifferences: { member: string; extra: string[]; missing: string[] }[];
}
export interface Finding {
  id: string;
  severity: 'high' | 'medium' | 'low';
  kind: 'copy-group' | 'drifted-constants' | 'state-branching' | 'record-type-per-state' | 'state-named-components' | 'duplicate-fields';
  title: string;
  detail: string;
  paths: string[];
  states: string[];
}
export interface StateBranch { path: string; name: string; kind: ComponentKind; where: string; field: string; value: string; state: string }
export interface ScoreBreakdown { nameCoverage: number; duplication: number; stateBranching: number; drift: number }
export interface ScanReport {
  tool: 'statespec';
  version: string;
  status: 'scored' | 'no-metadata';
  totals: {
    files: number; recognizedFiles: number; ignoredFiles: number; skippedFiles: number; components: number; byKind: Record<string, number>;
    statesDetected: string[]; stateNamedComponents: number; flows: number; flowsStateNamed: number; flowsTestingState: number;
    recordTypesPerState: number; validationRulesPerState: number; fieldsPerState: number; componentsTestingState: number;
    copyGroups: number; redundantCopies: number; driftedConstants: number;
  };
  score: { value: number; band: 'low' | 'moderate' | 'high' | 'severe'; breakdown: ScoreBreakdown; formula: string } | null;
  states: { code: string; name: string; components: number }[];
  copyGroups: CopyGroup[];
  stateBranches: StateBranch[];
  findings: Finding[];
  drafts: { base: DraftFile; states: DraftFile[] };
  skipped: Skipped[];
  limits: { items: string[]; text: string; url: string };
}

const VERSION = '0.1.0';
export const SCORE_FORMULA = 'score = round(30*nameCoverage + 40*duplication + 20*stateBranching + 10*drift); nameCoverage = min(1, 4*stateNamed/components); duplication = 1-exp(-redundantCopies/8); stateBranching = 1-exp(-componentsTestingState/6); drift = 1-exp(-driftedConstants/10). Bands: 0-19 low, 20-39 moderate, 40-59 high, 60-100 severe.';
export const LIMITS_URL = 'https://www.getclientell.com/salesforce-health-check';
export const LIMIT_ITEMS = [
  'Which flow versions are active. A repo holds every version. The org runs one.',
  'Real usage: which copies run today, how often, and for how many users.',
  'Permissions: who can reach each component through profiles, permission sets and sharing.',
  'Data: real picklist values and record counts.',
  'Changes made in Setup and never pulled into the repo, and managed packages.',
  'Run-time dependencies: reports, list views, layouts and formulas that point at a field.'
];

interface Det {
  comp: Comp; hits: { code: string; via: 'code' | 'name' | 'label'; text: string }[]; rawStem: string | null;
  accepted: { code: string; via: string }[]; testCodes: Set<string>; state: string | null; stem: string | null; stemDisplay: string | null;
}

const KIND_ORDER: ComponentKind[] = ['flow', 'validationRule', 'recordType', 'field', 'object', 'layout', 'permissionSet', 'profile', 'apex', 'flexiPage', 'report', 'other'];
const round3 = (n: number) => Math.round(n * 1000) / 1000;

class UF { p: number[]; constructor(n: number) { this.p = Array.from({ length: n }, (_, i) => i); } f(x: number): number { while (this.p[x] !== x) { this.p[x] = this.p[this.p[x]]; x = this.p[x]; } return x; } u(a: number, b: number) { const x = this.f(a), y = this.f(b); if (x !== y) this.p[Math.max(x, y)] = Math.min(x, y); } }

function describeSig(k: string): string { return k.replace(/^(n:|pv=|type=|ref=)/, (m) => (m === 'n:' ? '' : m)).replace(/\|/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90); }

/** Scan Salesforce metadata files for state copies. Pure and deterministic: the same files give the same report. */
export function scanMetadata(files: MetadataFile[], options: ScanOptions = {}): ScanReport {
  const thr = options.similarityThreshold ?? 0.75;
  const minEl = options.minFlowElements ?? 3;
  const allow = new Set(options.allow ?? []);
  const { comps, skipped, ignored } = buildComponents(files);

  // ---- 1. state tokens in names and labels
  const dets: Det[] = comps.map((comp) => {
    const stemSrc = comp.kind === 'layout' ? comp.label || comp.name : comp.name;
    const nameToks = markStates(stemSrc);
    const hits: Det['hits'] = [];
    for (const t of nameToks) if (t.code && !allow.has(t.text)) hits.push({ code: t.code, via: t.via ?? 'code', text: t.text });
    for (const t of markStates(comp.label)) if (t.code && !allow.has(t.text) && !hits.some((h) => h.code === t.code)) hits.push({ code: t.code, via: 'label', text: t.text });
    const testCodes = new Set<string>();
    for (const t of comp.kind === 'flow' ? comp.flow!.stateTests : comp.tests) testCodes.add(t.code);
    const rawStem = hits.length ? nameToks.map((t: Tok) => (t.code ? '*' : t.text.toLowerCase())).join('_') : null;
    return { comp, hits, rawStem, accepted: [], testCodes, state: null, stem: null, stemDisplay: null };
  });

  // ---- 2. corroborate ambiguous codes (IN, OR, PA, ...) inside families of similar names
  const buckets = new Map<string, Det[]>();
  for (const d of dets) if (d.rawStem !== null) { const k = `${d.comp.kind}|${d.comp.object}|${d.rawStem}`; (buckets.get(k) ?? buckets.set(k, []).get(k)!).push(d); }
  for (const d of dets) {
    const fam = d.rawStem !== null ? buckets.get(`${d.comp.kind}|${d.comp.object}|${d.rawStem}`)! : [];
    const codes = new Set(fam.flatMap((x) => x.hits.map((h) => h.code)));
    const strong = [...codes].some((c) => !AMBIGUOUS.has(c));
    for (const h of d.hits) {
      const ok = !AMBIGUOUS.has(h.code) || h.text.length > 2 || d.testCodes.has(h.code) || (codes.size >= 2 && (strong || codes.size >= 3));
      if (ok && !d.accepted.some((a) => a.code === h.code)) d.accepted.push({ code: h.code, via: h.via });
    }
    d.state = d.accepted[0]?.code ?? (d.testCodes.size === 1 ? [...d.testCodes][0] : null);
    if (d.accepted.length) {
      const toks = markStates(d.comp.kind === 'layout' ? d.comp.label || d.comp.name : d.comp.name);
      const acc = new Set(d.accepted.map((a) => a.code));
      d.stem = toks.map((t) => (t.code && acc.has(t.code) ? '*' : t.text.toLowerCase())).join('_');
      d.stemDisplay = toks.map((t) => (t.code && acc.has(t.code) ? '*' : t.text)).join('_');
    }
  }

  // ---- 3. group copies
  const n = dets.length;
  const uf = new UF(n);
  const sim = new Map<string, number>();
  const simOf = (i: number, j: number): number | null => {
    const a = dets[i].comp.features, b = dets[j].comp.features;
    if (!a || !b) return null;
    const k = i < j ? `${i}:${j}` : `${j}:${i}`;
    let v = sim.get(k);
    if (v === undefined) { v = similarity(a, b); sim.set(k, v); }
    return v;
  };
  const stemBuckets = new Map<string, number[]>();
  dets.forEach((d, i) => { if (d.stem !== null) { const k = `${d.comp.kind}|${d.comp.object}|${d.stem}`; (stemBuckets.get(k) ?? stemBuckets.set(k, []).get(k)!).push(i); } });
  for (const idx of stemBuckets.values()) {
    for (let x = 0; x < idx.length; x++) for (let y = x + 1; y < idx.length; y++) {
      const s = simOf(idx[x], idx[y]);
      if (s === null || s >= 0.3) uf.u(idx[x], idx[y]);
    }
  }
  const flowBlocks = new Map<string, number[]>();
  dets.forEach((d, i) => { if (d.state && d.comp.kind === 'flow' && d.comp.nodes >= minEl) { const f = d.comp.flow!; const k = `${f.object}|${f.processType}|${f.triggerType}`; (flowBlocks.get(k) ?? flowBlocks.set(k, []).get(k)!).push(i); } });
  for (const idx of flowBlocks.values()) {
    if (idx.length > 300) continue;
    for (let x = 0; x < idx.length; x++) for (let y = x + 1; y < idx.length; y++) { if (uf.f(idx[x]) === uf.f(idx[y])) continue; const s = simOf(idx[x], idx[y]); if (s !== null && s >= thr) uf.u(idx[x], idx[y]); }
  }
  const classes = new Map<number, number[]>();
  for (let i = 0; i < n; i++) { const r = uf.f(i); (classes.get(r) ?? classes.set(r, []).get(r)!).push(i); }

  const groups: CopyGroup[] = [];
  for (const idx of classes.values()) {
    if (idx.length < 2) continue;
    const ds = idx.map((i) => dets[i]).sort((a, b) => (a.comp.name < b.comp.name ? -1 : a.comp.name > b.comp.name ? 1 : a.comp.path < b.comp.path ? -1 : 1));
    const states = [...new Set(ds.map((d) => d.state).filter((s): s is string => !!s))].sort();
    if (states.length < 2) continue;
    const kind = ds[0].comp.kind;
    const ii = ds.map((d) => dets.indexOf(d));
    // similarity stats
    const sims: number[] = []; const rowSum = new Map<number, number>();
    for (let x = 0; x < ii.length; x++) for (let y = x + 1; y < ii.length; y++) {
      const s = simOf(ii[x], ii[y]);
      if (s !== null) { sims.push(s); rowSum.set(x, (rowSum.get(x) ?? 0) + s); rowSum.set(y, (rowSum.get(y) ?? 0) + s); }
    }
    const simStat = sims.length ? { min: round3(Math.min(...sims)), avg: round3(sims.reduce((a, b) => a + b, 0) / sims.length) } : null;
    const verdict: Verdict = !simStat ? 'name-pattern' : simStat.avg >= 0.85 && simStat.min >= 0.75 ? 'near-copy' : simStat.avg >= 0.45 ? 'drifted' : 'different-structure';
    // member labels: the state code, else the member name
    const labels: string[] = []; const used = new Set<string>();
    for (const d of ds) { let l = d.state ?? d.comp.name; if (used.has(l)) l = `${l} (${d.comp.name})`; used.add(l); labels.push(l); }
    const members: GroupMember[] = ds.map((d, i) => ({ path: d.comp.path, name: d.comp.name, kind: d.comp.kind, state: d.state, label: labels[i] }));
    const stems = new Set(ds.map((d) => d.stemDisplay).filter(Boolean));
    let stem = stems.size === 1 ? [...stems][0]! : '';
    if (!stem) { let p = ds[0].comp.name; for (const d of ds) while (!d.comp.name.startsWith(p) && p) p = p.slice(0, -1); stem = (p || ds[0].comp.name) + '*'; }

    // the most typical member, and the members that are near copies of it
    let med = 0, best = -1;
    for (let x = 0; x < ii.length; x++) { const sc = rowSum.get(x) ?? 0; if (sc > best) { best = sc; med = x; } }
    const core = ds.map((_, x) => x === med || (simOf(ii[x], ii[med]) ?? 1) >= thr);

    // constants that differ between the near copies
    const constants: ConstantDiff[] = [];
    if (verdict === 'near-copy' || verdict === 'drifted') {
      const keys = [...new Set(ds.flatMap((d, x) => (core[x] ? [...d.comp.consts.keys()] : [])))].sort();
      for (const k of keys) {
        const present = ds.map((d, i) => ({ d, i, c: core[i] ? d.comp.consts.get(k) : undefined })).filter((x) => x.c);
        if (present.length < 2) continue;
        if (present.every((x) => x.c!.norm === present[0].c!.norm)) continue;
        const values: Record<string, string | null> = {};
        ds.forEach((d, i) => { if (core[i]) values[labels[i]] = d.comp.consts.get(k)?.value ?? null; });
        const selector = present.every((x) => { const r = resolveStateValue(x.c!.value); return r !== null && r === x.d.state; });
        const first = present[0].c!;
        constants.push({ key: k, context: first.ctx.replace(/^\$Record\./, ''), location: first.nodeType ? `${first.nodeType}${first.nodeName ? ' ' + first.nodeName : ''}` : k.startsWith('lit') ? `value ${k.slice(3)}` : k, values, stateSelector: selector });
      }
    }
    // structural differences against the most typical member
    const structural: CopyGroup['structuralDifferences'] = [];
    if (simStat && ds.some((d) => d.comp.features)) {
      const keep = (k: string) => /^(n:|pv=|type=|ref=|o:|f:|u:|c:)/.test(k);
      const mf = ds[med].comp.features!;
      ds.forEach((d, i) => {
        if (i === med || !d.comp.features) return;
        const extra = [...d.comp.features.keys()].filter((k) => keep(k) && !mf.has(k)).map(describeSig).sort().slice(0, 6);
        const missing = [...mf.keys()].filter((k) => keep(k) && !d.comp.features!.has(k)).map(describeSig).sort().slice(0, 6);
        if (extra.length || missing.length) structural.push({ member: labels[i], extra, missing });
      });
    }
    groups.push({ id: '', kind, stem, members, states, similarity: simStat, verdict, constants, structuralDifferences: structural });
  }
  groups.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || b.members.length - a.members.length || (a.stem < b.stem ? -1 : a.stem > b.stem ? 1 : 0) || (a.members[0].path < b.members[0].path ? -1 : 1));
  groups.forEach((g, i) => { g.id = `g${i + 1}`; });

  // ---- 4. state tests inside logic
  const stateBranches: StateBranch[] = [];
  for (const d of dets) {
    if (d.comp.kind === 'flow') for (const t of d.comp.flow!.stateTests) stateBranches.push({ path: d.comp.path, name: d.comp.name, kind: 'flow', where: t.entry ? 'start (entry condition)' : t.where, field: t.field, value: t.value, state: t.code });
    else for (const t of d.comp.tests) stateBranches.push({ path: d.comp.path, name: d.comp.name, kind: d.comp.kind, where: d.comp.kind === 'apex' ? 'code' : 'formula', field: t.field, value: t.value, state: t.code });
  }
  stateBranches.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.where < b.where ? -1 : a.state < b.state ? -1 : 1));

  // ---- 5. totals
  const byKind: Record<string, number> = {};
  for (const d of dets) byKind[d.comp.kind] = (byKind[d.comp.kind] ?? 0) + 1;
  const stateSet = new Map<string, number>();
  for (const d of dets) { const cs = new Set([...d.accepted.map((a) => a.code), ...d.testCodes]); for (const c of cs) stateSet.set(c, (stateSet.get(c) ?? 0) + 1); }
  const named = dets.filter((d) => d.accepted.length > 0);
  const testing = dets.filter((d) => d.testCodes.size > 0);
  const flows = dets.filter((d) => d.comp.kind === 'flow');
  const redundant = groups.filter((g) => g.verdict !== 'different-structure').reduce((a, g) => a + g.members.length - 1, 0);
  const drifted = groups.reduce((a, g) => a + g.constants.filter((c) => !c.stateSelector).length, 0);
  const totals = {
    files: files.length, recognizedFiles: files.length - ignored - skipped.length, ignoredFiles: ignored, skippedFiles: skipped.length, components: dets.length, byKind: Object.fromEntries(Object.entries(byKind).sort()),
    statesDetected: [...stateSet.keys()].sort(), stateNamedComponents: named.length, flows: flows.length,
    flowsStateNamed: flows.filter((d) => d.accepted.length).length, flowsTestingState: flows.filter((d) => d.testCodes.size).length,
    recordTypesPerState: named.filter((d) => d.comp.kind === 'recordType').length,
    validationRulesPerState: named.filter((d) => d.comp.kind === 'validationRule').length,
    fieldsPerState: named.filter((d) => d.comp.kind === 'field').length,
    componentsTestingState: testing.length, copyGroups: groups.length, redundantCopies: redundant, driftedConstants: drifted
  };
  const nc = Math.min(1, (4 * named.length) / Math.max(1, dets.length));
  const dup = 1 - Math.exp(-redundant / 8);
  const br = 1 - Math.exp(-testing.length / 6);
  const dr = 1 - Math.exp(-drifted / 10);
  const value = Math.round(30 * nc + 40 * dup + 20 * br + 10 * dr);
  const band = value >= 60 ? 'severe' : value >= 40 ? 'high' : value >= 20 ? 'moderate' : 'low';
  const states = [...stateSet.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([code, c]) => ({ code, name: CODE_TO_NAME.get(code) ?? code, components: c }));

  // ---- 6. findings
  const findings: Finding[] = [];
  for (const g of groups) {
    const kindName = g.kind === 'validationRule' ? 'validation rules' : g.kind === 'recordType' ? 'record types' : g.kind === 'permissionSet' ? 'permission sets' : g.kind === 'apex' ? 'Apex classes' : g.kind === 'flexiPage' ? 'Lightning pages' : `${g.kind}s`;
    const sev: Finding['severity'] = g.verdict === 'different-structure' ? 'low' : g.members.length >= 3 || g.kind === 'flow' ? 'high' : 'medium';
    const sim = g.similarity ? `, ${Math.round(g.similarity.avg * 100)}% similar (${g.verdict})` : '';
    findings.push({ id: `copy-${g.id}`, severity: sev, kind: g.kind === 'field' ? 'duplicate-fields' : g.kind === 'recordType' ? 'record-type-per-state' : 'copy-group', title: `${g.members.length} ${kindName} look like copies: ${g.stem}`, detail: `${g.members.map((m) => m.name).join(', ')}${sim}.${g.constants.length ? ` ${g.constants.filter((c) => !c.stateSelector).length} value(s) differ between the copies.` : ''}`, paths: g.members.map((m) => m.path), states: g.states });
    const dc = g.constants.filter((c) => !c.stateSelector);
    if (dc.length) findings.push({ id: `drift-${g.id}`, severity: dc.length >= 3 ? 'high' : 'medium', kind: 'drifted-constants', title: `${dc.length} constant(s) differ across ${g.stem}`, detail: dc.slice(0, 4).map((c) => `${c.context || c.location}: ${Object.entries(c.values).map(([k, v]) => `${k}=${v ?? '-'}`).join(' ')}`).join('; '), paths: g.members.map((m) => m.path), states: g.states });
  }
  const rtByObj = new Map<string, Det[]>();
  for (const d of named.filter((x) => x.comp.kind === 'recordType')) (rtByObj.get(d.comp.object) ?? rtByObj.set(d.comp.object, []).get(d.comp.object)!).push(d);
  for (const [obj, ds] of [...rtByObj].sort()) if (ds.length >= 2 && !groups.some((g) => g.kind === 'recordType' && ds.every((x) => g.members.some((m) => m.path === x.comp.path)))) findings.push({ id: `rt-${obj}`, severity: ds.length >= 3 ? 'high' : 'medium', kind: 'record-type-per-state', title: `${obj || 'An object'} has ${ds.length} record types named for states`, detail: ds.map((x) => x.comp.name).join(', '), paths: ds.map((x) => x.comp.path), states: [...new Set(ds.map((x) => x.state!))].sort() });
  const flowTests = stateBranches.filter((b) => b.kind === 'flow');
  if (flowTests.length) { const ps = [...new Set(flowTests.map((b) => b.path))]; findings.push({ id: 'flows-branching', severity: ps.length >= 3 ? 'high' : 'medium', kind: 'state-branching', title: `${ps.length} flow(s) test a state field against a state value`, detail: flowTests.slice(0, 5).map((b) => `${b.name}: ${b.field} = ${b.value} (${b.where})`).join('; '), paths: ps, states: [...new Set(flowTests.map((b) => b.state))].sort() }); }
  const otherTests = stateBranches.filter((b) => b.kind !== 'flow');
  if (otherTests.length) { const ps = [...new Set(otherTests.map((b) => b.path))]; findings.push({ id: 'logic-branching', severity: 'medium', kind: 'state-branching', title: `${ps.length} validation rule(s), field formula(s) or Apex file(s) compare a state field to a state value`, detail: otherTests.slice(0, 5).map((b) => `${b.name}: ${b.field} = ${b.value}`).join('; '), paths: ps, states: [...new Set(otherTests.map((b) => b.state))].sort() }); }
  const byK = new Map<string, Det[]>();
  for (const d of named) (byK.get(d.comp.kind) ?? byK.set(d.comp.kind, []).get(d.comp.kind)!).push(d);
  for (const [k, ds] of [...byK].sort()) if (['layout', 'permissionSet', 'profile', 'flexiPage', 'report', 'apex', 'object'].includes(k)) findings.push({ id: `named-${k}`, severity: 'low', kind: 'state-named-components', title: `${ds.length} ${k} component(s) carry a state in the name`, detail: ds.slice(0, 6).map((d) => d.comp.name).join(', '), paths: ds.map((d) => d.comp.path), states: [...new Set(ds.map((d) => d.state!))].sort() });
  const sevRank = { high: 0, medium: 1, low: 2 } as const;
  findings.sort((a, b) => sevRank[a.severity] - sevRank[b.severity] || b.paths.length - a.paths.length || (a.id < b.id ? -1 : 1));

  const drafts = draftSpecs(groups);
  return {
    tool: 'statespec', version: VERSION, totals, status: dets.length ? 'scored' : 'no-metadata',
    score: dets.length ? { value, band, breakdown: { nameCoverage: round3(nc), duplication: round3(dup), stateBranching: round3(br), drift: round3(dr) }, formula: SCORE_FORMULA } : null,
    states, copyGroups: groups, stateBranches, findings, drafts, skipped, limits: { items: LIMIT_ITEMS, text: 'What this scan cannot see', url: LIMITS_URL }
  };
}
