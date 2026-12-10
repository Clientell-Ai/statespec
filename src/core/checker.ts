import { mkDiag } from './lexer';
import { parseSpec } from './parser';
import type { ArgAst, Assignment, CheckOptions, CheckResult, Diagnostic, EntryKey, Loc, PendingItem, ResolvedProgram, ResolvedRule, ResolvedState, RuleEntry, RuleInfo, SpecAst, SpecFile, TypeRef, Val, ValueAst, VariantField } from './types';

export const BUILTIN_TYPES = ['Money', 'Percent', 'Hours', 'Bool', 'Text', 'Int', 'Decimal'] as const;
const BUILTIN = new Set<string>(BUILTIN_TYPES);

interface TypeDef { name: string; members: string[]; ctors: Map<string, VariantField[]>; order: string[] }
interface RuleDef { path: string; typeRef: TypeRef; per: string | null; dated: boolean; floor: boolean; keyed: string[]; owner: string; def: Val | null; defRaw: string | null }
interface BaseDef { name: string; version: number; file: string; ast: SpecAst; types: Map<string, TypeDef>; rules: Map<string, RuleDef> }
type L = { line: number; col: number; length: number };

export function typeStr(t: TypeRef): string {
  switch (t.kind) {
    case 'set': return `set<${t.elem}>`;
    case 'every': return `Every<${t.unit}>`;
    case 'pair': return `${t.left} + ${t.right}`;
    case 'inline': return t.members.join(' | ');
    default: return t.name;
  }
}

const EVERY_UNITS = ['Days', 'Weeks', 'Months'];
const NUMERIC = new Set(['Money', 'Percent', 'Hours', 'Int', 'Decimal']);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function dayNum(d: string): number { const [y, m, dd] = d.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, dd) / 86400000); }
export function dayStr(n: number): string { return new Date(n * 86400000).toISOString().slice(0, 10); }
export function validDate(d: string): boolean { return /^\d{4}-\d{2}-\d{2}$/.test(d) && dayStr(dayNum(d)) === d; }

function lev(a: string, b: string): number {
  const d: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[b.length];
}
function suggest(name: string, options: string[]): string | null {
  let best: string | null = null, bd = 3;
  for (const o of options) { const d = lev(name.toLowerCase(), o.toLowerCase()); if (d < bd) { bd = d; best = o; } }
  return best;
}

function gotName(v: ValueAst): string {
  switch (v.kind) {
    case 'string': return 'Text';
    case 'number': return v.percent ? 'Percent' : 'a number';
    case 'set': case 'all': return 'a set';
    case 'every': return 'an "every" value';
    case 'pair': return 'a pair';
    case 'pending': return 'pending';
    case 'ident': return v.name === 'yes' || v.name === 'no' ? 'Bool' : v.args ? `a "${v.name}(...)" value` : `the name "${v.name}"`;
  }
}

function normNum(t: string): string {
  const s = t.replace(/^0+(?=\d)/, '');
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

/** Canonical JSON for a typed value. Used for equality and for Custom Metadata records. */
/** Long Text Area limit of the Value__c and Expected_Value__c fields. */
export const MAX_VALUE_LENGTH = 32768;

export function valueJson(v: Val): string {
  switch (v.t) {
    case 'enum': return JSON.stringify(v.name);
    case 'ctor': return '{' + [`"kind":${JSON.stringify(v.kind)}`, ...v.fields.map((f) => `${JSON.stringify(f.name)}:${valueJson(f.value)}`)].join(',') + '}';
    case 'set': return JSON.stringify(v.items);
    case 'number': return normNum(v.text);
    case 'bool': return v.v ? 'true' : 'false';
    case 'every': return `{"every":${v.n},"unit":${JSON.stringify(v.unit)}}`;
    case 'pair': return `{"code":${JSON.stringify(v.code)},"modifiers":${JSON.stringify(v.modifiers)}}`;
    case 'text': return JSON.stringify(v.v);
    case 'pending': return 'null';
  }
}

export function valueTypeName(v: Val): string {
  switch (v.t) { case 'enum': case 'ctor': return v.type; case 'set': return `set<${v.elem}>`; case 'number': return v.type; case 'bool': return 'Bool'; case 'text': return 'Text'; case 'every': return 'Every'; case 'pair': return 'pair'; case 'pending': return 'pending'; }
}

/** Parse and type-check a set of spec files together (bases and states). Never throws. */
export function checkSpecs(files: SpecFile[], options: CheckOptions = {}): CheckResult {
  const requireSource = options.requireSource ?? 'policy';
  const diagnostics: Diagnostic[] = [];
  const parsed = files.map((f) => ({ file: f, ...parseSpec(f.content, f.path) }));
  for (const p of parsed) diagnostics.push(...p.diagnostics);
  const errorFiles = new Set<string>(parsed.filter((p) => p.diagnostics.some((d) => d.severity === 'error')).map((p) => p.file.path));
  const srcOf = new Map(files.map((f) => [f.path, f.content]));
  const push = (file: string, sev: 'error' | 'warning', code: string, msg: string, l: L, details: string[] = []) => {
    diagnostics.push(mkDiag(file, srcOf.get(file) ?? '', sev, code, msg, l, details));
    if (sev === 'error') errorFiles.add(file);
  };

  const bases = new Map<string, BaseDef>();

  function stateSetCount(rulePath: string, field: string | null, self: string): number {
    let n = 0;
    for (const p of parsed) {
      if (p.ast.header?.kind !== 'state' || p.file.path === self) continue;
      const hit = p.ast.programs.some((pr) => pr.assignments.some((a) => a.path === rulePath && (field === null || (a.value.kind === 'ident' && (a.value.args ?? []).some((x) => x.name === field)))));
      if (hit) n++;
    }
    return n;
  }
  function newKindDetails(rulePath: string, owner: string, field: string | null, self: string): string[] {
    const key = field ? `${rulePath}.${field}` : rulePath;
    const parts = options.engineMap?.[rulePath] ?? options.engineMap?.[key];
    const lines = ['This is a new kind of rule. A state file cannot add it.', '', `Next    open an engine change "${key}" (owner: ${owner})`];
    const sc = stateSetCount(rulePath, field, self);
    if (parts && parts.length) {
      lines.push(`Graph (configured engineMap): ${parts.length} engine part${parts.length === 1 ? '' : 's'}: ${parts.join(', ')}`);
      lines.push(`        ${sc} state${sc === 1 ? '' : 's'} set it today`);
    } else lines.push(`Graph   ${sc} state${sc === 1 ? '' : 's'} set it today`);
    return lines;
  }

  function coerce(b: BaseDef, label: string, want: TypeRef, v: ValueAst, file: string, owner = 'engineering'): Val | null {
    const err = (code: string, msg: string, l: L, details: string[] = []) => { push(file, 'error', code, msg, l, details); return null; };
    if (want.kind === 'set') return coerceSet(b, label, want, v, file);
    if (want.kind === 'every') {
      if (v.kind !== 'every') return err('wrong-type', `${label} expects ${typeStr(want)}, got ${gotName(v)}.`, v.loc, [`Write it like: every 30 ${want.unit.toLowerCase()}`]);
      if (v.unit.toLowerCase() !== want.unit.toLowerCase()) return err('wrong-unit', `${label} counts ${want.unit.toLowerCase()}, not ${v.unit}.`, v.loc, [`Write it like: every 30 ${want.unit.toLowerCase()}`]);
      return { t: 'every', n: v.n, unit: want.unit.toLowerCase() };
    }
    if (want.kind === 'pair') {
      if (v.kind !== 'pair') return err('wrong-type', `${label} expects ${typeStr(want)}, got ${gotName(v)}.`, v.loc, [`Write it like: ${b.types.get(want.left)?.members[0] ?? 'CODE'} + {${b.types.get(want.right)?.members[0] ?? 'MODIFIER'}}`]);
      const l = coerce(b, label, { kind: 'name', name: want.left, loc: want.loc }, v.left, file);
      const r = coerceSet(b, label, { kind: 'set', elem: want.right, loc: want.loc }, v.right, file);
      if (!l || !r || l.t !== 'enum' || r.t !== 'set') return null;
      return { t: 'pair', code: l.name, modifiers: r.items };
    }
    if (want.kind === 'inline') {
      if (v.kind === 'ident' && !v.args && want.members.includes(v.name)) return { t: 'enum', type: want.members.join('|'), name: v.name };
      const s = v.kind === 'ident' ? suggest(v.name, want.members) : null;
      return err('unknown-member', `${v.kind === 'ident' ? `"${v.name}"` : gotName(v)} is not one of: ${want.members.join(', ')}.`, v.loc, s ? [`Did you mean "${s}"?`] : []);
    }
    const T = want.name;
    const mismatch = (hint: string[] = []) => err('wrong-type', `${label} expects ${T}, got ${gotName(v)}.`, v.loc, hint);
    switch (T) {
      case 'Money': case 'Hours': case 'Decimal': case 'Int': case 'Percent': {
        if (v.kind !== 'number') return mismatch([T === 'Money' ? 'Write the amount as a plain number with no quotes, for example 110.39.' : T === 'Percent' ? 'Write a percent such as 60%.' : T === 'Hours' ? 'Write the hours as a plain number, for example 40.' : 'Write a plain number, for example 12.']);
        if (T === 'Percent') {
          if (!v.percent) return mismatch(['Write a percent such as 60%.']);
          if (v.negative || Number(v.text) > 100) return err('out-of-range', `${label} is a Percent between 0% and 100%.`, v.loc);
          return { t: 'number', type: T, text: v.text };
        }
        if (v.percent) return mismatch([`Remove the "%". ${T} is a plain number.`]);
        if (v.negative) return err('out-of-range', `${label} cannot be negative.`, v.loc);
        if (T === 'Int' && v.text.includes('.')) return err('wrong-type', `${label} expects Int, got a decimal number.`, v.loc, ['Write a whole number.']);
        return { t: 'number', type: T, text: v.text };
      }
      case 'Bool':
        if (v.kind === 'ident' && !v.args && (v.name === 'yes' || v.name === 'no')) return { t: 'bool', v: v.name === 'yes' };
        return mismatch(['Write yes or no.']);
      case 'Text':
        if (v.kind === 'string') return { t: 'text', v: v.value };
        return mismatch(['Write the text in double quotes.']);
    }
    const def = b.types.get(T);
    if (!def) return err('unknown-type', `Unknown type "${T}".`, v.loc);
    if (v.kind !== 'ident') return mismatch(def.order.length ? [`Allowed: ${def.order.join(', ')}`] : []);
    if (v.args === null) {
      if (def.members.includes(v.name)) return { t: 'enum', type: T, name: v.name };
      if (def.ctors.has(v.name)) return err('missing-fields', `${T}.${v.name} needs fields: ${def.ctors.get(v.name)!.map((f) => `${f.name}: ${typeStr(f.type)}`).join(', ')}.`, v.loc);
      const s = suggest(v.name, def.order);
      return err('unknown-member', `"${v.name}" is not a ${T}.`, v.loc, [`Allowed: ${def.order.join(', ')}`, ...(s ? [`Did you mean "${s}"?`] : []), `A new ${T} is an engine change. A state file cannot add one.`]);
    }
    const fields = def.ctors.get(v.name);
    if (!fields) {
      if (def.members.includes(v.name)) return err('not-constructor', `${T}.${v.name} takes no fields. Write it without parentheses.`, v.loc);
      const s = suggest(v.name, [...def.ctors.keys()]);
      return err('unknown-member', `${T} has no kind "${v.name}".`, v.loc, [`Allowed: ${def.order.join(', ')}`, ...(s ? [`Did you mean "${s}"?`] : [])]);
    }
    return coerceCtor(b, label, T, v.name, fields, v.args, v.loc, file, owner);
  }

  function coerceCtor(b: BaseDef, label: string, T: string, kind: string, fields: VariantField[], args: ArgAst[], callLoc: Loc, file: string, owner: string): Val | null {
    let ok = true;
    const got = new Map<string, Val>();
    let named = false;
    args.forEach((a, i) => {
      let f: VariantField | undefined;
      if (a.name === null) {
        if (named) { push(file, 'error', 'positional-after-named', 'A positional value cannot follow a named one.', a.value.loc); ok = false; return; }
        f = fields[i];
        if (!f) { push(file, 'error', 'too-many-args', `${T}.${kind} takes ${fields.length} field${fields.length === 1 ? '' : 's'}.`, a.value.loc); ok = false; return; }
      } else {
        named = true;
        f = fields.find((x) => x.name === a.name);
        if (!f) {
          push(file, 'error', 'unknown-field', `${T}.${kind} has no field "${a.name}".`, a.nameLoc!, newKindDetails(label, owner, a.name, file));
          ok = false; return;
        }
      }
      if (got.has(f.name)) { push(file, 'error', 'duplicate-field', `Field "${f.name}" is set twice.`, a.nameLoc ?? a.value.loc); ok = false; return; }
      const v = coerce(b, `${T}.${kind}.${f.name}`, f.type, a.value, file);
      if (v) got.set(f.name, v); else ok = false;
    });
    if (!ok) return null;
    const missing = fields.filter((f) => !got.has(f.name));
    if (missing.length) {
      push(file, 'error', 'missing-fields', `${T}.${kind} needs ${missing.map((f) => `"${f.name}" (${typeStr(f.type)})`).join(', ')}.`, callLoc);
      return null;
    }
    return { t: 'ctor', type: T, kind, fields: fields.map((f) => ({ name: f.name, value: got.get(f.name)! })) };
  }

  function coerceSet(b: BaseDef, label: string, want: Extract<TypeRef, { kind: 'set' }>, v: ValueAst, file: string): Val | null {
    const def = b.types.get(want.elem);
    const members = def?.members ?? [];
    if (v.kind === 'all') {
      push(file, 'error', 'all-not-allowed', 'Sets are written out in full. There is no "everyone except".', v.loc, [
        `Write every ${want.elem} that applies, for example: {${members.slice(0, 3).join(', ')}}`,
        `When the base adds a new ${want.elem}, no state picks it up by accident.`,
        `Allowed: ${members.join(', ')}`]);
      return null;
    }
    if (v.kind !== 'set') { push(file, 'error', 'wrong-type', `${label} expects set<${want.elem}>, got ${gotName(v)}.`, v.loc, ['Write a set such as {a, b}.']); return null; }
    let ok = true; const seen = new Set<string>();
    for (const it of v.items) {
      if (!members.includes(it.name)) { const s = suggest(it.name, members); push(file, 'error', 'unknown-member', `"${it.name}" is not a ${want.elem}.`, it.loc, [`Allowed: ${members.join(', ')}`, ...(s ? [`Did you mean "${s}"?`] : [])]); ok = false; }
      else if (seen.has(it.name)) { push(file, 'error', 'duplicate-member', `"${it.name}" is listed twice.`, it.loc); ok = false; }
      seen.add(it.name);
    }
    return ok ? { t: 'set', elem: want.elem, items: members.filter((m) => seen.has(m)) } : null;
  }

  function keyType(b: BaseDef, key: string): TypeRef {
    const T = cap(key);
    return { kind: 'name', name: b.types.has(T) ? T : 'Int', loc: { line: 1, col: 1, length: 1, start: 0, end: 0 } };
  }

  function buildBase(b: BaseDef) {
    for (const t of b.ast.types) {
      if (BUILTIN.has(t.name)) { push(b.file, 'error', 'duplicate-type', `"${t.name}" is a built-in type. Pick another name.`, t.nameLoc); continue; }
      if (b.types.has(t.name)) { push(b.file, 'error', 'duplicate-type', `Type "${t.name}" is declared twice.`, t.nameLoc); continue; }
      const def: TypeDef = { name: t.name, members: [], ctors: new Map(), order: [] };
      for (const v of t.variants) {
        if (def.order.includes(v.name)) { push(b.file, 'error', 'duplicate-member', `"${v.name}" appears twice in type ${t.name}.`, v.loc); continue; }
        def.order.push(v.name);
        if (v.fields) def.ctors.set(v.name, v.fields); else def.members.push(v.name);
      }
      b.types.set(t.name, def);
    }
    const needEnum = (name: string, l: Loc, what: string) => {
      const d = b.types.get(name);
      if (BUILTIN.has(name)) push(b.file, 'error', 'bad-set-type', `${what} needs a type you declared, not ${name}.`, l);
      else if (!d) { const s = suggest(name, [...b.types.keys()]); push(b.file, 'error', 'unknown-type', `Unknown type "${name}".`, l, s ? [`Did you mean "${s}"?`] : [`Declare it with: type ${name} = a | b`]); }
      else if (d.ctors.size > 0) push(b.file, 'error', 'bad-set-type', `${what} cannot use ${name} because it has members with fields.`, l);
    };
    const checkRef = (r: TypeRef) => {
      switch (r.kind) {
        case 'set': needEnum(r.elem, r.loc, `set<${r.elem}>`); return;
        case 'pair': needEnum(r.left, r.loc, `"${r.left} + ${r.right}"`); needEnum(r.right, r.loc, `"${r.left} + ${r.right}"`); return;
        case 'every': if (!EVERY_UNITS.includes(r.unit)) push(b.file, 'error', 'bad-every-unit', `Every<${r.unit}> is not a unit. Use ${EVERY_UNITS.join(', ')}.`, r.loc); return;
        case 'inline': return;
        default: {
          if (BUILTIN.has(r.name)) return;
          if (!b.types.has(r.name)) { const s = suggest(r.name, [...b.types.keys(), ...BUILTIN_TYPES]); push(b.file, 'error', 'unknown-type', `Unknown type "${r.name}".`, r.loc, s ? [`Did you mean "${s}"?`] : [`Declare it with: type ${r.name} = a | b`]); }
        }
      }
    };
    for (const t of b.ast.types) for (const v of t.variants) for (const f of v.fields ?? []) checkRef(f.type);
    for (const r of b.ast.rules) {
      if (b.rules.has(r.path)) { push(b.file, 'error', 'duplicate-rule', `Rule "${r.path}" is declared twice.`, r.pathLoc); continue; }
      checkRef(r.type);
      if (r.floor && !(r.type.kind === 'name' && NUMERIC.has(r.type.name))) push(b.file, 'error', 'bad-floor', `"floor" needs a number type. ${r.path} is ${typeStr(r.type)}.`, r.pathLoc);
      b.rules.set(r.path, { path: r.path, typeRef: r.type, per: r.per, dated: r.dated, floor: r.floor, keyed: r.keyed, owner: r.owner, def: null, defRaw: null });
    }
    for (const r of b.ast.rules) {
      if (r.per && r.per.includes('.') && !b.rules.has(r.per)) push(b.file, 'error', 'unknown-unit', `"per ${r.per}" names a rule that does not exist.`, r.perLoc!);
    }
    for (const r of b.ast.rules) {
      if (!r.default) continue;
      const def = b.rules.get(r.path);
      if (!def) continue;
      if (r.default.kind === 'pending') { push(b.file, 'error', 'pending-default', 'A default cannot be pending.', r.default.loc, ['Remove the default. A rule with no default must be set by every program.']); continue; }
      const v = coerce(b, r.path, r.type, r.default, b.file);
      if (v) { def.def = v; def.defRaw = r.default.raw; }
    }
  }

  for (const p of parsed) {
    const h = p.ast.header;
    if (!h || h.kind !== 'spec') continue;
    if (bases.has(h.name)) { push(p.file.path, 'error', 'duplicate-spec', `Spec "${h.name}" is already defined in ${bases.get(h.name)!.file}.`, h.nameLoc); continue; }
    const b: BaseDef = { name: h.name, version: h.version, file: p.file.path, ast: p.ast, types: new Map(), rules: new Map() };
    bases.set(h.name, b);
    buildBase(b);
  }

  const fmtRange = (e: { from: string | null; until: string | null }) => `${e.from ? `from ${e.from}` : 'the start'}${e.until ? ` until ${e.until}` : ' with no end'}`;

  /** Resolve one program of a state: type-check every line, then check dates, keys, units. */
  function resolveProgram(base: BaseDef, file: string, stateCode: string, pr: { code: string; name: string; assignments: Assignment[] }): ResolvedProgram {
    const byRule = new Map<string, { a: Assignment; e: RuleEntry }[]>();
    const attempted = new Set<string>();
    for (const a of pr.assignments) {
      attempted.add(a.path);
      const rule = base.rules.get(a.path);
      if (!rule) {
        const s = suggest(a.path, [...base.rules.keys()]);
        push(file, 'error', 'unknown-rule', `${base.name} has no rule "${a.path}".`, a.pathLoc, [...newKindDetails(a.path, 'engineering', null, file), ...(s ? ['', `Did you mean "${s}"?`] : [])]);
        continue;
      }
      let bad = false;
      // keys
      const key: EntryKey[] = [];
      if (a.keys.length && !rule.keyed.length) { push(file, 'error', 'not-keyed', `${a.path} is not keyed.`, a.keys[0].nameLoc, ['Remove the [..] part, or ask for "keyed by ..." in the base file as an engine change.']); bad = true; }
      else {
        const seenK = new Set<string>();
        for (const k of a.keys) {
          if (!rule.keyed.includes(k.name)) { push(file, 'error', 'unknown-key', `${a.path} has no key "${k.name}".`, k.nameLoc, [`Keys: ${rule.keyed.join(', ')}`]); bad = true; continue; }
          if (seenK.has(k.name)) { push(file, 'error', 'duplicate-key', `Key "${k.name}" is set twice.`, k.nameLoc); bad = true; continue; }
          seenK.add(k.name);
          const kv = coerce(base, `${a.path}[${k.name}]`, keyType(base, k.name), k.value, file);
          if (!kv) { bad = true; continue; }
          key.push({ name: k.name, raw: k.value.raw, json: valueJson(kv) });
        }
        key.sort((x, y) => rule.keyed.indexOf(x.name) - rule.keyed.indexOf(y.name));
      }
      // comparator
      if (rule.floor && a.cmp !== '>=') { push(file, 'error', 'needs-floor', `${a.path} is a floor. Write ">=" instead of "=".`, a.cmpLoc, [`Example: ${a.path} >= ${a.value.raw}`]); bad = true; }
      if (!rule.floor && a.cmp === '>=') { push(file, 'error', 'not-floor', `${a.path} is not a floor. Write "=".`, a.cmpLoc, ['A floor rule must say "floor" in the base file.']); bad = true; }
      // dates
      if (!rule.dated && (a.from || a.until)) { const d = (a.from ?? a.until)!; push(file, 'error', 'not-dated', `${a.path} is not a dated rule.`, d.loc, ['Mark the rule "dated" in the base file, or remove the date.']); bad = true; }
      for (const d of [a.from, a.until]) if (d && !validDate(d.date)) { push(file, 'error', 'bad-date', `"${d.date}" is not a real date.`, d.loc); bad = true; }
      if (a.from && a.until && validDate(a.from.date) && validDate(a.until.date) && a.from.date > a.until.date) { push(file, 'error', 'bad-range', `The range ends (${a.until.date}) before it starts (${a.from.date}).`, a.until.loc); bad = true; }
      if (a.per && !rule.per) { push(file, 'error', 'no-unit', `${a.path} has no unit, so "per ${a.per}" does not apply.`, a.perLoc!); bad = true; }
      if (a.watch && a.value.kind === 'pending') { /* allowed: a watch on a pending value */ }
      // value
      const v: Val | null = a.value.kind === 'pending' ? { t: 'pending' } : coerce(base, a.path, rule.typeRef, a.value, file, rule.owner);
      if (!v || bad) continue;
      if (v.t !== 'pending' && requireSource !== 'none' && !a.source && (requireSource === 'all' || v.t === 'set' || v.t === 'ctor' || rule.dated || rule.keyed.length > 0 || rule.floor)) {
        push(file, 'error', 'missing-source', `${a.path} has a value but no source.`, a.pathLoc, ['A value with no source cannot deploy. Add: source doc("<document id>")']);
      }
      if (v.t !== 'pending' && valueJson(v).length > MAX_VALUE_LENGTH) {
        push(file, 'error', 'value-too-long', `${a.path} is ${valueJson(v).length} characters as stored. The Value field holds ${MAX_VALUE_LENGTH}.`, a.pathLoc, ['Shorten the value, or split it into more than one rule.']);
        continue;
      }
      const e: RuleEntry = {
        value: v, raw: a.value.raw, cmp: a.cmp, key, per: a.per, from: a.from?.date ?? null, until: a.until?.date ?? null,
        source: a.source?.kind === 'text' ? a.source.value : null, sourceDoc: a.source?.kind === 'doc' ? a.source.value : null,
        watch: a.watch ? { doc: a.watch.doc, owner: a.watch.owner ?? rule.owner } : null, owner: a.owner ?? rule.owner, line: a.loc.line
      };
      const list = byRule.get(a.path) ?? []; list.push({ a, e }); byRule.set(a.path, list);
    }

    // per-rule checks: duplicates, overlaps, gaps
    for (const [path, list] of byRule) {
      const rule = base.rules.get(path)!;
      const groups = new Map<string, { a: Assignment; e: RuleEntry }[]>();
      for (const x of list) { const k = x.e.key.map((q) => `${q.name}=${q.json}`).join('&'); (groups.get(k) ?? groups.set(k, []).get(k)!).push(x); }
      for (const g of groups.values()) {
        if (!rule.dated) { if (g.length > 1) push(file, 'error', 'duplicate-assignment', `"${path}" is set twice${g[0].e.key.length ? ' for the same key' : ''} in program ${pr.code}.`, g[1].a.pathLoc); continue; }
        const sorted = [...g].sort((x, y) => (x.e.from ?? '') < (y.e.from ?? '') ? -1 : (x.e.from ?? '') > (y.e.from ?? '') ? 1 : 0);
        for (let i = 0; i + 1 < sorted.length; i++) {
          const x = sorted[i].e, y = sorted[i + 1].e, ya = sorted[i + 1].a;
          if (x.until === null || (y.from !== null && y.from <= x.until) || y.from === null) {
            push(file, 'error', 'range-overlap', `${path}: ${fmtRange(y)} overlaps ${fmtRange(x)}.`, ya.pathLoc, ['Two values cannot apply on the same date.', 'End the first one with "until" the day before the second starts.']);
          } else if (dayNum(y.from) > dayNum(x.until) + 1) {
            push(file, 'error', 'range-gap', `${path}: no value from ${dayStr(dayNum(x.until) + 1)} to ${dayStr(dayNum(y.from) - 1)}.`, ya.pathLoc, ['Add a value for the gap, or write "pending" for those dates.']);
          }
        }
      }
    }

    // build the resolved rules
    const rules: ResolvedRule[] = [];
    const missing: string[] = [];
    for (const r of base.rules.values()) {
      const list = byRule.get(r.path);
      const common = { path: r.path, type: typeStr(r.typeRef), dated: r.dated, floor: r.floor, keyed: r.keyed };
      if (list && list.length) rules.push({ ...common, origin: 'set', owner: r.owner, entries: list.map((x) => x.e) });
      else if (r.def) rules.push({ ...common, origin: 'default', owner: r.owner, entries: [{ value: r.def, raw: r.defRaw ?? '', cmp: r.floor ? '>=' : '=', key: [], per: null, from: null, until: null, source: null, sourceDoc: null, watch: null, owner: r.owner, line: 0 }] });
      else if (!attempted.has(r.path)) missing.push(r.path);
    }
    // unit check: "per billing.unit" must match the program's unit
    for (const [path, list] of byRule) {
      const rule = base.rules.get(path)!;
      if (!rule.per) continue;
      for (const { a, e } of list) {
        if (!e.per) continue;
        let want = rule.per;
        if (rule.per.includes('.')) {
          const ur = rules.find((x) => x.path === rule.per);
          const uv = ur?.entries.find((x) => x.value.t === 'enum')?.value;
          if (!uv || uv.t !== 'enum') continue;
          want = uv.name;
        }
        if (e.per !== want) push(file, 'error', 'wrong-unit', `${path} is written per ${e.per}, but the unit here is ${want}.`, a.perLoc!, [rule.per.includes('.') ? `The unit comes from ${rule.per}. Change one of them.` : `This rule is always per ${rule.per}.`]);
      }
    }
    return { code: pr.code, name: pr.name, rules, ...( { _missing: missing } as object) } as ResolvedProgram;
  }

  // ---------- states ----------
  const stateCodes = new Set<string>();
  for (const p of parsed) if (p.ast.header?.kind === 'state') stateCodes.add(p.ast.header.code);
  const states: ResolvedState[] = [];
  const pending: PendingItem[] = [];
  const seenCodes = new Map<string, string>();

  for (const p of parsed) {
    const h = p.ast.header;
    const file = p.file.path;
    if (!h) {
      if (p.diagnostics.length === 0) push(file, 'error', 'no-header', 'The file has no "spec" or "state" line.', { line: 1, col: 1, length: 1 }, ['Start the file with: state XX "Name" extends base.home_care']);
      continue;
    }
    if (h.kind === 'spec') continue;
    if (!/^[A-Z]{2}$/.test(h.code)) push(file, 'error', 'bad-state-code', `State code "${h.code}" must be two capital letters, for example GA.`, h.codeLoc);
    if (seenCodes.has(h.code)) push(file, 'error', 'duplicate-state', `State ${h.code} is already defined in ${seenCodes.get(h.code)}.`, h.codeLoc); else seenCodes.set(h.code, file);
    if (p.ast.types.length || p.ast.rules.length) {
      const l = p.ast.types[0]?.nameLoc ?? p.ast.rules[0].pathLoc;
      push(file, 'error', 'state-declares', 'A state file cannot declare types or rules.', l, ['This is a new kind of rule. Put it in the base file as an engine change.']);
    }
    if (!h.extends || !h.extendsLoc) { push(file, 'error', 'no-extends', `State ${h.code} must extend a base spec.`, h.loc, [`Write: state ${h.code} "${h.name}" extends base.home_care`]); continue; }
    const ext = h.extends;
    const asState = ext.replace(/^states?\./i, '');
    if (stateCodes.has(ext) || stateCodes.has(asState) || (/^[A-Z]{2}$/.test(ext) && !bases.has(ext))) {
      push(file, 'error', 'extends-state', `${h.code} extends ${ext}, which is a state.`, h.extendsLoc, ['Inheritance is one level. A state extends the base, never another state.', `Put values that ${h.code} and ${asState} share into the base file, or set them in each state.`]);
      continue;
    }
    const base = bases.get(ext);
    if (!base) { push(file, 'error', 'unknown-base', `Unknown base spec "${ext}".`, h.extendsLoc, bases.size ? [`Known: ${[...bases.keys()].join(', ')}`] : ['No file with a "spec" line was loaded.']); continue; }
    if (errorFiles.has(base.file)) { push(file, 'error', 'base-invalid', `Base spec "${ext}" has errors. Fix ${base.file} first.`, h.extendsLoc); continue; }
    const programs: ResolvedProgram[] = [];
    const codesSeen = new Set<string>();
    for (const pr of p.ast.programs) {
      if (codesSeen.has(pr.code)) push(file, 'error', 'duplicate-program', `Program ${pr.code} is declared twice.`, pr.codeLoc);
      codesSeen.add(pr.code);
      const rp = resolveProgram(base, file, h.code, pr) as ResolvedProgram & { _missing: string[] };
      // report missing rules at the program line
      const missing = rp._missing; delete (rp as { _missing?: string[] })._missing;
      if (missing.length) {
        push(file, 'error', 'missing-rule', `Program ${pr.code} has no value for ${missing.map((m) => `"${m}"`).join(', ')}.`, pr.codeLoc, [`${base.name} has no default for ${missing.length === 1 ? 'it' : 'them'}. Set ${missing.length === 1 ? 'it' : 'each'}, or write "${missing[0]} = pending owner ${base.rules.get(missing[0])!.owner}".`]);
      }
      for (const r of rp.rules) for (const e of r.entries) if (e.value.t === 'pending') pending.push({ state: h.code, program: pr.code, rule: r.path, owner: e.owner, file, line: e.line, from: e.from, until: e.until, key: e.key.map((k) => `${k.name}: ${k.raw}`).join(', ') });
      programs.push(rp);
    }
    if (p.ast.programs.length === 0) push(file, 'error', 'no-program', `State ${h.code} has no program block.`, h.loc, ['Add: program CODE "Program name"']);
    if (!errorFiles.has(file)) states.push({ code: h.code, name: h.name, file, base: base.name, baseVersion: base.version, programs });
  }

  diagnostics.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.col - b.col));
  const baseInfo = [...bases.values()].map((b) => ({
    name: b.name, version: b.version, file: b.file,
    rules: [...b.rules.values()].map((r): RuleInfo => ({ path: r.path, type: typeStr(r.typeRef), per: r.per, owner: r.owner, hasDefault: r.def !== null, dated: r.dated, floor: r.floor, keyed: r.keyed }))
  }));
  states.sort((a, b) => (a.code < b.code ? -1 : 1));
  return { ok: !diagnostics.some((d) => d.severity === 'error'), diagnostics, states, bases: baseInfo, pending, files: files.length };
}
