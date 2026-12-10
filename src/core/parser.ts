import { lex, loc, mkDiag, type Token } from './lexer';
import type { ArgAst, Assignment, DateAst, Diagnostic, KeyAst, Loc, ParseResult, ProgramDecl, RuleDecl, SpecAst, TypeDecl, TypeRef, ValueAst, Variant, VariantField } from './types';

class PErr extends Error { constructor(public l: Loc, msg: string, public details: string[] = [], public code = 'syntax') { super(msg); } }

const STARTERS = new Set(['spec', 'type', 'rule', 'state', 'program']);

/** Parse one spec file. Never throws. Returns the AST that parsed plus every syntax error found. */
export function parseSpec(source: string, path = 'input.spec'): ParseResult {
  const diagnostics: Diagnostic[] = [];
  const toks = lex(source, path, diagnostics);
  const ast: SpecAst = { file: path, header: null, types: [], rules: [], programs: [] };
  let p = 0;
  const peek = (o = 0) => toks[Math.min(p + o, toks.length - 1)];
  const next = () => toks[Math.min(p++, toks.length - 1)];
  const isP = (t: Token, s: string) => t.kind === 'punct' && t.text === s;
  const isKw = (t: Token, s: string) => t.kind === 'ident' && t.text === s;
  const raw = (a: Token, b: Token) => source.slice(a.start, b.end).replace(/\s+/g, ' ');
  const describe = (t: Token) => (t.kind === 'eof' ? 'end of file' : `"${t.text}"`);
  const cmpAhead = (o = 0) => isP(peek(o), '>') && isP(peek(o + 1), '=') && peek(o + 1).start === peek(o).end;
  const isAssignStart = (o: number) => isP(peek(o), '=') || isP(peek(o), '[') || cmpAhead(o);

  function expectIdent(what: string): Token {
    const t = peek();
    if (t.kind !== 'ident') throw new PErr(loc(t), `Expected ${what}, found ${describe(t)}.`);
    return next();
  }
  function expectPunct(s: string, what = `"${s}"`): Token {
    const t = peek();
    if (!isP(t, s)) throw new PErr(loc(t), `Expected ${what}, found ${describe(t)}.`);
    return next();
  }
  function expectString(what: string): Token {
    const t = peek();
    if (t.kind !== 'string') throw new PErr(loc(t), `Expected ${what} in double quotes, found ${describe(t)}.`);
    return next();
  }
  function expectDate(what: string): DateAst {
    const t = peek();
    if (t.kind !== 'date') throw new PErr(loc(t), `Expected ${what} as YYYY-MM-DD, found ${describe(t)}.`, [], 'bad-date');
    next();
    return { date: t.text, loc: loc(t) };
  }

  function typeRef(inField = false): TypeRef {
    const t = expectIdent('a type name');
    if (t.text === 'set' && isP(peek(), '<')) {
      next(); const e = expectIdent('the element type'); const c = expectPunct('>');
      return { kind: 'set', elem: e.text, loc: loc(t, c) };
    }
    if (t.text === 'Every' && isP(peek(), '<')) {
      next(); const u = expectIdent('a unit such as Days'); const c = expectPunct('>');
      return { kind: 'every', unit: u.text, loc: loc(t, c) };
    }
    if (isP(peek(), '+')) {
      next(); const r = expectIdent('the second type');
      return { kind: 'pair', left: t.text, right: r.text, loc: loc(t, r) };
    }
    if (inField && isP(peek(), '|')) {
      const members = [t.text]; let end = t;
      while (isP(peek(), '|')) { next(); end = expectIdent('a member name'); members.push(end.text); }
      return { kind: 'inline', members, loc: loc(t, end) };
    }
    return { kind: 'name', name: t.text, loc: loc(t) };
  }

  function value(): ValueAst {
    const v = value1();
    if (isP(peek(), '+') && (v.kind === 'ident' || v.kind === 'set')) {
      const first = toks[p - 1];
      next();
      const r = value1();
      return { kind: 'pair', left: v, right: r, loc: { ...v.loc, length: r.loc.end - v.loc.start, end: r.loc.end }, raw: raw({ ...first, start: v.loc.start } as Token, toks[p - 1]) };
    }
    return v;
  }

  function value1(): ValueAst {
    const t = peek();
    if (t.kind === 'string') { next(); return { kind: 'string', value: t.value ?? '', loc: loc(t), raw: t.text }; }
    if (t.kind === 'number' || isP(t, '-')) {
      const first = t; let negative = false;
      if (isP(t, '-')) { next(); negative = true; }
      const n = peek();
      if (n.kind !== 'number') throw new PErr(loc(n), `Expected a number after "-", found ${describe(n)}.`);
      next();
      let last = n, percent = false;
      if (isP(peek(), '%') && peek().start === n.end) { last = next(); percent = true; }
      return { kind: 'number', text: n.text, percent, negative, loc: loc(first, last), raw: raw(first, last) };
    }
    if (isP(t, '{')) return setLiteral(t);
    if (t.kind === 'ident') {
      next();
      if (t.text === 'pending') return { kind: 'pending', loc: loc(t), raw: 'pending' };
      if (t.text === 'every' && peek().kind === 'number') {
        const n = next(); const u = expectIdent('a unit such as days');
        return { kind: 'every', n: n.text, unit: u.text, loc: loc(t, u), raw: raw(t, u) };
      }
      if (t.text === 'all' && !isP(peek(), '(')) {
        if (isP(peek(), '-')) {
          next();
          const b = peek();
          if (!isP(b, '{')) throw new PErr(loc(b), `Expected "{" after "all -", found ${describe(b)}.`);
          const s = setLiteral(b);
          if (s.kind !== 'set') throw new Error('unreachable');
          return { kind: 'all', except: s.items, loc: loc(t, toks[p - 1]), raw: raw(t, toks[p - 1]) };
        }
        return { kind: 'all', except: null, loc: loc(t), raw: 'all' };
      }
      if (isP(peek(), '(')) {
        next();
        const args: ArgAst[] = [];
        if (!isP(peek(), ')')) {
          for (;;) {
            const a = peek();
            if (a.kind === 'ident' && isP(peek(1), ':')) { next(); next(); args.push({ name: a.text, nameLoc: loc(a), value: value() }); }
            else args.push({ name: null, nameLoc: null, value: value() });
            if (isP(peek(), ',')) { next(); continue; }
            break;
          }
        }
        const close = expectPunct(')');
        return { kind: 'ident', name: t.text, args, loc: loc(t, close), raw: raw(t, close) };
      }
      return { kind: 'ident', name: t.text, args: null, loc: loc(t), raw: t.text };
    }
    throw new PErr(loc(t), `Expected a value, found ${describe(t)}.`);
  }

  function setLiteral(open: Token): ValueAst {
    next();
    const items: { name: string; loc: Loc }[] = [];
    if (!isP(peek(), '}')) {
      for (;;) {
        const i = expectIdent('a set member');
        items.push({ name: i.text, loc: loc(i) });
        if (isP(peek(), ',')) { next(); if (isP(peek(), '}')) break; continue; }
        break;
      }
    }
    const close = expectPunct('}', '"}" or ","');
    return { kind: 'set', items, loc: loc(open, close), raw: raw(open, close) };
  }

  function typeDecl(kw: Token): TypeDecl {
    const name = expectIdent('a type name');
    expectPunct('=');
    const variants: Variant[] = [];
    for (;;) {
      const v = expectIdent('a member name');
      let fields: VariantField[] | null = null; let end = v;
      if (isP(peek(), '(')) {
        next(); fields = [];
        if (!isP(peek(), ')')) {
          for (;;) {
            const f = expectIdent('a field name'); expectPunct(':', '":" after the field name');
            const tr = typeRef(true);
            fields.push({ name: f.text, type: tr, loc: loc(f) });
            if (isP(peek(), ',')) { next(); continue; }
            break;
          }
        }
        end = expectPunct(')');
      }
      variants.push({ name: v.text, fields, loc: loc(v, end) });
      if (isP(peek(), '|')) { next(); continue; }
      break;
    }
    return { name: name.text, variants, loc: loc(kw, toks[p - 1]), nameLoc: loc(name) };
  }

  function ruleDecl(kw: Token): RuleDecl {
    const path = expectIdent('a rule path');
    expectPunct(':', '":" after the rule path');
    const type = typeRef();
    const r: RuleDecl = { path: path.text, pathLoc: loc(path), type, per: null, perLoc: null, dated: false, floor: false, keyed: [], keyedLoc: null, owner: '', ownerLoc: loc(path), default: null, loc: loc(kw) };
    let haveOwner = false;
    for (;;) {
      const t = peek();
      if (isKw(t, 'per') && !t.bol) { next(); const u = expectIdent('a unit after "per"'); r.per = u.text; r.perLoc = loc(u); }
      else if (isKw(t, 'dated')) { next(); r.dated = true; }
      else if (isKw(t, 'floor')) { next(); r.floor = true; }
      else if (isKw(t, 'keyed')) {
        next(); const by = peek();
        if (!isKw(by, 'by')) throw new PErr(loc(by), `Expected "by" after "keyed", found ${describe(by)}.`);
        next();
        const first = expectIdent('a key name'); r.keyed.push(first.text); let last = first;
        while (isP(peek(), ',')) { next(); last = expectIdent('a key name'); r.keyed.push(last.text); }
        r.keyedLoc = loc(first, last);
      }
      else if (isKw(t, 'default')) { next(); r.default = value(); }
      else if (isKw(t, 'owner')) { next(); const o = expectIdent('an owner name'); r.owner = o.text; r.ownerLoc = loc(o); haveOwner = true; }
      else break;
    }
    if (!haveOwner) throw new PErr(loc(peek()), `Expected "owner <team>", found ${describe(peek())}.`, ['Every rule needs an owner.'], 'missing-owner');
    r.loc = loc(kw, toks[p - 1]);
    return r;
  }

  function assignment(): Assignment {
    const path = expectIdent('a rule path');
    const keys: KeyAst[] = [];
    if (isP(peek(), '[')) {
      next();
      for (;;) {
        const k = expectIdent('a key name'); expectPunct(':', '":" after the key name');
        keys.push({ name: k.text, nameLoc: loc(k), value: value() });
        if (isP(peek(), ',')) { next(); continue; }
        break;
      }
      expectPunct(']', '"]" or ","');
    }
    let cmp: '=' | '>=' = '='; let cmpLoc: Loc;
    if (cmpAhead()) { const a = next(); const b = next(); cmp = '>='; cmpLoc = loc(a, b); }
    else { const e = expectPunct('=', '"=" or ">="'); cmpLoc = loc(e); }
    const v = value();
    const a: Assignment = { path: path.text, pathLoc: loc(path), keys, cmp, cmpLoc, value: v, per: null, perLoc: null, from: null, until: null, watch: null, source: null, sourceLoc: null, owner: null, ownerLoc: null, loc: loc(path, toks[p - 1]) };
    for (;;) {
      const t = peek();
      if (isKw(t, 'source')) {
        next();
        let src: { kind: 'text' | 'doc'; value: string }; let end: Token;
        if (isKw(peek(), 'doc') && isP(peek(1), '(')) { next(); next(); const s = expectString('a document id'); end = expectPunct(')'); src = { kind: 'doc', value: s.value ?? '' }; }
        else { const s = expectString('a source text or doc("ID")'); end = s; src = { kind: 'text', value: s.value ?? '' }; }
        if (a.source !== null) throw new PErr(loc(t, end), 'This value already has a source.');
        a.source = src; a.sourceLoc = loc(t, end);
      } else if (isKw(t, 'watch')) {
        next();
        if (!(isKw(peek(), 'doc') && isP(peek(1), '('))) throw new PErr(loc(peek()), `Expected doc("ID") after "watch", found ${describe(peek())}.`);
        next(); next(); const s = expectString('a document id'); const end = expectPunct(')');
        if (a.watch) throw new PErr(loc(t, end), 'This value already has a "watch" clause.');
        let wowner: string | null = null;
        if (isKw(peek(), 'owner')) { next(); wowner = expectIdent('an owner name').text; }
        a.watch = { doc: s.value ?? '', owner: wowner, loc: loc(t, toks[p - 1]) };
      } else if (isKw(t, 'owner')) {
        next(); const o = expectIdent('an owner name');
        a.owner = o.text; a.ownerLoc = loc(o);
      } else if (isKw(t, 'per')) {
        next(); const u = expectIdent('a unit after "per"'); a.per = u.text; a.perLoc = loc(u);
      } else if (isKw(t, 'from')) {
        next(); if (a.from) throw new PErr(loc(t), 'This value already has a "from" date.'); a.from = expectDate('a start date');
      } else if (isKw(t, 'until')) {
        next(); if (a.until) throw new PErr(loc(t), 'This value already has an "until" date.'); a.until = expectDate('an end date');
      } else break;
    }
    a.loc = loc(path, toks[p - 1]);
    return a;
  }

  const atStatementStart = (i: number) => {
    const t = toks[i];
    if (t.kind === 'eof') return true;
    if (!(t.bol && t.kind === 'ident')) return false;
    if (STARTERS.has(t.text)) return true;
    const n = toks[i + 1], m = toks[i + 2];
    return !!n && (isP(n, '=') || isP(n, '[') || (isP(n, '>') && !!m && isP(m, '=')));
  };

  let program: ProgramDecl | null = null;
  while (peek().kind !== 'eof') {
    const startP = p;
    try {
      const t = peek();
      if (t.kind !== 'ident') throw new PErr(loc(t), `Expected a statement, found ${describe(t)}.`);
      if (t.text === 'spec') {
        next(); const n = expectIdent('a spec name'); const vk = peek();
        if (!isKw(vk, 'version')) throw new PErr(loc(vk), `Expected "version <n>", found ${describe(vk)}.`);
        next(); const num = peek();
        if (num.kind !== 'number' || num.text.includes('.')) throw new PErr(loc(num), `Expected a whole version number, found ${describe(num)}.`);
        next();
        if (ast.header) throw new PErr(loc(t, num), 'A file has one header. This file already has a "spec" or "state" line.');
        ast.header = { kind: 'spec', name: n.text, version: Number(num.text), loc: loc(t, num), nameLoc: loc(n) };
      } else if (t.text === 'state') {
        next(); const c = expectIdent('a state code'); const nm = expectString('the state name');
        let ext: string | null = null; let extLoc: Loc | null = null;
        if (isKw(peek(), 'extends')) { next(); const e = expectIdent('a base spec name'); ext = e.text; extLoc = loc(e); }
        if (ast.header) throw new PErr(loc(t, toks[p - 1]), 'A file has one header. This file already has a "spec" or "state" line.');
        ast.header = { kind: 'state', code: c.text, codeLoc: loc(c), name: nm.value ?? '', extends: ext, extendsLoc: extLoc, loc: loc(t, toks[p - 1]) };
      } else if (t.text === 'type') { next(); ast.types.push(typeDecl(t)); }
      else if (t.text === 'rule') { next(); ast.rules.push(ruleDecl(t)); }
      else if (t.text === 'program') {
        next(); const c = expectIdent('a program code'); const nm = expectString('the program name');
        program = { code: c.text, codeLoc: loc(c), name: nm.value ?? '', assignments: [], loc: loc(t, nm) };
        ast.programs.push(program);
      } else if (isAssignStart(1)) {
        if (!program) throw new PErr(loc(t), 'Assignments go inside a program block.', ['Add a line such as: program SFC "Program name"'], 'outside-program');
        program.assignments.push(assignment());
      } else if (['source', 'owner', 'from', 'until', 'per', 'watch'].includes(t.text)) {
        throw new PErr(loc(t), `"${t.text}" must follow a value, for example: rule.path = value ${t.text} ...`);
      } else {
        throw new PErr(loc(t), `Unknown statement "${t.text}". A line starts with spec, type, rule, state, program, or a rule path followed by "=".`);
      }
    } catch (e) {
      if (!(e instanceof PErr)) throw e;
      diagnostics.push(mkDiag(path, source, 'error', e.code, e.message, e.l, e.details));
      if (p === startP) next();
      while (!atStatementStart(p)) next();
    }
  }
  diagnostics.sort((a, b) => a.line - b.line || a.col - b.col);
  return { ast, diagnostics };
}
