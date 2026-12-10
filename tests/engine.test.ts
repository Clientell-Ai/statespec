import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { describe, expect, it } from 'vitest';
import { ROOT } from './helpers';

const engine = join(ROOT, 'examples/engine/force-app/main/default');
const xml = readFileSync(join(engine, 'flows/Caregiver_Application_Before_Save.flow-meta.xml'), 'utf8');
const list = <T>(value: T | T[] | undefined): T[] => value === undefined ? [] : Array.isArray(value) ? value : [value];
const flow = new XMLParser().parse(xml).Flow;

type Row = Record<string, string | boolean>;
const exempt = '{"kind":"not_required","reason":"live_in"}';
const row = (id: string, attrs: Row): Row => ({
  Id: id, State_Code__c: 'ZZ', Program_Code__c: 'TEST', Rule_Path__c: 'evv',
  Value_Type__c: 'EvvModel', Value__c: exempt, Is_Pending__c: false, ...attrs
});

// Exercise the actual XML connectors and predicates, not a second copy of the EVV policy.
// This small interpreter only covers elements used by this example, not Salesforce runtime.
function run(day: string, rows: Row[] | 'fault', previousFlag = false, state = 'ZZ'): boolean {
  const record = { State__c: state, Program__c: 'TEST', EVV_Required__c: previousFlag };
  const scope: Record<string, any> = { $Record: record, $Flow: { CurrentDate: day } };
  const positions: Record<string, number> = {};
  for (const variable of list<any>(flow.variables)) scope[variable.name] = variable.value.booleanValue;
  const ref = (path: string) => {
    const [resource, field] = path.split('.');
    return field ? scope[resource]?.[field] : scope[resource];
  };
  function matches(logic: string, conditions: any[], test: (condition: any) => boolean) {
    const flags = conditions.map(test);
    if (logic.toLowerCase() === 'and') return flags.every(Boolean);
    let text = logic.replace(/\d+/g, (n) => (flags[Number(n) - 1] ? 'T' : 'F'));
    const combine = (s: string) => s.split(' OR ').some((part) => part.split(' AND ').every((flag) => flag === 'T'));
    while (/\([^()]*\)/.test(text)) text = text.replace(/\(([^()]*)\)/g, (_, s) => combine(s) ? 'T' : 'F');
    return combine(text);
  }
  const value = (val: any) => val.elementReference ? ref(val.elementReference) : val.booleanValue ?? val.stringValue;
  function compare(left: any, op: string, val: any) {
    const right = value(val);
    switch (op) {
      case 'IsNull': return (left === undefined) === right;
      case 'EqualTo': return left === right;
      case 'LessThanOrEqualTo': return left !== undefined && left <= right;
      case 'GreaterThanOrEqualTo': return left !== undefined && left >= right;
      case 'GreaterThan': return left !== undefined && left > right;
      default: throw new Error(`Unsupported operator ${op}`);
    }
  }
  let target = flow.start.connector.targetReference;
  for (let step = 0; target && step < (rows.length + 1) * 5; step++) {
    const lookup = list<any>(flow.recordLookups).find((node) => node.name === target);
    const decision = list<any>(flow.decisions).find((node) => node.name === target);
    const assignment = list<any>(flow.assignments).find((node) => node.name === target);
    const loop = list<any>(flow.loops).find((node) => node.name === target);
    if (lookup) {
      if (rows !== 'fault') {
        const selected = rows.filter((r) => matches(lookup.filterLogic, list(lookup.filters), (f) => compare(r[f.field], f.operator, f.value)));
        scope[lookup.name] = lookup.getFirstRecordOnly ? selected[0] : selected;
      }
      target = (rows === 'fault' ? lookup.faultConnector : lookup.connector).targetReference;
    } else if (loop) {
      const position = positions[loop.name] ?? 0;
      scope[loop.name] = scope[loop.collectionReference]?.[position];
      positions[loop.name] = position + 1;
      target = (scope[loop.name] ? loop.nextValueConnector : loop.noMoreValuesConnector).targetReference;
    } else if (decision) {
      const rule = list<any>(decision.rules).find((rule) => matches(rule.conditionLogic, list(rule.conditions), (c) => compare(ref(c.leftValueReference), c.operator, c.rightValue)));
      target = (rule?.connector ?? decision.defaultConnector)?.targetReference;
    } else if (assignment) {
      const { assignToReference, value: assigned } = assignment.assignmentItems;
      const [resource, field] = assignToReference.split('.');
      if (field) scope[resource][field] = value(assigned);
      else scope[resource] = value(assigned);
      target = assignment.connector?.targetReference;
    } else throw new Error(`Unsupported connector target ${target}`);
  }
  if (target) throw new Error('Unexpected Flow cycle');
  return record.EVV_Required__c;
}

describe('before-save EVV Flow XML', () => {
  it('has one bulkifiable collection lookup with a fixed filter and a fail-closed fault path', () => {
    expect(XMLValidator.validate(xml)).toBe(true);
    expect(flow.status).toBe('Active');
    expect(list(flow.recordLookups)).toMatchObject([{
      filterLogic: 'and', filters: { field: 'Rule_Path__c', operator: 'EqualTo', value: { stringValue: 'evv' } },
      object: 'State_Program_Rule__mdt', getFirstRecordOnly: false,
      faultConnector: { targetReference: 'Set_EVV_Required' }
    }]);
    expect(run('2027-01-01', 'fault')).toBe(true);
  });

  it('uses the effective version on both sides of the inclusive transition', () => {
    const versions = [
      row('future', { Effective_From__c: '2027-01-01', Value__c: '"required"' }),
      row('other-state', { State_Code__c: 'XX', Value__c: '"required"' }),
      row('other-rule', { Rule_Path__c: 'billing.rate' }),
      row('old', { Effective_To__c: '2026-12-31' })
    ];
    expect(run('2026-12-31', versions, true)).toBe(false);
    expect(run('2027-01-01', versions)).toBe(true);
    expect(run('2027-02-01', versions)).toBe(true);
    expect(run('2026-12-31', versions, false, 'XX')).toBe(true);
  });

  it('defaults to required for missing, pending, malformed or overlapping rules', () => {
    const day = '2027-01-01';
    expect(run(day, [])).toBe(true);
    expect(run(day, [row('future', { Effective_From__c: '2027-01-02' })])).toBe(true);
    expect(run(day, [row('other', { Program_Code__c: 'OTHER' })])).toBe(true);
    expect(run(day, [row('pending', { Is_Pending__c: true })])).toBe(true);
    expect(run(day, [row('malformed', { Value__c: '"not_required"' })])).toBe(true);
    expect(run(day, [row('wrong-type', { Value_Type__c: 'Text' })])).toBe(true);
    expect(run(day, [row('keyed', { Key_JSON__c: '{"unexpected":true}' })])).toBe(true);
    expect(run(day, [row('overlap', { Effective_From__c: day }), row('old', { Effective_To__c: day })])).toBe(true);
    expect(run(day, [row('valid', {}), row('reversed', { Effective_From__c: '2027-01-02', Effective_To__c: day })])).toBe(true);
    expect(run(day, [row('only', {})])).toBe(false);
  });
});

it('RuleService queries full values and orders rule rows with a stable tie-break', () => {
  const apex = readFileSync(join(engine, 'classes/RuleService.cls'), 'utf8');
  expect(apex).toMatch(/SELECT DeveloperName,[\s\S]+Value__c,[\s\S]+FROM State_Program_Rule__mdt\s+ORDER BY Effective_From__c DESC NULLS LAST, DeveloperName ASC, Id ASC/);
});
