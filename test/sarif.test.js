import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {analyze, sarif} from '../src/engine.js';

const log = [
  'src/a.ts(9,1): error TS2322: Type PrivateType',
  'unrelated output',
  'src/a.ts(2,1): error TS2322: Type OtherPrivateType',
  'unrelated output',
  'src/b.ts(4,1): error TS2322: Type ThirdPrivateType',
  'fatal: TOKEN=neverDisplayThis'
].join('\n');
const run = (input, ...args) => spawnSync(process.execPath, ['bin/cifuse.js', '-', '--format', 'sarif', ...args], {input, encoding: 'utf8'});
const only = document => { assert.equal(document.runs.length, 1); return document.runs[0]; };
const target = ({physicalLocation: {artifactLocation, region}}) => [artifactLocation.uri, region?.startLine];

test('SARIF maps each error group and file to a result with its source line', () => {
  const result = run(log);
  assert.equal(result.status, 0, result.stderr);
  const document = JSON.parse(result.stdout);
  assert.equal(document.version, '2.1.0');
  const {tool, results, invocations} = only(document);
  assert.equal(tool.driver.name, 'CIFuse');
  assert.deepEqual(results.map(r => [r.ruleId, ...r.locations.map(target)]), [
    ['type-error', ['src/a.ts', 2]],
    ['type-error', ['src/b.ts', 4]],
    ['generic-error', ['stdin', 6]]
  ]);
  for (const r of results) {
    assert.equal(tool.driver.rules[r.ruleIndex].id, r.ruleId);
    assert.equal(r.level, 'error');
    assert.match(r.partialFingerprints['cifuseSignature/v1'], /^sha256:[a-f0-9]{64}$/);
  }
  assert.match(results[0].message.text, /^TS2322 · Static type or compiler diagnostic \(×2\)\. /);
  assert.deepEqual(results[0].relatedLocations.map(target), [['src/a.ts', 9], ['stdin', 1]]);
  assert.equal(results[2].relatedLocations, undefined);
  assert.equal(invocations[0].toolExecutionNotifications, undefined);
  assert.doesNotMatch(result.stdout, /PrivateType|neverDisplayThis/);
});

test('SARIF respects --top, the language and the threshold', () => {
  const result = run(log, '--top', '1', '--lang', 'pt-BR', '--fail-on', 'findings');
  assert.equal(result.status, 1, result.stderr);
  const {language, results, invocations, tool} = only(JSON.parse(result.stdout));
  assert.equal(language, 'pt-BR');
  assert.equal(results.length, 2);
  assert.equal(tool.driver.rules.length, 1);
  assert.equal(invocations[0].toolExecutionNotifications[0].message.text, '+1 grupo oculto');
});

test('SARIF of a log without failures has no results', () => {
  const result = run('all good');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(only(JSON.parse(result.stdout)).results, []);
});

test('SARIF writes file names as valid URIs', () => {
  for (const [name, uri] of [
    ['logs/build 1#a%.log', 'logs/build%201%23a%25.log'],
    ['/tmp/build.log', 'file:///tmp/build.log'],
    ['C:\\logs\\my build.log', 'file:///C:/logs/my%20build.log'],
    ['bad\ud800\n.log', 'bad%EF%BF%BD%0A.log']
  ]) {
    const [result] = only(sarif(analyze([{name, text: 'fatal: broken'}]))).results;
    assert.deepEqual(result.locations.map(target), [[uri, 1]]);
  }
});
