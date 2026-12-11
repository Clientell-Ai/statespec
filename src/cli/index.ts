import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkNaming, checkSpecs, diffSpecs, formatDiagnostics, formatScanReport, planSpec, scanMetadata } from '../core/index';
import type { PlanOptions, SpecFile } from '../core/index';
import { classify } from '../core/scan/components';
import { templates } from './templates';

const VERSION = '0.1.0';
const shellArg = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const CLI = `node ${shellArg(fileURLToPath(import.meta.url))}`;
const SKIP_DIRS = new Set(['node_modules', '.git', '.sfdx', '.sf', 'dist', '.vscode']);
const META_RE = /\.(flow-meta\.xml|flow|object-meta\.xml|object|field-meta\.xml|recordType-meta\.xml|validationRule-meta\.xml|layout-meta\.xml|layout|permissionset-meta\.xml|permissionset|profile-meta\.xml|profile|cls|trigger|flexipage-meta\.xml|report-meta\.xml|permissionsetgroup-meta\.xml|quickAction-meta\.xml|sharingRules-meta\.xml|reportType-meta\.xml|approvalProcess-meta\.xml|workflow-meta\.xml)$/;

const HELP = `statespec ${VERSION}
Keep state differences as typed spec files. Scan a Salesforce repo for state copies.

Usage
  ${CLI} <command> [options]

Commands
  init [dir]                       scaffold specs/, AGENTS.md and statespec.json
  check [files...]                 parse and type-check spec files
  plan <state.spec> [--out dir]    print the deploy plan, optionally write Custom Metadata
  diff <a.spec> <b.spec>           business-level diff of two states
  scan <sfdx-dir>                  find state copies in Salesforce metadata
  names <sfdx-dir>                 check that engine names hold no state code

Options
  --json                 machine-readable output on every command
  --out <dir>            plan: write generated metadata here (for example force-app/main/default)
  --as-of <YYYY-MM-DD>   plan: the deploy date. Default today. Pending values that start later do not block
  --deny-pending         check: exit 1 when any value is pending
  --draft-dir <dir>      scan: write draft specs here
  --allow <A,B>          scan, names: tokens that are never a state code, for example IN,OR,CO
  --threshold <0-1>      scan: flow similarity threshold (default 0.75)
  --fail-over <score>    scan: exit 1 when the copy-debt score is above this number
  -h, --help, -v, --version
`;

function parseArgs(argv: string[]) {
  const flags: Record<string, string | boolean> = {};
  const pos: string[] = [];
  const withValue = new Set(['out', 'as-of', 'draft-dir', 'allow', 'threshold', 'fail-over']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); if (withValue.has(k)) flags[k] = argv[++i] ?? ''; else flags[k] = true; }
    else if (a === '-h') flags.help = true; else if (a === '-v') flags.version = true;
    else pos.push(a);
  }
  return { flags, pos };
}

function walk(dir: string, accept: (f: string) => boolean, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, accept, out); else if (accept(p)) out.push(p);
  }
  return out;
}

function findConfigDir(from: string): string | null {
  let d = resolve(from);
  for (;;) { if (existsSync(join(d, 'statespec.json'))) return d; const up = dirname(d); if (up === d) return null; d = up; }
}

interface Project { files: SpecFile[]; config: PlanOptions & { namingAllow?: string[] }; root: string }
function loadProject(anchor: string): Project {
  const abs = resolve(anchor);
  const start = existsSync(abs) && statSync(abs).isDirectory() ? abs : dirname(abs);
  const cfgDir = findConfigDir(start);
  // Without statespec.json: the nearest "specs" folder at or above the anchor, else the parent of a
  // "states" folder, else the anchor itself. Never an arbitrary parent, which could walk a whole home directory.
  const specsAt = start.split(sep).lastIndexOf('specs');
  const root = cfgDir ?? (existsSync(join(start, 'specs')) ? start
    : specsAt > 0 ? start.split(sep).slice(0, specsAt + 1).join(sep)
    : basename(start) === 'states' ? dirname(start) : start);
  const config = cfgDir ? JSON.parse(readFileSync(join(cfgDir, 'statespec.json'), 'utf8')) : {};
  const scanRoot = existsSync(join(root, 'specs')) && !root.endsWith(`${sep}specs`) ? join(root, 'specs') : root;
  const files = walk(scanRoot, (f) => f.endsWith('.spec')).map((f) => ({ path: relative(process.cwd(), f), content: readFileSync(f, 'utf8') }));
  return { files, config, root };
}

function today(): string { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
const out = (s: string) => process.stdout.write(s + '\n');
const err = (s: string) => process.stderr.write(s + '\n');
const jsonOut = (o: unknown) => out(JSON.stringify(o, null, 2));

function cmdInit(pos: string[], json: boolean): number {
  const dir = resolve(pos[0] ?? '.');
  const plan: [string, string][] = [
    ['specs/base/home_care.spec', templates.base], ['specs/states/GA.spec', templates.sample], ['AGENTS.md', templates.agents], ['statespec.json', templates.config]
  ];
  const wrote: string[] = [], skipped: string[] = [];
  for (const [rel, content] of plan) {
    const p = join(dir, rel);
    if (existsSync(p)) { skipped.push(rel); continue; }
    mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, content); wrote.push(rel);
  }
  if (json) jsonOut({ dir, wrote, skipped });
  else { for (const w of wrote) out(`  wrote   ${w}`); for (const s of skipped) out(`  exists  ${s} (left as is)`); out(`\nNext: ${CLI} check ${shellArg(dir)} && ${CLI} plan ${shellArg(join(dir, 'specs/states/GA.spec'))}`); }
  return 0;
}

function cmdCheck(pos: string[], flags: Record<string, string | boolean>): number {
  const anchor = pos[0] ?? (existsSync('specs') ? 'specs' : '.');
  const proj = loadProject(anchor);
  const res = checkSpecs(proj.files, proj.config);
  let diags = res.diagnostics;
  const fileArgs = pos.filter((p) => p.endsWith('.spec'));
  const missing = fileArgs.filter((p) => !existsSync(p));
  if (missing.length) { err(`No such spec file: ${missing.join(', ')}`); return 1; }
  let pending = res.pending;
  if (fileArgs.length) {
    const want = new Set(fileArgs.map((p) => relative(process.cwd(), resolve(p))));
    const baseFiles = new Set(res.bases.map((b) => b.file));
    diags = diags.filter((d) => want.has(d.file) || baseFiles.has(d.file));
    pending = pending.filter((p) => want.has(p.file));
  }
  const errors = diags.filter((d) => d.severity === 'error');
  const deny = flags['deny-pending'] === true && pending.length > 0;
  if (flags.json) { jsonOut({ ok: errors.length === 0 && !deny, files: res.files, diagnostics: diags, pending, states: res.states.map((s) => ({ code: s.code, name: s.name, file: s.file, base: s.base, programs: s.programs.map((p) => ({ code: p.code, rules: p.rules.length })) })) }); return errors.length || deny ? 1 : 0; }
  if (diags.length) out(formatDiagnostics(diags) + '\n');
  if (pending.length) {
    out(`Pending  ${pending.length} value${pending.length === 1 ? '' : 's'} block plan and deploy until set`);
    for (const p of pending) out(`  ${p.state} ${p.program}  ${p.rule}${p.key ? `[${p.key}]` : ''} (${p.owner})${p.from ? ` from ${p.from}` : ''}${p.until ? ` until ${p.until}` : ''}`);
    out('');
  }
  out(`${res.files} spec file${res.files === 1 ? '' : 's'} checked: ${errors.length} error${errors.length === 1 ? '' : 's'}, ${pending.length} pending`);
  return errors.length || deny ? 1 : 0;
}

function cmdPlan(pos: string[], flags: Record<string, string | boolean>): number {
  if (!pos[0]) { err(`Usage: ${CLI} plan <state.spec> [--out dir]`); return 1; }
  const proj = loadProject(pos[0]);
  const target = relative(process.cwd(), resolve(pos[0]));
  const asOf = typeof flags['as-of'] === 'string' && flags['as-of'] ? (flags['as-of'] as string) : today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || Number.isNaN(Date.parse(asOf)) || new Date(asOf).toISOString().slice(0, 10) !== asOf) { err(`--as-of must be a real date as YYYY-MM-DD, got "${asOf}"`); return 1; }
  const res = planSpec(proj.files, target, { ...proj.config, asOf });
  let written: string[] = [];
  if (typeof flags.out === 'string' && res.ok && !res.blocked) {
    for (const f of res.files) { const p = join(resolve(flags.out as string), f.path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, f.content); written.push(f.path); }
  }
  if (flags.json) { jsonOut({ ...res, files: res.files.map((f) => f.path), written, asOf }); return !res.ok ? 1 : res.blocked ? 2 : 0; }
  out(res.text);
  if (res.ok && !res.blocked && typeof flags.out === 'string') out(`\nWrote ${written.length} files to ${flags.out}`);
  if (res.ok && res.blocked && typeof flags.out === 'string') out('\nNothing written. Set the pending values first.');
  return !res.ok ? 1 : res.blocked ? 2 : 0;
}

function cmdDiff(pos: string[], flags: Record<string, string | boolean>): number {
  if (pos.length < 2) { err(`Usage: ${CLI} diff <a.spec> <b.spec>`); return 1; }
  const proj = loadProject(pos[0]);
  const res = diffSpecs(proj.files, relative(process.cwd(), resolve(pos[0])), relative(process.cwd(), resolve(pos[1])), proj.config);
  if (flags.json) jsonOut(res); else out(res.text);
  return res.ok ? 0 : 1;
}

function loadMetadata(dir: string) {
  const root = resolve(dir);
  return walk(root, (f) => META_RE.test(f) && statSync(f).size < 8_000_000).map((f) => ({ path: relative(root, f).split(sep).join('/'), content: readFileSync(f, 'utf8') }));
}

function cmdScan(pos: string[], flags: Record<string, string | boolean>): number {
  if (!pos[0] || !existsSync(pos[0])) { err(`Usage: ${CLI} scan <sfdx-project-dir>`); return 1; }
  const threshold = typeof flags.threshold === 'string' ? Number(flags.threshold) : undefined;
  if (threshold !== undefined && (flags.threshold === '' || !(threshold >= 0 && threshold <= 1))) { err(`--threshold must be a number from 0 to 1, got "${flags.threshold}"`); return 1; }
  const lim = typeof flags['fail-over'] === 'string' ? Number(flags['fail-over']) : null;
  if (lim !== null && (flags['fail-over'] === '' || Number.isNaN(lim))) { err(`--fail-over must be a number from 0 to 100, got "${flags['fail-over']}"`); return 1; }
  const root = resolve(pos[0]);
  if (!statSync(root).isDirectory()) { err(`Usage: ${CLI} scan <sfdx-project-dir>`); return 1; }
  const files = walk(root, () => true).map((f) => ({
    path: relative(root, f).split(sep).join('/'),
    content: classify(f) && statSync(f).size < 8_000_000 ? readFileSync(f, 'utf8') : null
  }));
  const cfgDir = findConfigDir(pos[0]);
  const cfg = cfgDir ? JSON.parse(readFileSync(join(cfgDir, 'statespec.json'), 'utf8')) : {};
  const allow = typeof flags.allow === 'string' ? (flags.allow as string).split(',').filter(Boolean) : cfg.namingAllow;
  const report = scanMetadata(files, { allow, similarityThreshold: threshold });
  if (report.score && typeof flags['draft-dir'] === 'string') {
    for (const f of [report.drafts.base, ...report.drafts.states]) { const p = join(resolve(flags['draft-dir'] as string), f.path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, f.content); }
  }
  if (flags.json) jsonOut(report);
  else {
    out(formatScanReport(report));
    if (report.score && typeof flags['draft-dir'] !== 'string') {
      const options = ['allow', 'threshold'].flatMap((key) => {
        const value = flags[key];
        return typeof value === 'string' ? [` --${key} ${shellArg(value)}`] : [];
      }).join('');
      out(`\nWrite draft specs: ${CLI} scan ${shellArg(root)}${options} --draft-dir ./draft-specs`);
    }
  }
  return !report.score || (lim !== null && report.score.value > lim) ? 1 : 0;
}

function cmdNames(pos: string[], flags: Record<string, string | boolean>): number {
  if (!pos[0] || !existsSync(pos[0])) { err(`Usage: ${CLI} names <sfdx-project-dir>`); return 1; }
  const cfgDir = findConfigDir(pos[0]);
  const cfg = cfgDir ? JSON.parse(readFileSync(join(cfgDir, 'statespec.json'), 'utf8')) : {};
  const allow = typeof flags.allow === 'string' ? (flags.allow as string).split(',').filter(Boolean) : cfg.namingAllow;
  const files = loadMetadata(pos[0]);
  if (!files.length) { err(`No Salesforce metadata files found under ${pos[0]}. Point names at an SFDX project or a force-app folder.`); return 1; }
  const rep = checkNaming(files, { allow });
  if (flags.json) { jsonOut(rep); return rep.ok ? 0 : 1; }
  for (const i of rep.issues) out(`${i.severity === 'error' ? 'error  ' : 'warning'} ${i.path}  ${i.where} has "${i.token}" (${i.state})`);
  out(`${rep.components} components checked: ${rep.issues.filter((i) => i.severity === 'error').length} errors, ${rep.issues.filter((i) => i.severity === 'warning').length} warnings`);
  if (rep.issues.some((i) => i.severity === 'warning')) out('A warning is a code that is also a common word. Add it to "namingAllow" in statespec.json if it is a word here.');
  return rep.ok ? 0 : 1;
}

function main(): number {
  const { flags, pos } = parseArgs(process.argv.slice(2));
  const cmd = pos.shift();
  if (flags.version) { out(VERSION); return 0; }
  if (!cmd || flags.help || cmd === 'help') { out(HELP); return 0; }
  const json = flags.json === true;
  try {
    switch (cmd) {
      case 'init': return cmdInit(pos, json);
      case 'check': return cmdCheck(pos, flags);
      case 'plan': return cmdPlan(pos, flags);
      case 'diff': return cmdDiff(pos, flags);
      case 'scan': return cmdScan(pos, flags);
      case 'names': return cmdNames(pos, flags);
      default: err(`Unknown command "${cmd}". Run ${CLI} --help.`); return 1;
    }
  } catch (e) { err(`statespec: ${(e as Error).message}`); return 1; }
}

process.exitCode = main();
