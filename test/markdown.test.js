import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {analyze, markdown} from '../src/engine.js';

const log = [
  'src/a.ts(9,1): error TS2322: Type PrivateType',
  'src/b.ts(4,1): error TS2322: Type OtherPrivateType',
  'Error: connect ECONNREFUSED host'
].join('\n');
const run = (input, args, env = {}) => spawnSync(process.execPath, ['bin/cifuse.js', '-', ...args], {input, env: {...process.env, ...env}, encoding: 'utf8'});
const count = (text, pattern) => (text.match(pattern) ?? []).length;

test('--format markdown keeps group headings visible and collapses their evidence', () => {
  const result = run(log, ['--format', 'markdown']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes([
    '## TS2322 · Static type or compiler diagnostic (2)',
    '',
    '<details>',
    '<summary>Evidence in 2 files</summary>',
    '',
    '### Source file: src/a.ts (1)',
    ''
  ].join('\n')));
  assert.ok(result.stdout.includes([
    '## ECONNREFUSED · Network or name resolution failure (1)',
    '',
    '<details>',
    '<summary>Evidence in 1 file</summary>',
    ''
  ].join('\n')));
  assert.equal(count(result.stdout, /^<details>\n<summary>[^<\n]+<\/summary>\n\n/gm), 2);
  assert.equal(count(result.stdout, /\n\n<\/details>\n/g), 2);
  assert.doesNotMatch(result.stdout, /PrivateType/);
});

test('--format markdown writes PT-BR summaries', () => {
  const {stdout} = run(log, ['--format', 'markdown', '--lang', 'pt-BR']);
  assert.match(stdout, /^<summary>Evidências em 2 arquivos<\/summary>$/m);
  assert.match(stdout, /^<summary>Evidências em 1 arquivo<\/summary>$/m);
});

test('--format markdown collapses observed test outcomes', () => {
  const pytest = 'tests/test_a.py::test_one PASSED\ntests/test_a.py::test_two FAILED\n';
  assert.match(run(pytest, ['--format', 'markdown']).stdout,
    /## Observed test outcomes\n\n<details>\n<summary>2 tests<\/summary>\n\n- [^\n]+\n- [^\n]+\n\n<\/details>\n\nReruns/);
  assert.match(run(pytest, ['--format', 'markdown', '--lang', 'pt-BR']).stdout, /^<summary>2 testes<\/summary>$/m);
});

test('the default report and a clean log have no collapsible blocks', () => {
  assert.doesNotMatch(run(log, []).stdout, /<\/?details>/);
  assert.doesNotMatch(run('all good\n', ['--format', 'markdown']).stdout, /<\/?details>/);
});

test('--summary uses the same collapsible report with --format markdown', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cifuse-markdown-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const summary = join(dir, 'summary.md');
  const result = run(log, ['--format', 'markdown', '--summary'], {GITHUB_STEP_SUMMARY: summary});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(summary, 'utf8') + '\n', result.stdout);
});

test('log content cannot close a collapsible block', () => {
  const report = analyze([{name: '</details><b>.log', text: 'ENOSPC'}]);
  const output = markdown(report, {collapsible: true});
  assert.equal(count(output, /<\/details>/g), 1);
  assert.doesNotMatch(output, /<b>/);
});
