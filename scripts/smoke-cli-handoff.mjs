import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const temp = mkdtempSync(join(tmpdir(), 'statespec-handoff-'));
try {
  const dist = join(temp, "tool's clone", 'dist');
  const project = join(temp, "Salesforce project's root");
  const bin = join(temp, 'bin');
  mkdirSync(dist, { recursive: true });
  mkdirSync(bin);
  const cli = join(dist, 'cli.mjs');
  copyFileSync(new URL('../dist/cli.mjs', import.meta.url), cli);
  symlinkSync(process.execPath, join(bin, 'node'));

  const env = { ...process.env, PATH: bin };
  const output = execFileSync(process.execPath, [cli, 'init', project], { cwd: temp, env, encoding: 'utf8' });
  const next = output.match(/^Next: (.+)$/m)?.[1];
  assert.ok(next, output);
  const followUp = spawnSync('/bin/sh', ['-c', next], { cwd: project, env, encoding: 'utf8' });
  assert.equal(followUp.status, 0, `${next}\n${followUp.stdout}${followUp.stderr}`);
  assert.match(followUp.stdout, /2 spec files checked: 0 errors/);
  assert.match(followUp.stdout, /Custom Metadata output/);

  const fixture = fileURLToPath(new URL('../examples/copy-org', import.meta.url));
  const scan = execFileSync(process.execPath, [cli, 'scan', fixture], { cwd: project, env, encoding: 'utf8' });
  const draft = scan.match(/^Write draft specs: (.+)$/m)?.[1];
  assert.ok(draft, scan);
  execFileSync('/bin/sh', ['-c', draft], { cwd: project, env });
  assert.ok(existsSync(join(project, 'draft-specs/draft/states/GA.spec')));
  console.log('CLI init and scan handoffs work with no global statespec.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
