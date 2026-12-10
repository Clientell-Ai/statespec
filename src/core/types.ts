/** Shared types for the statespec core. No Node imports are allowed in src/core. */

export interface SpecFile { path: string; content: string }

export type Severity = 'error' | 'warning' | 'info';

export interface Diagnostic {
  severity: Severity;
  code: string;
  message: string;
  file: string;
  line: number;
  col: number;
  /** Length of the underlined span, in characters. */
  length: number;
  /** The source line the span sits on. */
  sourceLine: string;
  /** Extra lines printed under the caret line. */
  details: string[];
}

export interface Loc { line: number; col: number; length: number; start: number; end: number }

// ---------- AST ----------
export type TypeRef =
  | { kind: 'name'; name: string; loc: Loc }
  | { kind: 'set'; elem: string; loc: Loc }
  | { kind: 'every'; unit: string; loc: Loc }
  | { kind: 'pair'; left: string; right: string; loc: Loc }
  | { kind: 'inline'; members: string[]; loc: Loc };

export interface VariantField { name: string; type: TypeRef; loc: Loc }
export interface Variant { name: string; fields: VariantField[] | null; loc: Loc }
export interface TypeDecl { name: string; variants: Variant[]; loc: Loc; nameLoc: Loc }

export type ValueAst =
  | { kind: 'pending'; loc: Loc; raw: string }
  | { kind: 'string'; value: string; loc: Loc; raw: string }
  | { kind: 'number'; text: string; percent: boolean; negative: boolean; loc: Loc; raw: string }
  | { kind: 'ident'; name: string; args: ArgAst[] | null; loc: Loc; raw: string }
  | { kind: 'set'; items: { name: string; loc: Loc }[]; loc: Loc; raw: string }
  | { kind: 'all'; except: { name: string; loc: Loc }[] | null; loc: Loc; raw: string }
  | { kind: 'every'; n: string; unit: string; loc: Loc; raw: string }
  | { kind: 'pair'; left: ValueAst; right: ValueAst; loc: Loc; raw: string };

export interface ArgAst { name: string | null; nameLoc: Loc | null; value: ValueAst }

export interface RuleDecl {
  path: string; pathLoc: Loc; type: TypeRef; per: string | null; perLoc: Loc | null;
  dated: boolean; floor: boolean; keyed: string[]; keyedLoc: Loc | null;
  owner: string; ownerLoc: Loc; default: ValueAst | null; loc: Loc;
}

export interface KeyAst { name: string; nameLoc: Loc; value: ValueAst }
export interface DateAst { date: string; loc: Loc }

export interface Assignment {
  path: string; pathLoc: Loc; keys: KeyAst[]; cmp: '=' | '>='; cmpLoc: Loc; value: ValueAst;
  per: string | null; perLoc: Loc | null; from: DateAst | null; until: DateAst | null;
  watch: { doc: string; owner: string | null; loc: Loc } | null;
  source: { kind: 'text' | 'doc'; value: string } | null; sourceLoc: Loc | null; owner: string | null; ownerLoc: Loc | null; loc: Loc;
}

export interface ProgramDecl { code: string; codeLoc: Loc; name: string; assignments: Assignment[]; loc: Loc }

export interface SpecAst {
  file: string;
  header: { kind: 'spec'; name: string; version: number; loc: Loc; nameLoc: Loc }
        | { kind: 'state'; code: string; codeLoc: Loc; name: string; extends: string | null; extendsLoc: Loc | null; loc: Loc }
        | null;
  types: TypeDecl[];
  rules: RuleDecl[];
  programs: ProgramDecl[];
}

export interface ParseResult { ast: SpecAst; diagnostics: Diagnostic[] }

// ---------- Resolved model ----------
export type Val =
  | { t: 'enum'; type: string; name: string }
  | { t: 'ctor'; type: string; kind: string; fields: { name: string; value: Val }[] }
  | { t: 'set'; elem: string; items: string[] }
  | { t: 'number'; type: 'Money' | 'Hours' | 'Int' | 'Decimal' | 'Percent'; text: string }
  | { t: 'bool'; v: boolean }
  | { t: 'text'; v: string }
  | { t: 'every'; n: string; unit: string }
  | { t: 'pair'; code: string; modifiers: string[] }
  | { t: 'pending' };

export interface EntryKey { name: string; raw: string; json: string }

/** One line of a state file for one rule: a value, with optional keys and a date range. */
export interface RuleEntry {
  value: Val;
  /** The value as written in the spec file. */
  raw: string;
  cmp: '=' | '>=';
  key: EntryKey[];
  per: string | null;
  from: string | null;
  until: string | null;
  source: string | null;
  sourceDoc: string | null;
  watch: { doc: string; owner: string } | null;
  owner: string;
  line: number;
}

export interface ResolvedRule {
  path: string;
  type: string; // display of declared type
  origin: 'set' | 'default';
  owner: string;
  dated: boolean;
  floor: boolean;
  keyed: string[];
  entries: RuleEntry[];
}

export interface ResolvedProgram { code: string; name: string; rules: ResolvedRule[] }

export interface ResolvedState {
  code: string; name: string; file: string; base: string; baseVersion: number;
  programs: ResolvedProgram[];
}

export interface PendingItem { state: string; program: string; rule: string; owner: string; file: string; line: number; from: string | null; until: string | null; key: string }

export interface RuleInfo { path: string; type: string; per: string | null; owner: string; hasDefault: boolean; dated: boolean; floor: boolean; keyed: string[] }

export interface CheckOptions {
  /** 'policy': sets, constructors, and dated/keyed/floor rules. 'all': all explicit non-pending values. 'none': no requirement. */
  requireSource?: 'policy' | 'all' | 'none';
  /** Engine parts that read a rule, keyed by rule path. Used in the "new kind of rule" error. */
  engineMap?: Record<string, string[]>;
}

export interface CheckResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  states: ResolvedState[];
  bases: { name: string; version: number; file: string; rules: RuleInfo[] }[];
  pending: PendingItem[];
  files: number;
}
