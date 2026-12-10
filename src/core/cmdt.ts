import { valueJson } from './checker';
import type { ResolvedProgram, ResolvedRule, ResolvedState, RuleEntry, SpecFile } from './types';

const NS = 'http://soap.sforce.com/2006/04/metadata';
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n';

export function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function hash6(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0').slice(0, 6);
}

/** A valid Custom Metadata developer name: letters, digits, single underscores, at most 40 chars. */
export function devName(raw: string): string {
  let s = raw.replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  if (!/^[A-Za-z]/.test(s)) s = 'X' + s;
  if (s.length > 40) s = s.slice(0, 33).replace(/_+$/, '') + '_' + hash6(raw);
  return s;
}

type FieldDef = { name: string; label: string; type: 'Text' | 'LongText' | 'Number' | 'Checkbox' | 'Date'; length?: number };

export const STATE_FIELDS: FieldDef[] = [
  { name: 'Code__c', label: 'Code', type: 'Text', length: 2 },
  { name: 'Spec_Name__c', label: 'Spec Name', type: 'Text', length: 80 },
  { name: 'Spec_Version__c', label: 'Spec Version', type: 'Number' }
];
export const RULE_FIELDS: FieldDef[] = [
  { name: 'State_Code__c', label: 'State Code', type: 'Text', length: 2 },
  { name: 'Program_Code__c', label: 'Program Code', type: 'Text', length: 20 },
  { name: 'Rule_Path__c', label: 'Rule Path', type: 'Text', length: 100 },
  { name: 'Key_JSON__c', label: 'Key JSON', type: 'Text', length: 255 },
  { name: 'Comparator__c', label: 'Comparator', type: 'Text', length: 2 },
  { name: 'Effective_From__c', label: 'Effective From', type: 'Date' },
  { name: 'Effective_To__c', label: 'Effective To', type: 'Date' },
  { name: 'Value_Type__c', label: 'Value Type', type: 'Text', length: 80 },
  { name: 'Value__c', label: 'Value', type: 'LongText', length: 32768 },
  { name: 'Source__c', label: 'Source', type: 'Text', length: 255 },
  { name: 'Source_Doc__c', label: 'Source Doc', type: 'Text', length: 80 },
  { name: 'Watch_Doc__c', label: 'Watch Doc', type: 'Text', length: 80 },
  { name: 'Owner__c', label: 'Owner', type: 'Text', length: 80 },
  { name: 'Origin__c', label: 'Origin', type: 'Text', length: 10 },
  { name: 'Is_Pending__c', label: 'Is Pending', type: 'Checkbox' },
  { name: 'Spec_Version__c', label: 'Spec Version', type: 'Number' }
];
export const TEST_FIELDS: FieldDef[] = [
  { name: 'State_Code__c', label: 'State Code', type: 'Text', length: 2 },
  { name: 'Program_Code__c', label: 'Program Code', type: 'Text', length: 20 },
  { name: 'Rule_Path__c', label: 'Rule Path', type: 'Text', length: 100 },
  { name: 'Key_JSON__c', label: 'Key JSON', type: 'Text', length: 255 },
  { name: 'On_Date__c', label: 'On Date', type: 'Date' },
  { name: 'Expected_Value__c', label: 'Expected Value', type: 'LongText', length: 32768 },
  { name: 'Expect_Pending__c', label: 'Expect Pending', type: 'Checkbox' }
];

function fieldXml(f: FieldDef): string {
  const body = [`    <fullName>${f.name}</fullName>`, '    <fieldManageability>DeveloperControlled</fieldManageability>', `    <label>${xmlEscape(f.label)}</label>`];
  if (f.type === 'Text') body.push(`    <length>${f.length}</length>`, '    <required>false</required>', '    <type>Text</type>', '    <unique>false</unique>');
  if (f.type === 'LongText') body.push(`    <length>${f.length}</length>`, '    <type>LongTextArea</type>', '    <visibleLines>3</visibleLines>');
  if (f.type === 'Number') body.push('    <precision>18</precision>', '    <required>false</required>', '    <scale>0</scale>', '    <type>Number</type>', '    <unique>false</unique>');
  if (f.type === 'Date') body.push('    <required>false</required>', '    <type>Date</type>');
  if (f.type === 'Checkbox') body.push('    <defaultValue>false</defaultValue>', '    <type>Checkbox</type>');
  return `${HEAD}<CustomField xmlns="${NS}">\n${body.join('\n')}\n</CustomField>\n`;
}

function objectXml(label: string, plural: string): string {
  return `${HEAD}<CustomObject xmlns="${NS}">\n    <label>${label}</label>\n    <pluralLabel>${plural}</pluralLabel>\n    <visibility>Public</visibility>\n</CustomObject>\n`;
}

/** The two Custom Metadata type definitions as source-format files. */
export function typeFiles(): SpecFile[] {
  const out: SpecFile[] = [];
  const add = (obj: string, label: string, plural: string, fields: FieldDef[]) => {
    out.push({ path: `objects/${obj}/${obj}.object-meta.xml`, content: objectXml(label, plural) });
    for (const f of fields) out.push({ path: `objects/${obj}/fields/${f.name}.field-meta.xml`, content: fieldXml(f) });
  };
  add('State__mdt', 'State', 'States', STATE_FIELDS);
  add('State_Program_Rule__mdt', 'State Program Rule', 'State Program Rules', RULE_FIELDS);
  add('State_Rule_Test__mdt', 'State Rule Test', 'State Rule Tests', TEST_FIELDS);
  return out;
}

type V = { field: string; kind: 'string' | 'boolean' | 'double' | 'date'; value: string };
function recordXml(label: string, values: V[]): string {
  const vs = values.map((v) => `    <values>\n        <field>${v.field}</field>\n        <value xsi:type="xsd:${v.kind}">${xmlEscape(v.value)}</value>\n    </values>`).join('\n');
  return `${HEAD}<CustomMetadata xmlns="${NS}" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n    <label>${xmlEscape(label.slice(0, 40))}</label>\n    <protected>false</protected>\n${vs}\n</CustomMetadata>\n`;
}

function keyJson(e: RuleEntry): string { return e.key.length ? '{' + e.key.map((k) => `${JSON.stringify(k.name)}:${k.json}`).join(',') + '}' : ''; }

/** One developer name for each line of a rule. Dated and keyed lines get a suffix so every name is unique. */
export function entryDevName(state: string, program: string, path: string, e: RuleEntry, taken: Set<string>): string {
  let suffix = '';
  if (e.key.length) suffix += '_' + e.key.map((k) => k.raw.replace(/[^A-Za-z0-9]+/g, '_')).join('_');
  if (e.from) suffix += '_f' + e.from.replace(/-/g, '');
  if (e.until) suffix += '_u' + e.until.replace(/-/g, '');
  let n = devName(`${state}_${program}_${path.replace(/\./g, '_')}${suffix}`);
  let i = 2;
  while (taken.has(n)) n = devName(`${state}_${program}_${path.replace(/\./g, '_')}${suffix}_${i++}`);
  taken.add(n);
  return n;
}

/** The rule record and its test case, for every line of a state program. */
export function ruleRecords(state: ResolvedState, prog: ResolvedProgram): SpecFile[] {
  const out: SpecFile[] = [];
  const taken = new Set<string>();
  for (const r of prog.rules) for (const e of r.entries) {
    const dn = entryDevName(state.code, prog.code, r.path, e, taken);
    const pend = e.value.t === 'pending';
    const kj = keyJson(e);
    const vals: V[] = [
      { field: 'State_Code__c', kind: 'string', value: state.code },
      { field: 'Program_Code__c', kind: 'string', value: prog.code },
      { field: 'Rule_Path__c', kind: 'string', value: r.path }
    ];
    if (kj) vals.push({ field: 'Key_JSON__c', kind: 'string', value: kj });
    vals.push({ field: 'Comparator__c', kind: 'string', value: e.cmp });
    if (e.from) vals.push({ field: 'Effective_From__c', kind: 'date', value: e.from });
    if (e.until) vals.push({ field: 'Effective_To__c', kind: 'date', value: e.until });
    vals.push({ field: 'Value_Type__c', kind: 'string', value: r.type });
    if (!pend) vals.push({ field: 'Value__c', kind: 'string', value: valueJson(e.value) });
    if (e.source) vals.push({ field: 'Source__c', kind: 'string', value: e.source.slice(0, 255) });
    if (e.sourceDoc) vals.push({ field: 'Source_Doc__c', kind: 'string', value: e.sourceDoc.slice(0, 80) });
    if (e.watch) vals.push({ field: 'Watch_Doc__c', kind: 'string', value: e.watch.doc.slice(0, 80) });
    vals.push(
      { field: 'Owner__c', kind: 'string', value: e.owner },
      { field: 'Origin__c', kind: 'string', value: r.origin },
      { field: 'Is_Pending__c', kind: 'boolean', value: pend ? 'true' : 'false' },
      { field: 'Spec_Version__c', kind: 'double', value: String(state.baseVersion) }
    );
    out.push({ path: `customMetadata/State_Program_Rule.${dn}.md-meta.xml`, content: recordXml(`${state.code} ${prog.code} ${r.path}`, vals) });
    const tv: V[] = [
      { field: 'State_Code__c', kind: 'string', value: state.code },
      { field: 'Program_Code__c', kind: 'string', value: prog.code },
      { field: 'Rule_Path__c', kind: 'string', value: r.path }
    ];
    if (kj) tv.push({ field: 'Key_JSON__c', kind: 'string', value: kj });
    const on = e.from ?? e.until;
    if (on) tv.push({ field: 'On_Date__c', kind: 'date', value: on });
    if (!pend) tv.push({ field: 'Expected_Value__c', kind: 'string', value: valueJson(e.value) });
    tv.push({ field: 'Expect_Pending__c', kind: 'boolean', value: pend ? 'true' : 'false' });
    out.push({ path: `customMetadata/State_Rule_Test.${dn}.md-meta.xml`, content: recordXml(`${state.code} ${prog.code} ${r.path}`, tv) });
  }
  return out;
}

export function stateRecord(state: ResolvedState): SpecFile {
  return {
    path: `customMetadata/State.${devName(state.code)}.md-meta.xml`,
    content: recordXml(state.name, [
      { field: 'Code__c', kind: 'string', value: state.code },
      { field: 'Spec_Name__c', kind: 'string', value: state.base },
      { field: 'Spec_Version__c', kind: 'double', value: String(state.baseVersion) }
    ])
  };
}

