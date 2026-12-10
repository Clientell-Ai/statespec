import { describe, expect, it } from 'vitest';
import { XMLParser } from 'fast-xml-parser';
import { diffSpecs, planSpec } from '../src/core/index';
import { build, config, specs, stateFile } from './helpers';

const plan = (state: string, asOf?: string) => planSpec(specs(), `states/${state}.spec`, { ...config(), asOf });

describe('plan output', () => {
  it('AZ: a plan that fits the engine and blocks on two pending values', () => {
    const r = plan('AZ');
    expect(r.blocked).toBe(true);
    expect(r.files).toEqual([]);
    expect(r.text).toMatchInlineSnapshot(`
      "Arizona · ALTCS Attendant Care · 24 rules (17 defaults, 7 set here)
      Custom Metadata output (when unblocked)
        +  1  state record            State__mdt.AZ
        + 24  rule records            State_Program_Rule__mdt.AZ_ALTCS_*
        + 24  test cases              data-driven, one per rule
        EVV route: open(aggregator: AHCCCS)
      Manual steps (not generated)
        Set up named credentials as needed: EVV_AHCCCS_AZ (set secrets by hand).
        Add AZ to the State global value set; also assign the new value to record types (manual step) on objects that use them.
        Create public group Care_Team_AZ.
        Set up sharing rules for State__c = AZ on Caregiver_Application__c, Visit__c, Authorization__c.
      Differs from nearest state (PA)
        evv     PA  payer_split(ffs: Sandata, managed_care: HHAeXchange)
                AZ  open(aggregator: AHCCCS)
      Blocked  2 rules pending: billing.rate (finance), caregiver.training_hours (compliance)
               Owners to notify. Deploy waits until both are set."
    `);
  });

  it('LA: a rule the base does not have fails with the engine change next step', () => {
    const r = plan('LA');
    expect(r.ok).toBe(false);
    expect(r.text).toMatchInlineSnapshot(`
      "LA.spec:11:54  evv = state_vendor(LaSRS, alternates_allowed: yes, attestation: required)
                                                                        ^^^^^^^^^^^
        EvvModel.state_vendor has no field "attestation".
        This is a new kind of rule. A state file cannot add it.

        Next    open an engine change "evv.attestation" (owner: integrations)
        Graph (configured engineMap): 2 engine parts: EVV_Visit_Sync, Provider_Onboarding
                0 states set it today"
    `);
  });

  it('GA: writes an adopted, dated EVV requirement and the provider deadlines', () => {
    const r = plan('GA');
    expect(r.blocked).toBe(false);
    expect(r.watching).toEqual([]);
    const evv = r.files.find((f) => f.path.includes('State_Program_Rule.GA_SFC_evv_f20260901'))!;
    expect(evv.content).toContain('<value xsi:type="xsd:date">2026-09-01</value>');
    expect(evv.content).toContain('{&quot;kind&quot;:&quot;required&quot;,&quot;existing_and_change_of_ownership_by&quot;:&quot;2027-09-01&quot;,&quot;new_applications_from&quot;:&quot;2027-03-31&quot;}');
    expect(evv.content).toContain('GA-DCH-EDWP-PSS-2026-10-01-1417.2.15.3');
    expect(r.programs[0]).toMatchObject({ ruleCount: 24, recordCount: 24, defaults: 19, setHere: 5 });
    const paths = r.files.map((f) => f.path);
    expect(paths).toContain('objects/State__mdt/State__mdt.object-meta.xml');
    expect(paths).toContain('objects/State_Program_Rule__mdt/fields/Value__c.field-meta.xml');
    expect(paths).toContain('customMetadata/State.GA.md-meta.xml');
    expect(paths.filter((p) => p.startsWith('customMetadata/State_Program_Rule.GA_SFC_'))).toHaveLength(24);
    expect(paths.filter((p) => p.startsWith('customMetadata/State_Rule_Test.GA_SFC_'))).toHaveLength(24);
  });

  it('reports actual output counts and puts record type assignments in manual setup', () => {
    const r = plan('GA');
    const records = r.files.filter((f) => f.path.startsWith('customMetadata/'));
    const definitions = r.files.filter((f) => f.path.startsWith('objects/'));
    expect(r.files).toHaveLength(records.length + definitions.length);
    expect(r.text).toContain(`Output: ${records.length} Custom Metadata records and ${definitions.length} type/field definition files.`);
    expect(r.text).toContain('Manual steps (not generated)\n  Add GA to the State global value set; also assign the new value to record types (manual step)');
    expect(r.text).not.toContain('0 new flows');
  });

  it('every generated file is well-formed XML and every developer name is valid', () => {
    const r = plan('GA');
    const parser = new XMLParser({ ignoreAttributes: false });
    for (const f of r.files) {
      if (f.path.endsWith('.xml')) expect(() => parser.parse(f.content, true), f.path).not.toThrow();
      const m = f.path.match(/\.([A-Za-z0-9_]+)\.md-meta\.xml$/);
      if (m) { expect(m[1].length).toBeLessThanOrEqual(40); expect(m[1]).toMatch(/^[A-Za-z][A-Za-z0-9]*(_[A-Za-z0-9]+)*$/); }
    }
    const rate = r.files.find((f) => f.path.includes('State_Program_Rule.GA_SFC_billing_rate'))!;
    expect(rate.content).toContain('<value xsi:type="xsd:string">{&quot;payer&quot;:&quot;medicaid_ffs&quot;}</value>');
    expect(rate.content).toContain('<value xsi:type="xsd:date">2026-01-01</value>');
    expect(rate.content).toContain('<value xsi:type="xsd:string">110.39</value>');
  });

  it('a pending value that starts later does not block, one that is in force does', () => {
    const files = specs({ 'states/ZZ.spec': stateFile(build({ evv: [
      'evv = open(aggregator: Sandata) until 2026-08-31',
      'source doc("EXAMPLE-EVV-POLICY") watch doc("EXAMPLE-PROPOSAL") owner integrations',
      'evv = pending from 2026-09-01 owner integrations'
    ] })) });
    const early = planSpec(files, 'states/ZZ.spec', { ...config(), asOf: '2026-06-30' });
    expect(early.blocked).toBe(false);
    expect(early.text).toContain('Later    1 pending value start after 2026-06-30: evv (integrations) from 2026-09-01');
    expect(early.text).toContain('Watching  1 proposed change, not blocking');
    const late = planSpec(files, 'states/ZZ.spec', { ...config(), asOf: '2026-12-10' });
    expect(late.blocked).toBe(true);
    expect(planSpec(files, 'states/ZZ.spec', config()).blocked).toBe(true);
  });
});

describe('diff', () => {
  it('lists only the rule lines that differ', () => {
    const d = diffSpecs(specs(), 'states/AZ.spec', 'states/PA.spec');
    expect(d.ok).toBe(true);
    expect(d.programs[0].rules.map((r) => r.rule)).toEqual(['caregiver.training_hours', 'evv', 'billing.rate[payer: mco("Plan A")]']);
  });
});
