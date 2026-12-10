import { checkSpecs } from './checker';
import { programLines } from './entries';
import { formatDiagnostics } from './format';
import type { CheckOptions, Diagnostic, ResolvedProgram, SpecFile } from './types';

export interface DiffRule { rule: string; a: string; b: string; aSource: string | null; bSource: string | null }
export interface DiffProgram { a: string; b: string; rules: DiffRule[]; compared: number }
export interface DiffResult {
  ok: boolean; text: string; diagnostics: Diagnostic[];
  a: { code: string; name: string } | null; b: { code: string; name: string } | null; base: string | null;
  programs: DiffProgram[]; differing: number; compared: number;
}

const norm = (p: string) => p.replace(/^\.\//, '');

/** Business-level diff of two state specs. `a` and `b` are file paths or state codes. */
export function diffSpecs(files: SpecFile[], a: string, b: string, options: CheckOptions = {}): DiffResult {
  const res = checkSpecs(files, options);
  const find = (x: string) => res.states.find((s) => norm(s.file) === norm(x)) ?? res.states.find((s) => s.code === x);
  const sa = find(a), sb = find(b);
  const bad = (diagnostics: Diagnostic[], text: string): DiffResult => ({ ok: false, text, diagnostics, a: null, b: null, base: null, programs: [], differing: 0, compared: 0 });
  if (!sa || !sb) {
    const diags = res.diagnostics.filter((d) => d.severity === 'error' && [a, b].some((x) => norm(d.file) === norm(x)));
    return bad(diags, diags.length ? formatDiagnostics(diags) : `Could not find ${!sa ? a : b} among the loaded specs.`);
  }
  if (sa.base !== sb.base) return bad([], `${sa.code} extends ${sa.base} and ${sb.code} extends ${sb.base}. Only states with the same base can be compared.`);

  const pairs: [ResolvedProgram, ResolvedProgram][] = [];
  for (const p of sa.programs) { const q = sb.programs.find((x) => x.code === p.code); if (q) pairs.push([p, q]); }
  if (pairs.length === 0 && sa.programs[0] && sb.programs[0]) pairs.push([sa.programs[0], sb.programs[0]]);

  const programs: DiffProgram[] = [];
  let differing = 0, compared = 0;
  for (const [p, q] of pairs) {
    const la = programLines(p), lb = programLines(q);
    const rules: DiffRule[] = [];
    const keys = [...new Set([...la.keys(), ...lb.keys()])];
    for (const k of keys) {
      const x = la.get(k), y = lb.get(k);
      compared++;
      if (x && y && x.sig === y.sig) continue;
      if (x?.pending && y?.pending) continue;
      rules.push({ rule: k.replace(/ [\d-]*\.\.[\d-]*$/, ''), a: x?.text ?? '(none)', b: y?.text ?? '(none)', aSource: x?.source ?? null, bSource: y?.source ?? null });
    }
    differing += rules.length;
    programs.push({ a: p.code, b: q.code, rules, compared: keys.length });
  }

  const lines = [`${sa.name} (${sa.code}) vs ${sb.name} (${sb.code}) · ${sa.base} v${sa.baseVersion} · ${differing} of ${compared} rule lines differ`];
  for (const pg of programs) {
    lines.push('', pg.a === pg.b ? `program ${pg.a}` : `program ${pg.a} (${sa.code}) vs ${pg.b} (${sb.code})`);
    if (!pg.rules.length) lines.push('  no differences');
    const w = Math.max(8, ...pg.rules.map((r) => r.rule.length + 2));
    for (const r of pg.rules) { lines.push(`  ${r.rule.padEnd(w)}${sa.code}  ${r.a}`); lines.push(`  ${' '.repeat(w)}${sb.code}  ${r.b}`); }
  }
  return { ok: true, text: lines.join('\n'), diagnostics: res.diagnostics.filter((d) => d.severity !== 'error'), a: { code: sa.code, name: sa.name }, b: { code: sb.code, name: sb.name }, base: sa.base, programs, differing, compared };
}
