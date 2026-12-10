import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkNaming, checkSpecs, formatScanReport, scanMetadata } from '../src/core/index';
import { ROOT, metadata } from './helpers';

const copyOrg = metadata(join(ROOT, 'examples/copy-org'));
const report = scanMetadata(copyOrg);

describe('scan examples/copy-org', () => {
  it('finds the states and ignores words that look like codes', () => {
    expect(report.totals.statesDetected).toEqual(['GA', 'IN', 'NC', 'TN']);
    const flat = JSON.stringify(report.copyGroups);
    expect(flat).not.toContain('Opt_IN__c');
    expect(flat).not.toContain('Lead_ID__c');
  });

  it('clusters the intake flows into one copy group', () => {
    const g = report.copyGroups.find((x) => x.kind === 'flow' && x.stem === 'Caregiver_Intake_*')!;
    expect(g.members.map((m) => m.name)).toEqual(['Caregiver_Intake_GA', 'Caregiver_Intake_IN', 'Caregiver_Intake_NC', 'Caregiver_Intake_TN']);
    expect(g.verdict).toBe('drifted');
    expect(g.states).toEqual(['GA', 'IN', 'NC', 'TN']);
  });

  it('lists the drifted constants', () => {
    const g = report.copyGroups.find((x) => x.kind === 'flow' && x.stem === 'Caregiver_Intake_*')!;
    const hours = g.constants.find((c) => c.context.endsWith('Training_Hours__c'))!;
    expect(hours.values).toEqual({ GA: '40.0', IN: '20.0', TN: '32.0' });
    const rel = g.constants.find((c) => c.context === 'Relationship__c')!;
    expect(rel.values).toEqual({ GA: 'spouse', IN: 'spouse', TN: 'sibling' });
    expect(g.structuralDifferences.map((s) => s.member)).toEqual(['NC']);
  });

  it('finds the other copies: validation rules, fields, record types, Apex', () => {
    const kinds = report.copyGroups.map((g) => `${g.kind}:${g.members.length}`);
    expect(kinds).toContain('validationRule:3');
    expect(kinds).toContain('field:3');
    expect(kinds).toContain('recordType:4');
    expect(kinds).toContain('apex:2');
    const apex = report.copyGroups.find((g) => g.kind === 'apex')!;
    expect(apex.constants.map((c) => c.values)).toEqual([{ GA: '10', IN: '15' }, { GA: 'Tellus', IN: 'Sandata' }]);
  });

  it('finds flows that test a state field against a state value', () => {
    const names = new Set(report.stateBranches.filter((b) => b.kind === 'flow').map((b) => b.name));
    expect(names.has('Billing_Rate_Lookup')).toBe(true);
    expect(names.has('Caregiver_Intake_GA')).toBe(true);
  });

  it('gives a score, drafts and the limits block', () => {
    expect(report.score).toMatchObject({ value: 87, band: 'severe' });
    expect(report.drafts.states.map((s) => s.path)).toEqual(['draft/states/GA.spec', 'draft/states/IN.spec', 'draft/states/NC.spec', 'draft/states/TN.spec']);
    expect(report.drafts.states[0].content).toContain('source "TODO"');
    expect(report.limits.url).toBe('https://www.getclientell.com/salesforce-health-check');
    expect(report.limits.items.length).toBeGreaterThanOrEqual(6);
  });

  it('draft specs parse and pass the checker', () => {
    const files = [report.drafts.base, ...report.drafts.states];
    const r = checkSpecs(files);
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(r.pending.length).toBeGreaterThan(0);
  });

  it('is deterministic and order independent', () => {
    expect(JSON.stringify(scanMetadata([...copyOrg].reverse()))).toBe(JSON.stringify(report));
  });

  it('does not crash on junk', () => {
    const r = scanMetadata([{ path: 'a.flow-meta.xml', content: 'not xml' }, { path: 'b.flow-meta.xml', content: '<Flow/>' }, { path: 'c.txt', content: 'x' }]);
    expect(r.totals.skippedFiles).toBeGreaterThanOrEqual(1);
    expect(r).toMatchObject({ status: 'no-metadata', score: null });
  });

  it('reports no score and file coverage for a README-only folder', () => {
    const r = scanMetadata([{ path: 'README.md', content: 'Example' }]);
    expect(r).toMatchObject({ status: 'no-metadata', score: null, totals: { files: 1, recognizedFiles: 0, ignoredFiles: 1, skippedFiles: 0 } });
    expect(formatScanReport(r)).toContain('No Salesforce metadata recognized');
    expect(formatScanReport(r)).not.toContain('Copy-debt score');
  });

  it('counts recognized, unsupported and unread metadata files separately', () => {
    const r = scanMetadata([
      { path: 'README.md', content: 'Example' },
      { path: 'Not_Read.cls', content: null },
      { path: 'Broken.flow-meta.xml', content: 'not xml' },
      { path: 'Example.cls', content: 'public class Example {}' }
    ]);
    expect(r.totals).toMatchObject({ files: 4, recognizedFiles: 1, ignoredFiles: 1, skippedFiles: 2 });
    expect(r).toMatchObject({ status: 'scored', score: { value: 0, band: 'low' } });
  });

  it('does not score ten similar flows with no detected state', () => {
    const files = Array.from({ length: 10 }, (_, i) => ({
      path: `flows/Task_${i}.flow-meta.xml`,
      content: `<Flow><start><object>Task</object><triggerType>RecordBeforeSave</triggerType></start>
        <assignments><name>SetPriority</name><assignmentItems><assignToReference>priority</assignToReference><operator>Assign</operator><value><numberValue>${i}</numberValue></value></assignmentItems></assignments>
        <assignments><name>SetCategory</name></assignments><assignments><name>SetOutcome</name></assignments></Flow>`
    }));
    const r = scanMetadata(files);
    expect(r.totals).toMatchObject({ flows: 10, statesDetected: [], redundantCopies: 0, driftedConstants: 0 });
    expect(r.score).toMatchObject({ value: 0, band: 'low' });
  });
});

describe('token matching', () => {
  const names = (list: string[]) => scanMetadata(list.map((n) => ({ path: `classes/${n}.cls`, content: 'public class X {}' }))).totals.statesDetected;
  it('needs a family for ambiguous codes', () => {
    expect(names(['Intake_IN'])).toEqual([]);
    expect(names(['Intake_IN', 'Intake_GA'])).toEqual(['GA', 'IN']);
    expect(names(['Opt_IN_Helper', 'INTAKE_Service', 'Hospital_Service'])).toEqual([]);
  });
  it.each([['TX', 'CA'], ['NC', 'VA']])('finds a two-state field family with ambiguous codes %s and %s', (a, b) => {
    const report = scanMetadata([a, b].map((code) => ({
      path: `objects/Example__c/fields/${code}_Training_Hours__c.field-meta.xml`,
      content: '<CustomField><type>Number</type></CustomField>'
    })));
    expect(report.totals.statesDetected).toEqual([a, b].sort());
    expect(report.totals.redundantCopies).toBe(1);
  });
  it('does not interpret standalone clinical or business abbreviations in fields as states', () => {
    const fields = ['VA_Benefit', 'NH_Admit', 'CT_Scan', 'MI_History', 'MT_Visit', 'MO_Invoice', 'TX_Plan', 'SD_Calculation'];
    const r = scanMetadata(fields.map((name) => ({
      path: `objects/Example__c/fields/${name}__c.field-meta.xml`,
      content: '<CustomField><type>Text</type></CustomField>'
    })));
    expect(r.totals.statesDetected).toEqual([]);
  });
  it('matches full names and camel case', () => {
    expect(names(['NorthCarolinaSvc', 'GeorgiaSvc'])).toEqual(['GA', 'NC']);
    expect(names(['GAIntake', 'TNIntake'])).toEqual(['GA', 'TN']);
  });
  it('the naming check flags state codes and honours the allow list', () => {
    const files = [{ path: 'classes/EVV_GA_Sync.cls', content: "public class EVV_GA_Sync { String s = 'TN'; }" }, { path: 'classes/Opt_IN_Helper.cls', content: 'public class Opt_IN_Helper {}' }];
    const r = checkNaming(files);
    expect(r.ok).toBe(false);
    expect(r.issues.map((i) => `${i.severity}:${i.where}:${i.token}`)).toEqual(['error:code literal:TN', 'error:name:GA', 'warning:name:IN']);
    expect(checkNaming(files, { allow: ['IN'] }).issues.some((i) => i.token === 'IN')).toBe(false);
  });
});

describe('state tests: country fields and Apex assignments', () => {
  it('ignores country fields and Apex assignments, keeps real state comparisons', async () => {
    const { findStateTests } = await import('../src/core/scan/states');
    const apex = "if (a.BillingCountry == 'CA') x = 1; String s = 'Washington'; if (a.BillingState == 'NY') y = 2; List<Account> l = [SELECT Id FROM Account WHERE BillingState = 'TX'];";
    expect(findStateTests(apex, { code: true }).map((t) => `${t.field}=${t.code}`)).toEqual(['a.BillingState=NY', 'BillingState=TX']);
    expect(findStateTests('AND(BillingCountry = "CA", State__c = "GA")').map((t) => t.code)).toEqual(['GA']);
  });
});
