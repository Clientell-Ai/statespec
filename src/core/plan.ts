import { checkSpecs } from './checker';
import { ruleRecords, stateRecord, typeFiles } from './cmdt';
import { effectiveEntry, programLines, ruleHasPending } from './entries';
import { formatDiagnostics } from './format';
import type { CheckOptions, Diagnostic, PendingItem, ResolvedProgram, ResolvedState, SpecFile, Val } from './types';

export interface PlanOptions extends CheckOptions {
  /** Date (YYYY-MM-DD) the deploy is for. A pending value blocks only if its dates cover this day. Without it, any pending value blocks. */
  asOf?: string;
  /** Rules shown as a route line in the plan. Default: [{ rule: 'evv', label: 'EVV route' }]. */
  routes?: { rule: string; label: string }[];
  /** Prefix for suggested named credential names. Default EVV. */
  credentialPrefix?: string;
  /** Objects to list for manual sharing setup on State__c. Default: three sample names. */
  sharedObjects?: string[];
  /** Permission sets the public group is used with. Shown for information only. */
  permissionSets?: string[];
}

export interface PlanProgram { code: string; name: string; ruleCount: number; recordCount: number; defaults: number; setHere: number; pending: PendingItem[] }
export interface RuleDifference { rule: string; a: string; b: string }
export interface WatchItem { rule: string; doc: string; owner: string }

export interface PlanResult {
  ok: boolean;
  /** True when pending values stop the deploy. The plan text is still produced. */
  blocked: boolean;
  text: string;
  diagnostics: Diagnostic[];
  state: { code: string; name: string; base: string; baseVersion: number } | null;
  programs: PlanProgram[];
  /** Pending values that block the deploy on the plan date. */
  pending: PendingItem[];
  /** Pending values that start after the plan date. They do not block. */
  later: PendingItem[];
  watching: WatchItem[];
  nearest: { state: string; program: string; differences: RuleDifference[] } | null;
  /** Generated Salesforce source files, relative to the package directory. Empty when blocked or invalid. */
  files: SpecFile[];
}

const norm = (p: string) => p.replace(/^\.\//, '');
const pad = (n: number) => String(n).padStart(2);
const row = (sign: string, n: number, label: string, text: string) => `  ${sign} ${pad(n)}  ${label.padEnd(24)}${text}`;

function distance(a: ResolvedProgram, b: ResolvedProgram): number {
  const pa = new Set(a.rules.filter(ruleHasPending).map((r) => r.path)), pb = new Set(b.rules.filter(ruleHasPending).map((r) => r.path));
  const la = programLines(a), lb = programLines(b);
  let d = 0;
  const skip = (k: string) => { const path = k.split(/[\[ ]/)[0]; return pa.has(path) || pb.has(path); };
  for (const [k, v] of la) { if (skip(k)) continue; const o = lb.get(k); if (!o || o.sig !== v.sig) d++; }
  for (const k of lb.keys()) if (!la.has(k) && !skip(k)) d++;
  return d;
}

export function differences(a: ResolvedProgram, b: ResolvedProgram): RuleDifference[] {
  const pa = new Set(a.rules.filter(ruleHasPending).map((r) => r.path)), pb = new Set(b.rules.filter(ruleHasPending).map((r) => r.path));
  const la = programLines(a), lb = programLines(b);
  const out: RuleDifference[] = [];
  const keys = [...new Set([...la.keys(), ...lb.keys()])];
  for (const k of keys) {
    const path = k.split(/[\[ ]/)[0];
    if (pa.has(path) || pb.has(path)) continue;
    const x = la.get(k), y = lb.get(k);
    if (x && y && x.sig === y.sig) continue;
    out.push({ rule: k.replace(/ [\d-]*\.\.[\d-]*$/, ''), a: x?.text ?? '(none)', b: y?.text ?? '(none)' });
  }
  return out;
}

function credentials(state: ResolvedState, prog: ResolvedProgram, rule: string, prefix: string): string[] {
  const r = prog.rules.find((x) => x.path === rule);
  const names = new Set<string>();
  const walk = (v: Val) => { if (v.t === 'ctor') for (const f of v.fields) { if (f.value.t === 'enum' && !f.value.type.includes('|')) names.add(`${prefix}_${f.value.name}_${state.code}`); else walk(f.value); } };
  for (const e of r?.entries ?? []) walk(e.value);
  return [...names];
}

/** Does a pending line block a deploy on `asOf`? Without a date, every pending line blocks. */
function blocks(p: PendingItem, asOf?: string): boolean {
  if (!asOf) return true;
  return (p.from === null || p.from <= asOf) && (p.until === null || p.until >= asOf);
}

/** Build the deploy plan for one state spec. `target` is the state file path as given in `files`. */
export function planSpec(files: SpecFile[], target: string, options: PlanOptions = {}): PlanResult {
  const empty = (diagnostics: Diagnostic[], text: string): PlanResult => ({ ok: false, blocked: false, text, diagnostics, state: null, programs: [], pending: [], later: [], watching: [], nearest: null, files: [] });
  const t = norm(target);
  if (!files.some((f) => norm(f.path) === t)) return empty([], `No spec file "${target}" was given.`);
  const res = checkSpecs(files, options);
  const baseFiles = new Set(res.bases.map((b) => norm(b.file)));
  const diags = res.diagnostics.filter((d) => norm(d.file) === t || baseFiles.has(norm(d.file)));
  const st = res.states.find((s) => norm(s.file) === t);
  if (diags.some((d) => d.severity === 'error') || !st) return empty(diags, formatDiagnostics(diags.filter((d) => d.severity === 'error')) || 'The spec has errors.');

  const routes = options.routes ?? [{ rule: 'evv', label: 'EVV route' }];
  const shared = options.sharedObjects ?? ['Caregiver_Application__c', 'Visit__c', 'Authorization__c'];
  const prefix = options.credentialPrefix ?? 'EVV';
  const asOf = options.asOf;
  const others = res.states.filter((s) => s.code !== st.code);
  const lines: string[] = [];
  const programs: PlanProgram[] = [];
  const allPending = res.pending.filter((p) => norm(p.file) === t);
  const blocking = allPending.filter((p) => blocks(p, asOf));
  const later = allPending.filter((p) => !blocks(p, asOf) && p.from !== null && asOf !== undefined && p.from > asOf);
  let nearestOut: PlanResult['nearest'] = null;
  const watching: WatchItem[] = [];
  const out: SpecFile[] = [];

  st.programs.forEach((prog, idx) => {
    const setHere = prog.rules.filter((r) => r.origin === 'set').length;
    const defaults = prog.rules.length - setHere;
    const records = prog.rules.reduce((n, r) => n + r.entries.length, 0);
    lines.push(`${st.name} · ${prog.name} · ${prog.rules.length} rules (${defaults} defaults, ${setHere} set here)`, 'Custom Metadata output (when unblocked)');
    if (idx === 0) lines.push(row('+', 1, 'state record', `State__mdt.${st.code}`));
    lines.push(row('+', records, 'rule records', `State_Program_Rule__mdt.${st.code}_${prog.code}_*`));
    lines.push(row('+', records, 'test cases', 'data-driven, one per rule'));
    const manual: string[] = [];
    for (const rt of routes) {
      const r = prog.rules.find((x) => x.path === rt.rule);
      const e = r ? effectiveEntry(r, asOf) : null;
      if (e && e.value.t !== 'pending') lines.push(`  ${rt.label}: ${e.raw}`);
      const creds = credentials(st, prog, rt.rule, prefix);
      if (creds.length) manual.push(`  Set up named credentials as needed: ${creds.join(', ')} (set secrets by hand).`);
    }
    if (idx === 0) {
      manual.push(`  Add ${st.code} to the State global value set; also assign the new value to record types (manual step) on objects that use them.`);
      manual.push(`  Create public group Care_Team_${st.code}.`);
      if (shared.length) manual.push(`  Set up sharing rules for State__c = ${st.code} on ${shared.join(', ')}.`);
    }
    if (manual.length) lines.push('Manual steps (not generated)', ...manual);

    let best: { s: ResolvedState; p: ResolvedProgram; d: number } | null = null;
    for (const o of others) for (const op of o.programs) {
      const d = distance(prog, op);
      if (!best || d < best.d) best = { s: o, p: op, d };
    }
    if (best) {
      const diffs = differences(prog, best.p);
      if (idx === 0) nearestOut = { state: best.s.code, program: best.p.code, differences: diffs };
      lines.push(`Differs from nearest state (${best.s.code})`);
      if (diffs.length === 0) lines.push('  nothing: every rule both states set has the same value');
      const w = Math.max(8, ...diffs.map((d) => d.rule.length + 2));
      for (const d of diffs) { lines.push(`  ${d.rule.padEnd(w)}${best.s.code}  ${d.b}`); lines.push(`  ${' '.repeat(w)}${st.code}  ${d.a}`); }
    }

    for (const r of prog.rules) for (const e of r.entries) if (e.watch) watching.push({ rule: r.path, doc: e.watch.doc, owner: e.watch.owner });
    const pp = blocking.filter((p) => p.program === prog.code);
    const owners = new Map<string, string>();
    for (const p of pp) owners.set(p.rule, p.owner);
    programs.push({ code: prog.code, name: prog.name, ruleCount: prog.rules.length, recordCount: records, defaults, setHere, pending: pp });
    if (pp.length) {
      const sorted = [...owners.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
      lines.push(`Blocked  ${sorted.length} rule${sorted.length === 1 ? '' : 's'} pending: ${sorted.map(([r, o]) => `${r} (${o})`).join(', ')}`);
      lines.push(`         Owners to notify. Deploy waits until ${sorted.length === 1 ? 'it is' : sorted.length === 2 ? 'both are' : 'all are'} set.`);
    }
    if (idx < st.programs.length - 1) lines.push('');
  });

  if (later.length) {
    lines.push(`Later    ${later.length} pending value${later.length === 1 ? '' : 's'} start after ${asOf}: ${later.map((p) => `${p.rule} (${p.owner}) from ${p.from}`).join(', ')}`);
  }
  if (watching.length) {
    lines.push(`Watching  ${watching.length} proposed change${watching.length === 1 ? '' : 's'}, not blocking`);
    const w = Math.max(...watching.map((x) => x.rule.length)) + 2;
    for (const x of watching) lines.push(`          ${x.rule.padEnd(w)}${x.doc} (${x.owner})`);
  }

  const blocked = blocking.length > 0;
  if (!blocked) {
    out.push(...typeFiles(), stateRecord(st));
    for (const p of st.programs) out.push(...ruleRecords(st, p));
    const records = out.filter((f) => f.path.startsWith('customMetadata/')).length;
    lines.push(`Output: ${records} Custom Metadata records and ${out.length - records} type/field definition files.`);
  }
  const diagnostics = [...diags];
  return { ok: true, blocked, text: lines.join('\n'), diagnostics, state: { code: st.code, name: st.name, base: st.base, baseVersion: st.baseVersion }, programs, pending: blocking, later, watching, nearest: nearestOut, files: out };
}
