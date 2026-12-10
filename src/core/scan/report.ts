import type { ScanReport } from './scan';

/** Plain text report for the terminal. */
export function formatScanReport(r: ScanReport, topFindings = 10): string {
  const t = r.totals;
  const L: string[] = [];
  L.push(`statespec scan · ${t.files} files · ${t.components} components · ${r.states.length} state${r.states.length === 1 ? '' : 's'} (${t.statesDetected.join(', ') || 'none'})`, '');
  L.push(`Coverage  ${t.recognizedFiles} recognized · ${t.ignoredFiles + t.skippedFiles} skipped (${t.ignoredFiles} unsupported, ${t.skippedFiles} unread)`, '');
  if (r.skipped.length) L.push(`Unread metadata: ${r.skipped.slice(0, 3).map((s) => `${s.path} (${s.reason})`).join('; ')}`, '');
  if (!r.score) {
    L.push('No Salesforce metadata recognized. Point scan at a Salesforce DX project or force-app folder.');
    return L.join('\n');
  }
  L.push(`Copy-debt score  ${r.score.value} / 100  (${r.score.band})`);
  const b = r.score.breakdown;
  L.push(`  name coverage ${Math.round(b.nameCoverage * 30)}/30 · duplication ${Math.round(b.duplication * 40)}/40 · state branching ${Math.round(b.stateBranching * 20)}/20 · drift ${Math.round(b.drift * 10)}/10`, '');
  L.push('Totals');
  L.push(`  ${t.stateNamedComponents} components carry a state in the name or label`);
  L.push(`  ${t.flowsStateNamed} of ${t.flows} flows are named for a state, ${t.flowsTestingState} test a state field against a state value`);
  L.push(`  ${t.recordTypesPerState} record types, ${t.validationRulesPerState} validation rules and ${t.fieldsPerState} fields are per state`);
  L.push(`  ${t.copyGroups} copy groups, ${t.redundantCopies} redundant copies, ${t.driftedConstants} constants that differ between copies`, '');
  if (r.copyGroups.length) {
    L.push(`Copy groups (${r.copyGroups.length})`);
    for (const g of r.copyGroups) {
      const sim = g.similarity ? ` · ${Math.round(g.similarity.avg * 100)}% similar · ${g.verdict}` : ` · ${g.verdict}`;
      L.push(`  ${g.id}  ${g.kind} ${g.stem} · ${g.members.length} members${sim}`);
      L.push(`      ${g.members.map((m) => m.name).join(', ')}`);
      const rules = g.constants.filter((c) => !c.stateSelector);
      if (rules.length) {
        L.push('      Values that differ between the copies:');
        for (const c of rules.slice(0, 8)) L.push(`        ${(c.context || c.location).padEnd(26)} ${Object.entries(c.values).map(([k, v]) => `${k} ${v ?? '-'}`).join(' · ')}`);
        if (rules.length > 8) L.push(`        and ${rules.length - 8} more`);
      }
      for (const s of g.structuralDifferences.slice(0, 3)) L.push(`      ${s.member} differs in structure: ${[...s.extra.map((x) => `+ ${x}`), ...s.missing.map((x) => `- ${x}`)].slice(0, 3).join(' ; ')}`);
    }
    L.push('');
  }
  if (r.findings.length) {
    L.push('Top findings');
    r.findings.slice(0, topFindings).forEach((f, i) => L.push(`  ${i + 1}. [${f.severity}] ${f.title}`, `     ${f.detail}`));
    L.push('');
  }
  L.push(`Draft specs  ${r.drafts.states.length} state file${r.drafts.states.length === 1 ? '' : 's'} plus a draft base. Write them with: statespec scan <dir> --draft-dir <dir>`);
  L.push('', r.limits.text);
  for (const i of r.limits.items) L.push(`  - ${i}`);
  L.push(`  The free Salesforce Health Check covers these and asks before changing anything in production: ${r.limits.url}`);
  return L.join('\n');
}
