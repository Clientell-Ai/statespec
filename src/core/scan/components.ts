import { parseFlow, type FlowInfo } from './flow';
import { findStateTests, maskText, type StateTest } from './states';
import { arr, parseXml, str } from './xml';

export type ComponentKind = 'flow' | 'object' | 'field' | 'recordType' | 'validationRule' | 'layout' | 'permissionSet' | 'profile' | 'apex' | 'flexiPage' | 'report' | 'other';

export interface Const { value: string; norm: string; ctx: string; nodeType?: string; nodeName?: string }
export interface Comp {
  id: string; kind: ComponentKind; name: string; path: string; object: string; label: string;
  features: Map<string, number> | null; consts: Map<string, Const>; tests: StateTest[]; flow: FlowInfo | null; nodes: number;
}
export interface Skipped { path: string; reason: string }

const lastSeg = (p: string) => p.split('/').pop() ?? p;
function objectFromPath(p: string): string {
  const seg = p.split('/');
  const i = seg.lastIndexOf('objects');
  return i >= 0 && seg[i + 1] && !seg[i + 1].includes('.') ? seg[i + 1] : '';
}

export function classify(path: string): { kind: ComponentKind; name: string } | null {
  const f = lastSeg(path);
  const rules: [RegExp, ComponentKind][] = [
    [/\.flow-meta\.xml$|\.flow$/, 'flow'], [/\.object-meta\.xml$|\.object$/, 'object'], [/\.field-meta\.xml$/, 'field'],
    [/\.recordType-meta\.xml$/, 'recordType'], [/\.validationRule-meta\.xml$/, 'validationRule'], [/\.layout-meta\.xml$|\.layout$/, 'layout'],
    [/\.permissionset-meta\.xml$|\.permissionset$/, 'permissionSet'], [/\.profile-meta\.xml$|\.profile$/, 'profile'],
    [/\.cls$|\.trigger$/, 'apex'], [/\.flexipage-meta\.xml$/, 'flexiPage'], [/\.report-meta\.xml$/, 'report'],
    [/\.(permissionsetgroup|quickAction|sharingRules|reportType|approvalProcess|workflow|assignmentRules|escalationRules)-meta\.xml$/, 'other']
  ];
  for (const [re, kind] of rules) {
    const m = f.match(re);
    if (m) return { kind, name: f.slice(0, f.length - m[0].length) };
  }
  return null;
}

const WORD = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\b\d+(?:\.\d+)?\b|[A-Za-z_][A-Za-z0-9_.$]*|[^\sA-Za-z0-9_]/g;

/** Split code or a formula into a literal-free skeleton and its literals, in order. */
export function literalize(text: string, stripComments = false): { features: Map<string, number>; consts: Map<string, Const> } {
  const src = stripComments ? text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ') : text;
  const toks = src.match(WORD) ?? [];
  const skel: string[] = []; const consts = new Map<string, Const>();
  let last = ''; let i = 0;
  for (const t of toks) {
    if (/^["']/.test(t) || /^\d/.test(t)) {
      const v = /^["']/.test(t) ? t.slice(1, -1) : t;
      consts.set(`lit${i}`, { value: v, norm: maskText(v), ctx: last });
      skel.push(/^\d/.test(t) ? '#' : '"s"'); i++;
    } else { skel.push(/^[A-Za-z_]/.test(t) ? maskText(t).toLowerCase() : t); if (/^[A-Za-z_]/.test(t)) last = t; }
  }
  const features = new Map<string, number>();
  for (let k = 0; k < skel.length - 1; k++) { const g = `${skel[k]} ${skel[k + 1]}`; features.set(g, (features.get(g) ?? 0) + 1); }
  return { features, consts };
}

function mk(kind: ComponentKind, name: string, path: string, object: string, label: string): Comp {
  return { id: path + (kind === 'field' || kind === 'recordType' || kind === 'validationRule' ? '' : ''), kind, name, path, object, label, features: null, consts: new Map(), tests: [], flow: null, nodes: 0 };
}

function addAttr(c: Comp, k: string, v: unknown) { const s = str(v); if (s) c.consts.set(k, { value: s, norm: maskText(s), ctx: k }); }

function fieldComp(d: any, name: string, path: string, object: string): Comp {
  const c = mk('field', name, path, object, str(d.label));
  const f = new Map<string, number>();
  const put = (k: string) => f.set(k, (f.get(k) ?? 0) + 1);
  put(`type=${str(d.type)}`);
  if (d.referenceTo) put(`ref=${str(d.referenceTo)}`);
  for (const v of arr(d.valueSet?.valueSetDefinition?.value)) put(`pv=${maskText(str(v.fullName))}`);
  if (d.formula) { const l = literalize(str(d.formula)); for (const [k, v] of l.features) f.set(`fx:${k}`, v); for (const [k, v] of l.consts) c.consts.set(k, v); c.tests.push(...findStateTests(str(d.formula))); }
  c.features = f;
  for (const k of ['length', 'precision', 'scale', 'defaultValue', 'required', 'unique', 'externalId', 'trackHistory']) addAttr(c, k, d[k]);
  return c;
}

function vrComp(d: any, name: string, path: string, object: string): Comp {
  const c = mk('validationRule', name, path, object, str(d.errorDisplayField) ? name : name);
  const formula = str(d.errorConditionFormula);
  const l = literalize(formula);
  c.features = l.features; c.consts = l.consts; c.tests = findStateTests(formula);
  const msg = str(d.errorMessage);
  if (msg) c.consts.set('errorMessage', { value: msg, norm: maskText(msg), ctx: 'errorMessage' });
  addAttr(c, 'active', d.active);
  return c;
}

function rtComp(d: any, name: string, path: string, object: string): Comp {
  const c = mk('recordType', name, path, object, str(d.label));
  const f = new Map<string, number>();
  for (const pv of arr(d.picklistValues)) for (const v of arr(pv.values)) { const k = `pv=${str(pv.picklist)}:${maskText(str(v.fullName))}`; f.set(k, (f.get(k) ?? 0) + 1); }
  c.features = f.size ? f : null;
  addAttr(c, 'active', d.active);
  return c;
}

/** Turn metadata files into components. Files that are not metadata are ignored. Broken XML goes to `skipped`. */
export function buildComponents(files: { path: string; content: string | null }[]): { comps: Comp[]; skipped: Skipped[]; ignored: number } {
  const comps: Comp[] = []; const skipped: Skipped[] = []; let ignored = 0;
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of sorted) {
    const path = f.path.replace(/\\/g, '/');
    const cl = classify(path);
    if (!cl) { ignored++; continue; }
    if (f.content === null) { skipped.push({ path, reason: 'File content not supplied' }); continue; }
    const object = objectFromPath(path);
    try {
      if (cl.kind === 'apex') {
        const c = mk('apex', cl.name, path, '', cl.name);
        const l = literalize(f.content, true);
        c.features = l.features; c.consts = l.consts; c.tests = findStateTests(f.content, { code: true });
        comps.push(c); continue;
      }
      const xml = parseXml(f.content);
      if (!xml) { skipped.push({ path, reason: 'Not well-formed XML' }); continue; }
      const rootKey = Object.keys(xml).find((k) => k !== '?xml');
      const rawRoot = rootKey ? xml[rootKey] : null;
      if (rawRoot === null || rawRoot === undefined) { skipped.push({ path, reason: 'No metadata element' }); continue; }
      const root: any = typeof rawRoot === 'object' ? rawRoot : {};
      switch (cl.kind) {
        case 'flow': {
          const fi = parseFlow(xml);
          if (!fi) { skipped.push({ path, reason: 'No Flow element' }); break; }
          const c = mk('flow', cl.name, path, fi.object, fi.label);
          c.flow = fi; c.features = fi.features; c.nodes = fi.nodes;
          for (const [k, v] of fi.consts) c.consts.set(k, { value: v.value, norm: v.norm, ctx: v.ctx, nodeType: v.nodeType, nodeName: v.nodeName });
          comps.push(c); break;
        }
        case 'field': comps.push(fieldComp(root, cl.name, path, object)); break;
        case 'validationRule': comps.push(vrComp(root, cl.name, path, object)); break;
        case 'recordType': comps.push(rtComp(root, cl.name, path, object)); break;
        case 'object': {
          const oname = cl.name;
          comps.push(mk('object', oname, path, oname, str(root.label)));
          for (const x of arr(root.fields)) comps.push(fieldComp(x, str(x.fullName), `${path}#fields/${str(x.fullName)}`, oname));
          for (const x of arr(root.recordTypes)) comps.push(rtComp(x, str(x.fullName), `${path}#recordTypes/${str(x.fullName)}`, oname));
          for (const x of arr(root.validationRules)) comps.push(vrComp(x, str(x.fullName), `${path}#validationRules/${str(x.fullName)}`, oname));
          break;
        }
        case 'layout': {
          const c = mk('layout', cl.name, path, cl.name.split('-')[0], cl.name.split('-').slice(1).join('-'));
          const fm = new Map<string, number>();
          const walk = (o: any) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') { if (typeof o.field === 'string') fm.set(`f:${maskText(o.field)}`, 1); for (const v of Object.values(o)) walk(v); } };
          walk(root); c.features = fm.size ? fm : null; comps.push(c); break;
        }
        case 'permissionSet': case 'profile': {
          const c = mk(cl.kind, cl.name, path, '', str(root.label));
          const fm = new Map<string, number>();
          for (const x of arr(root.objectPermissions)) fm.set(`o:${str(x.object)}:${str(x.allowEdit)}${str(x.allowCreate)}${str(x.allowDelete)}`, 1);
          for (const x of arr(root.fieldPermissions)) fm.set(`f:${maskText(str(x.field))}:${str(x.editable)}`, 1);
          for (const x of arr(root.userPermissions)) fm.set(`u:${str(x.name)}`, 1);
          for (const x of arr(root.classAccesses)) fm.set(`c:${maskText(str(x.apexClass))}`, 1);
          c.features = fm.size ? fm : null; comps.push(c); break;
        }
        default: comps.push(mk(cl.kind, cl.name, path, object, str(root.label ?? root.name ?? '')));
      }
    } catch (e) { skipped.push({ path, reason: `Could not read: ${(e as Error).message}` }); }
  }
  return { comps, skipped, ignored };
}
