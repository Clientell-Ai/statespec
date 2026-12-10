import { describe, expect, it } from 'vitest';
import { checkSpecs, formatDiagnostic, parseSpec } from '../src/core/index';
import { build, config, specs, src, stateFile } from './helpers';

const base = specs().find((f) => f.path === 'base/home_care.spec')!;
function check(lines: string[], extraBase?: string) {
  const files = [extraBase ? { path: base.path, content: extraBase } : base, { path: 'states/ZZ.spec', content: stateFile(lines) }];
  return checkSpecs(files, config());
}
const codes = (r: ReturnType<typeof check>) => r.diagnostics.map((d) => d.code);

describe('parser errors', () => {
  it('reports file:line:col with a caret line', () => {
    const src = 'state ZZ "Test" extends base.home_care\n\nprogram T "Test"\n  evv = open(aggregator Sandata)\n';
    const r = parseSpec(src, 'states/ZZ.spec');
    expect(r.diagnostics).toHaveLength(1);
    const d = r.diagnostics[0];
    expect([d.line, d.col]).toEqual([4, 25]);
    expect(formatDiagnostic(d)).toBe([
      'ZZ.spec:4:25  evv = open(aggregator Sandata)',
      '                                    ^^^^^^^',
      '  Expected ")", found "Sandata".'
    ].join('\n'));
  });

  it('keeps going after an error and finds the next one', () => {
    const r = parseSpec('spec b version x\nrule a.b : Int\ntype T = a |\n', 'b.spec');
    expect(r.diagnostics.map((d) => d.line)).toEqual([1, 3, 4]);
  });

  it('rejects assignments outside a program, bad dates and unterminated strings', () => {
    expect(parseSpec('state ZZ "T" extends b\nx.y = 1\n').diagnostics[0].code).toBe('outside-program');
    expect(parseSpec('state ZZ "T" extends b\nprogram P "p"\n  x = 1 from 2026-1-1\n').diagnostics[0].code).toBe('bad-date');
    expect(parseSpec('state ZZ "T" extends b\nprogram P "p\n').diagnostics[0].code).toBe('unterminated-string');
  });

  it('parses the whole base language', () => {
    const r = parseSpec(base.content, base.path);
    expect(r.diagnostics).toEqual([]);
    expect(r.ast.rules).toHaveLength(24);
    expect(r.ast.rules.find((x) => x.path === 'billing.rate')).toMatchObject({ dated: true, keyed: ['payer', 'tier'], per: 'billing.unit' });
  });
});

describe('type errors', () => {
  it('accepts a complete state', () => { expect(check(build()).diagnostics).toEqual([]); });

  it('unknown rule is a new kind of rule', () => {
    const r = check(build({}, ['billing.bonus = 5']));
    expect(codes(r)).toEqual(['unknown-rule']);
    expect(r.diagnostics[0].details.join('\n')).toContain('open an engine change "billing.bonus"');
  });

  it('wrong type: a quoted rate', () => {
    const r = check(build({ rate: src('billing.rate[payer: medicaid_ffs] = "110" per day') }));
    expect(r.diagnostics[0]).toMatchObject({ code: 'wrong-type', message: 'billing.rate expects Money, got Text.' });
  });

  it('unknown vendor', () => {
    const r = check(build({ evv: src('evv = state_vendor(Netsmart, alternates_allowed: yes)') }));
    expect(r.diagnostics[0].message).toBe('"Netsmart" is not a Vendor.');
    expect(r.diagnostics[0].details[0]).toContain('Allowed: Sandata');
  });

  it('unknown constructor field is a new kind of rule, with engine parts from the map', () => {
    const r = check(build({ evv: src('evv = state_vendor(LaSRS, alternates_allowed: yes, attestation: required)') }));
    const d = r.diagnostics[0];
    expect(d.message).toBe('EvvModel.state_vendor has no field "attestation".');
    expect(d.details.join('\n')).toContain('Graph (configured engineMap): 2 engine parts: EVV_Visit_Sync, Provider_Onboarding');
  });

  it('a set value needs a source', () => {
    const r = check(build({ relations: ['caregiver.paid_relations = {parent}'] }));
    expect(codes(r)).toEqual(['missing-source']);
  });

  it('source modes distinguish explicit scalars, sets, defaults and pending values', () => {
    const files = [base, { path: 'states/ZZ.spec', content: stateFile(build({}, ['caregiver.training_hours = 12', 'caregiver.max_weekly_hours = pending'])) }];
    expect(checkSpecs(files).ok).toBe(true);
    expect(checkSpecs(files, { requireSource: 'all' }).diagnostics.map((d) => d.message)).toEqual(['caregiver.training_hours has a value but no source.']);
    const baseline = checkSpecs([base, { ...files[1], content: stateFile(build()) }], { requireSource: 'all' });
    expect(baseline.ok).toBe(true);
    expect(baseline.states[0].programs[0].rules.find((r) => r.path === 'caregiver.training_hours')?.entries[0]).toMatchObject({ source: null, sourceDoc: null });
    const unsourcedSet = [base, { ...files[1], content: stateFile(build({ relations: ['caregiver.paid_relations = {parent}'] })) }];
    expect(checkSpecs(unsourcedSet, { requireSource: 'none' }).ok).toBe(true);
  });

  it('sets are written out in full', () => {
    const r = check(build({ relations: src('caregiver.paid_relations = all - {spouse}') }));
    expect(r.diagnostics[0]).toMatchObject({ code: 'all-not-allowed' });
    expect(r.diagnostics[0].message).toContain('There is no "everyone except"');
  });

  it('a state cannot extend a state', () => {
    const files = [base, { path: 'states/GA.spec', content: stateFile(build(), 'GA') }, { path: 'states/ZZ.spec', content: stateFile(build(), 'ZZ').replace('base.home_care', 'GA') }];
    const r = checkSpecs(files, config());
    expect(r.diagnostics.map((d) => d.code)).toEqual(['extends-state']);
    expect(r.diagnostics[0].details[0]).toContain('never another state');
  });

  it('a missing rule with no default is named', () => {
    const r = check(build({ rate: null }));
    expect(r.diagnostics[0]).toMatchObject({ code: 'missing-rule' });
    expect(r.diagnostics[0].message).toContain('"billing.rate"');
  });

  it('floors need ">=" and plain rules refuse it', () => {
    expect(codes(check(build({ share: src('billing.caregiver_share = 60%') })))).toContain('needs-floor');
    expect(codes(check(build({}, ['caregiver.min_age >= 18'])))).toContain('not-floor');
  });

  it('per must match the unit', () => {
    const r = check(build({ rate: src('billing.rate[payer: medicaid_ffs] = 10.5 per visit') }));
    expect(r.diagnostics[0]).toMatchObject({ code: 'wrong-unit' });
  });
});

const SRC = '    source doc("T")';

describe('pending, dates and keys', () => {
  it('pending values are listed with their owners and do not fail the check', () => {
    const r = check(build({ evv: ['evv = pending owner integrations'] }));
    expect(r.diagnostics).toEqual([]);
    expect(r.pending).toMatchObject([{ rule: 'evv', owner: 'integrations', from: null }]);
  });

  it('overlap and gap in dated rules are errors', () => {
    const evv = (a: string, b: string) => build({ evv: ['evv = not_required(reason: live_in) ' + a, SRC, 'evv = open(aggregator: Sandata) ' + b, SRC] });
    expect(codes(check(evv('until 2026-08-31', 'from 2026-09-01')))).toEqual([]);
    expect(codes(check(evv('until 2026-09-05', 'from 2026-09-01')))).toEqual(['range-overlap']);
    expect(codes(check(evv('until 2026-08-31', 'from 2026-09-10')))).toEqual(['range-gap']);
  });

  it('keys must exist and match their type', () => {
    expect(codes(check(build({ rate: src('billing.rate[region: x] = 10 per day') })))).toContain('unknown-key');
    expect(codes(check(build({ rate: src('billing.rate[tier: yes] = 10 per day') })))).toContain('wrong-type');
    expect(codes(check(build({ rate: src('billing.rate[payer: mco("Plan A")] = 10 per day') })))).toEqual([]);
  });

  it('dates only on dated rules', () => {
    expect(codes(check(build({}, ['caregiver.min_age = 18 from 2026-01-01'])))).toContain('not-dated');
  });
});

describe('value length', () => {
  it('errors when a stored value is longer than the Long Text Area limit', () => {
    const withNote = base.content + '\nrule billing.note : Text owner finance default "x"\n';
    const long = 'a'.repeat(32800);
    const r = check(build({}, [`billing.note = "${long}"`, 'source doc("note-doc")']), withNote);
    expect(codes(r)).toContain('value-too-long');
    expect(codes(check(build({}, ['billing.note = "short"', 'source doc("note-doc")']), withNote))).not.toContain('value-too-long');
  });
});
