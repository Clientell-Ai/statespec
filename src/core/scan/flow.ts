import { findStateTests, isCountryLikeField, isStateLikeField, maskText, resolveStateValue, AMBIGUOUS } from './states';
import { arr, str } from './xml';

export interface FlowConst { key: string; value: string; norm: string; ctx: string; nodeType: string; nodeName: string }
export interface FlowStateTest { where: string; field: string; value: string; code: string; entry: boolean }
export interface FlowInfo {
  label: string; processType: string; status: string; object: string; triggerType: string;
  nodes: number; features: Map<string, number>; consts: Map<string, FlowConst>; stateTests: FlowStateTest[];
}

const NODE_TYPES = ['actionCalls', 'apexPluginCalls', 'assignments', 'collectionProcessors', 'customErrors', 'decisions', 'loops', 'orchestratedStages', 'recordCreates', 'recordDeletes', 'recordLookups', 'recordRollbacks', 'recordUpdates', 'screens', 'steps', 'subflows', 'transforms', 'waits'];
const DATA_TYPES = ['variables', 'constants', 'formulas', 'textTemplates'];
const CONST_KEYS = new Set(['stringValue', 'numberValue', 'booleanValue', 'dateValue', 'dateTimeValue', 'expression', 'text', 'fieldText', 'errorMessage', 'filterFormula']);
const SKIP_KEYS = new Set(['name', 'label', 'description', 'locationX', 'locationY', 'processMetadataValues', 'connector', 'faultConnector', 'defaultConnector', 'nextValueConnector', 'noMoreValuesConnector', 'isGoTo', 'defaultConnectorLabel']);

interface N { type: string; name: string; data: any; sig: string; key: string }

function conditionSig(c: any): string {
  return `${maskText(str(c.leftValueReference) || str(c.field))} ${str(c.operator)}`;
}

function sigOf(type: string, d: any, root: any): string {
  const m = maskText;
  switch (type) {
    case 'start': {
      const filters = arr(d.filters).map((f: any) => `${m(str(f.field))} ${str(f.operator)}`).sort().join(',');
      return `start|${m(str(d.object))}|${str(d.triggerType)}|${str(d.recordTriggerType)}|${str(root.processType)}|${filters}`;
    }
    case 'decisions': return `decisions|${arr(d.rules).map((r: any) => arr(r.conditions).map(conditionSig).sort().join('&')).join('|')}`;
    case 'assignments': return `assignments|${arr(d.assignmentItems).map((a: any) => `${m(str(a.assignToReference))} ${str(a.operator)}`).sort().join(',')}`;
    case 'recordLookups': case 'recordUpdates': case 'recordDeletes': case 'recordCreates':
      return `${type}|${m(str(d.object))}|${arr(d.filters).map((f: any) => `${m(str(f.field))} ${str(f.operator)}`).sort().join(',')}|${arr(d.inputAssignments).map((a: any) => m(str(a.field))).sort().join(',')}|${str(d.getFirstRecordOnly)}`;
    case 'subflows': return `subflows|${m(str(d.flowName))}`;
    case 'actionCalls': return `actionCalls|${str(d.actionType)}|${m(str(d.actionName))}`;
    case 'loops': return `loops|${m(str(d.collectionReference))}|${str(d.iterationOrder)}`;
    case 'screens': return `screens|${arr(d.fields).map((f: any) => `${str(f.fieldType)}:${m(str(f.name))}`).sort().join(',')}`;
    default: return type;
  }
}

function targets(n: N): { kind: string; to: string }[] {
  const d = n.data; const out: { kind: string; to: string }[] = [];
  const add = (kind: string, c: any) => { const t = str(c?.targetReference); if (t) out.push({ kind, to: t }); };
  add('next', d.connector);
  arr(d.rules).forEach((r: any) => add('rule', r.connector));
  add('default', d.defaultConnector);
  add('fault', d.faultConnector);
  add('nextValue', d.nextValueConnector);
  add('noMore', d.noMoreValuesConnector);
  arr(d.scheduledPaths).forEach((s: any) => add('scheduled', s.connector));
  arr(d.waitEvents).forEach((s: any) => add('wait', s.connector));
  return out;
}

function inc(m: Map<string, number>, k: string) { m.set(k, (m.get(k) ?? 0) + 1); }

export function parseFlow(xml: Record<string, any>): FlowInfo | null {
  const root = xml.Flow;
  if (!root || typeof root !== 'object') return null;
  const nodes: N[] = [];
  if (root.start && typeof root.start === 'object') nodes.push({ type: 'start', name: '$start', data: root.start, sig: '', key: '' });
  for (const t of NODE_TYPES) for (const d of arr(root[t])) nodes.push({ type: t, name: str(d?.name), data: d ?? {}, sig: '', key: '' });
  for (const n of nodes) n.sig = sigOf(n.type, n.data, root);
  const byName = new Map(nodes.map((n) => [n.name, n]));

  // Breadth-first order from start, then any unreachable nodes in a stable order.
  const order: N[] = []; const seen = new Set<N>();
  const queue: N[] = nodes.filter((n) => n.type === 'start');
  while (queue.length) {
    const n = queue.shift()!;
    if (seen.has(n)) continue;
    seen.add(n); order.push(n);
    for (const t of targets(n)) { const x = byName.get(t.to); if (x && !seen.has(x)) queue.push(x); }
  }
  const rest = nodes.filter((n) => !seen.has(n)).sort((a, b) => (a.sig < b.sig ? -1 : a.sig > b.sig ? 1 : a.name < b.name ? -1 : 1));
  order.push(...rest);
  const occ = new Map<string, number>();
  for (const n of order) { const c = (occ.get(n.sig) ?? 0) + 1; occ.set(n.sig, c); n.key = `${n.sig}#${c}`; }

  const features = new Map<string, number>();
  for (const n of nodes) {
    inc(features, `n:${n.sig}`);
    for (const t of targets(n)) { const x = byName.get(t.to); inc(features, `e:${n.sig}>${t.kind}>${x ? x.sig : 'missing'}`); }
  }
  for (const v of arr(root.variables)) inc(features, `v:${maskText(str(v.name))}|${str(v.dataType)}|${str(v.isInput)}|${str(v.isOutput)}|${str(v.isCollection)}`);
  for (const v of arr(root.formulas)) inc(features, `f:${maskText(str(v.name))}|${str(v.dataType)}`);
  for (const v of arr(root.constants)) inc(features, `c:${maskText(str(v.name))}`);

  const consts = new Map<string, FlowConst>();
  const stateTests: FlowStateTest[] = [];
  const addTest = (where: string, entry: boolean, field: string, value: string) => {
    const code = resolveStateValue(value);
    if (!code) return;
    const f = field.replace(/^\$Record(\.|__Prior\.)/, '');
    if (isCountryLikeField(f)) return;
    if (!isStateLikeField(f) && AMBIGUOUS.has(code)) return;
    stateTests.push({ where, field: f, value, code, entry });
  };

  const walk = (o: any, node: { type: string; name: string; key: string }, path: string[], ctx: string, where: string, entry: boolean) => {
    if (Array.isArray(o)) { o.forEach((x, i) => walk(x, node, [...path.slice(0, -1), `${path[path.length - 1] ?? ''}[${i}]`], ctx, where, entry)); return; }
    if (o === null || typeof o !== 'object') return;
    const c = str(o.leftValueReference) || str(o.field) || str(o.assignToReference) || (typeof o.name === 'string' ? o.name : '') || ctx;
    if ((o.leftValueReference !== undefined || o.field !== undefined) && str(o.operator)) {
      const rv = o.rightValue ?? o.value;
      const sv = rv && typeof rv === 'object' ? str(rv.stringValue) : '';
      if (sv) addTest(where, entry, str(o.leftValueReference) || str(o.field), sv);
    }
    for (const [k, v] of Object.entries(o)) {
      if (SKIP_KEYS.has(k)) continue;
      if (CONST_KEYS.has(k) && typeof v !== 'object') {
        const value = str(v);
        consts.set(`${node.key}/${[...path, k].join('/')}`, { key: `${node.key}/${[...path, k].join('/')}`, value, norm: maskText(value), ctx: c, nodeType: node.type, nodeName: node.name });
        if (k === 'expression' || k === 'filterFormula') for (const t of findStateTests(value)) addTest(where, entry, t.field, t.value);
      } else if (typeof v === 'object') walk(v, node, [...path, k], c, where, entry);
    }
  };
  for (const n of order) walk(n.data, n, [], '', `${n.type}${n.name && n.type !== 'start' ? ':' + n.name : ''}`, n.type === 'start');
  for (const t of DATA_TYPES) for (const d of arr(root[t])) {
    const nk = `${t}|${maskText(str(d?.name))}#1`;
    walk(d, { type: t, name: str(d?.name), key: nk }, [], str(d?.name), t, false);
  }

  const start = root.start ?? {};
  return {
    label: str(root.label), processType: str(root.processType), status: str(root.status), object: str(start.object), triggerType: str(start.triggerType),
    nodes: nodes.filter((n) => n.type !== 'start').length, features, consts, stateTests
  };
}

/** Multiset Jaccard similarity of two feature maps, 0 to 1. */
export function similarity(a: Map<string, number>, b: Map<string, number>): number {
  let mn = 0, mx = 0;
  for (const [k, v] of a) { const w = b.get(k) ?? 0; mn += Math.min(v, w); mx += Math.max(v, w); }
  for (const [k, w] of b) if (!a.has(k)) mx += w;
  return mx === 0 ? 0 : mn / mx;
}
