import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyze, exportReport} from '../src/engine.js';
import {filterReport} from '../src/tools.js';

const scan = (text, options) => analyze([{name: 'install.log', text}], options);
const fixture = readFileSync(new URL('./fixtures/package-manager-failures.txt', import.meta.url), 'utf8');

test('detects npm, pnpm and Yarn install and lockfile failures with codes', () => {
  const report = scan(fixture);
  assert.deepEqual(report.errorGroups.map(({rule, code, count}) => [rule, code, count]), [
    ['dependency-conflict', 'ERESOLVE', 2],
    ['lockfile-drift', null, 2],
    ['lockfile-drift', 'ERR_PNPM_OUTDATED_LOCKFILE', 1],
    ['lockfile-drift', 'ERR_PNPM_NO_LOCKFILE', 1],
    ['dependency-conflict', 'ERR_PNPM_PEER_DEP_ISSUES', 1],
    ['lockfile-drift', 'YN0028', 1]
  ]);
  assert.equal(report.summary.signals, 8);
});

test('provides package-manager-specific hints in English and PT-BR while keeping fallback hints', () => {
  const cases = [
    ['npm error code ERESOLVE', 'dependency-conflict', /package-lock\.json.*npm install/, /package-lock\.json.*npm install/],
    ['npm error `npm ci` can only install packages when your package.json and package-lock.json are in sync.', 'lockfile-drift', /npm install.*package-lock\.json.*npm ci/, /npm install.*package-lock\.json.*npm ci/],
    [' ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with "frozen-lockfile" because pnpm-lock.yaml is not up to date', 'lockfile-drift', /pnpm install.*pnpm-lock\.yaml/, /pnpm install.*pnpm-lock\.yaml/],
    [' ERR_PNPM_NO_LOCKFILE  Cannot install with "frozen-lockfile" because pnpm-lock.yaml is absent', 'lockfile-drift', /pnpm install.*pnpm-lock\.yaml/, /pnpm install.*pnpm-lock\.yaml/],
    [' ERR_PNPM_PEER_DEP_ISSUES  Unmet peer dependencies', 'dependency-conflict', /pnpm.*pnpm-lock\.yaml/, /pnpm.*pnpm-lock\.yaml/],
    ['➤ YN0028: │ The lockfile would have been modified by this install, which is explicitly forbidden.', 'lockfile-drift', /yarn install.*yarn\.lock/, /yarn install.*yarn\.lock/],
    ['error Your lockfile needs to be updated, but yarn was run with `--frozen-lockfile`.', 'lockfile-drift', /yarn install.*yarn\.lock/, /yarn install.*yarn\.lock/],
    ['ERROR: ResolutionImpossible: for help visit https://pip.pypa.io', 'dependency-conflict', /project package manager/, /gerenciador do projeto/]
  ];

  for (const [line, rule, enHint, ptHint] of cases) {
    const en = scan(line);
    assert.equal(en.findings.length, 1, line);
    assert.equal(en.findings[0].rule, rule, line);
    assert.match(en.findings[0].hint, enHint, line);

    const pt = scan(line, {lang: 'pt-BR'});
    assert.match(pt.findings[0].hint, ptHint, line);
  }
});

test('assigns Yarn YN0028, npm and pnpm install errors to the Node tool filter', () => {
  const report = scan([
    '➤ YN0028: │ The lockfile would have been modified by this install, which is explicitly forbidden.',
    ' ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with "frozen-lockfile"',
    'npm error code ERESOLVE',
    'ERROR: ResolutionImpossible: conflicting python constraints'
  ].join('\n'));
  const nodeOnly = filterReport(report, {only: new Set(['node'])});
  assert.deepEqual(nodeOnly.errorGroups.map(group => group.code), ['YN0028', 'ERR_PNPM_OUTDATED_LOCKFILE', 'ERESOLVE']);
  const pythonOnly = filterReport(report, {only: new Set(['python'])});
  assert.deepEqual(pythonOnly.errorGroups.map(group => group.rule), ['dependency-conflict']);
  assert.equal(pythonOnly.findings[0].evidence, 'ERROR: ResolutionImpossible: conflicting python constraints');
});

test('handles plain YN0028, ANSI colors, ##[error], GitHub columns, redaction and safe export', async () => {
  const report = scan([
    'install\tInstall deps\t2026-12-30T00:00:00.0000000Z \x1b[31m➤\x1b[39m YN0028: │ The lockfile would have been modified (TOKEN=sample-secret)',
    '##[error]YN0028: The lockfile would have been modified by this install.'
  ].join('\n'));
  assert.equal(report.errorGroups.length, 1);
  assert.equal(report.errorGroups[0].code, 'YN0028');
  assert.equal(report.summary.signals, 2);
  assert.doesNotMatch(JSON.stringify(report), /sample-secret/);
  const exported = JSON.stringify(await exportReport(report));
  assert.doesNotMatch(exported, /would have been modified/);
});

test('skips passing installs, other Yarn codes and prose mentioning lockfile error codes', () => {
  const report = scan([
    'added 128 packages, and audited 129 packages in 4s',
    'Done in 2.41s.',
    '➤ YN0000: · Yarn 4.5.0',
    '➤ YN0000: ┌ Resolution step',
    "➤ YN0002: │ shop-web@workspace:. doesn't provide react (p12345), requested by ui-kit",
    '➤ YN0007: │ esbuild@npm:0.24.0 must be built because it never has been before',
    '➤ YN0000: · Done in 1s 820ms',
    'The troubleshooting guide explains YN0028: immutable installs in CI.',
    'Docs mention ERR_PNPM_NO_LOCKFILE and ERR_PNPM_PEER_DEP_ISSUES as common codes.',
    'Note: Your lockfile needs to be updated, but yarn was run with --frozen-lockfile.'
  ].join('\n'));
  assert.equal(report.summary.groups, 0);
});

test('suppresses Yarn Berry closing summary only after YN0028 in the same run and keeps legacy baselines', () => {
  const yarnRun = [
    '➤ YN0000: · Yarn 4.5.0',
    '➤ YN0028: │ The lockfile would have been modified by this install, which is explicitly forbidden.',
    '➤ YN0000: · Failed with errors in 1s 260ms'
  ].join('\n');
  const report = scan(yarnRun);
  assert.deepEqual(report.findings.map(f => f.rule), ['lockfile-drift']);

  // Older baselines recorded only the closing "Failed with errors" footer as a test-failure.
  const legacy = {schemaVersion: 1, findings: [{signature: 'test-failure:➤ yn0000: · failed with errors in # #'}]};
  const upgraded = scan(yarnRun, {baseline: legacy});
  assert.deepEqual([upgraded.summary.new, upgraded.summary.resolved], [0, 0]);

  // A later Yarn failure without YN0028 is still reported, as is a different CI stream.
  const secondRun = scan([
    yarnRun,
    '➤ YN0000: · Yarn 4.5.0',
    '➤ YN0000: · Failed with errors in 2s 100ms'
  ].join('\n'));
  assert.equal(secondRun.findings.length, 2);

  const crossStream = scan([
    'job-a\tinstall\t2026-12-30T00:00:00.0000000Z ➤ YN0028: │ The lockfile would have been modified by this install.',
    'job-b\tinstall\t2026-12-30T00:00:00.0000000Z ➤ YN0000: · Failed with errors in 1s 260ms'
  ].join('\n'));
  assert.equal(crossStream.findings.length, 2);
});

test('long non-matching lines stay fast', () => {
  const started = performance.now();
  scan([
    '➤ YN0028: ' + ' '.repeat(15000),
    'Your lockfile needs to be updated, ' + 'a'.repeat(15000),
    'npm ci ' + 'x'.repeat(15000),
    'ERR_PNPM_PEER_DEP_ISSUES_' + 'A'.repeat(15000)
  ].join('\n'));
  assert.ok(performance.now() - started < 2000);
});
