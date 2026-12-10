import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { MetadataFile, SpecFile } from '../src/core/index';

export const ROOT = join(__dirname, '..');
export const SPEC_DIR = join(ROOT, 'examples/specs');

export function specs(extra: Record<string, string> = {}, drop: string[] = []): SpecFile[] {
  const read = (p: string) => ({ path: p, content: readFileSync(join(SPEC_DIR, p), 'utf8') });
  const base = ['base/home_care.spec', ...readdirSync(join(SPEC_DIR, 'states')).map((f) => `states/${f}`)].filter((p) => !drop.includes(p)).map(read);
  return [...base.filter((f) => !(f.path in extra)), ...Object.entries(extra).map(([path, content]) => ({ path, content }))];
}

export function config(): Record<string, any> { return JSON.parse(readFileSync(join(SPEC_DIR, 'statespec.json'), 'utf8')); }

export function metadata(dir: string): MetadataFile[] {
  const out: MetadataFile[] = [];
  (function walk(d: string) {
    for (const f of readdirSync(d).sort()) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p); else out.push({ path: p.slice(dir.length + 1), content: readFileSync(p, 'utf8') });
    }
  })(dir);
  return out;
}

/** A state file that extends the base, with one program block made of `lines`. */
export function stateFile(lines: string[], code = 'ZZ'): string {
  return `state ${code} "Test" extends base.home_care\n\nprogram T "Test"\n${lines.map((l) => '  ' + l).join('\n')}\n`;
}

const SRC = '    source doc("T")';
/** Lines that satisfy every required rule, one entry per rule. */
export const REQ: Record<string, string[]> = {
  relations: ['caregiver.paid_relations = {parent}', SRC],
  roles: ['caregiver.excluded_roles = {legal_guardian}', SRC],
  evv: ['evv = open(aggregator: Sandata)', SRC],
  rate: ['billing.rate[payer: medicaid_ffs] = 10.5 per day', SRC],
  share: ['billing.caregiver_share >= 60%', SRC]
};

/** Required lines with some replaced (an array) or removed (null), plus extra lines. */
export function build(over: Record<string, string[] | null> = {}, extra: string[] = []): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(REQ)) { const x = k in over ? over[k] : v; if (x) out.push(...x); }
  return [...out, ...extra];
}
export const src = (l: string) => [l, SRC];
