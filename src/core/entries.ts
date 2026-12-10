import { valueJson } from './checker';
import type { ResolvedProgram, ResolvedRule, RuleEntry } from './types';

/** The label of one line: rule path plus its keys, for example billing.rate[payer: medicaid_ffs]. */
export function entryLabel(path: string, e: RuleEntry): string {
  return e.key.length ? `${path}[${e.key.map((k) => `${k.name}: ${k.raw}`).join(', ')}]` : path;
}

/** The value of one line as written: the comparator, value, unit and dates. */
export function entryText(e: RuleEntry): string {
  return `${e.cmp === '>=' ? '>= ' : ''}${e.raw}${e.per ? ` per ${e.per}` : ''}${e.from ? ` from ${e.from}` : ''}${e.until ? ` until ${e.until}` : ''}`;
}

/** A stable string for comparing two lines for the same label. */
export function entrySignature(e: RuleEntry): string {
  return `${e.cmp}|${valueJson(e.value)}|${e.per ?? ''}|${e.from ?? ''}|${e.until ?? ''}`;
}

export function ruleHasPending(r: ResolvedRule): boolean { return r.entries.some((e) => e.value.t === 'pending'); }

/** A map from line label to its text and signature, for one program. Several lines with the same label are joined. */
export function programLines(p: ResolvedProgram): Map<string, { text: string; sig: string; source: string | null; pending: boolean }> {
  const out = new Map<string, { text: string; sig: string; source: string | null; pending: boolean }>();
  for (const r of p.rules) for (const e of r.entries) {
    const k = entryLabel(r.path, e);
    const cur = out.get(k);
    const src = e.sourceDoc ? `doc("${e.sourceDoc}")` : e.source;
    if (cur) { cur.text += ` ; ${entryText(e)}`; cur.sig += `+${entrySignature(e)}`; cur.pending = cur.pending || e.value.t === 'pending'; }
    else out.set(k, { text: entryText(e), sig: entrySignature(e), source: src, pending: e.value.t === 'pending' });
  }
  return out;
}

/** The line in force on `asOf` (YYYY-MM-DD). Without a date, the last line that is not pending, else the last line. */
export function effectiveEntry(r: ResolvedRule, asOf?: string): RuleEntry | null {
  const es = r.entries;
  if (asOf) { const hit = es.find((e) => (e.from === null || e.from <= asOf) && (e.until === null || e.until >= asOf)); if (hit) return hit; }
  const real = es.filter((e) => e.value.t !== 'pending');
  return (real.length ? real : es)[(real.length ? real : es).length - 1] ?? null;
}
