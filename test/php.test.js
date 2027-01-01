import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyze, exportReport} from '../src/engine.js';

const scan = (text, options) => analyze([{name: 'php.log', text}], options);
const fixture = readFileSync(new URL('./fixtures/php-failures.txt', import.meta.url), 'utf8');
const php = report => report.findings.filter(f => f.rule.startsWith('php'));

test('groups PHPUnit numbered failures and PHPStan table diagnostics', () => {
  const report = scan(fixture);
  assert.deepEqual(php(report).map(f => [f.rule, f.count]), [
    ['phpunit-failure', 1], ['phpunit-failure', 1], ['phpstan-analysis', 3]
  ]);
  assert.match(php(report)[0].evidence, /tests\/CartTest\.php:41.*CartTest::testTotal/);
  assert.doesNotMatch(php(report)[0].evidence, /vendor/);
  const group = report.errorGroups.find(g => g.rule === 'phpstan-analysis');
  assert.deepEqual(group.files.map(f => f.path), ['src/Cart.php', 'src/Order.php']);
});

test('handles data sets, Windows paths and errors without suppressing unrelated failures', () => {
  const report = scan(['There was 1 error:', '1) Demo\\ExampleTest::testValue with data set "synthetic"',
    'RuntimeException: TOKEN=synthetic-secret', 'C:\\repo\\tests\\ExampleTest.php:19', '',
    'ERROR: unrelated build failure'].join('\n'), {lang:'pt-BR'});
  assert.equal(php(report)[0].title, 'Falha de teste PHPUnit');
  assert.match(php(report)[0].evidence, /C:\/repo\/tests\/ExampleTest\.php:19/);
  assert.doesNotMatch(JSON.stringify(report), /synthetic-secret/);
  assert.ok(report.findings.some(f => f.evidence.includes('unrelated build failure')));
});

test('does not treat PHP mentions or arbitrary numbered rows as diagnostics', () => {
  assert.equal(php(scan('1) Shop\\Tests\\CartTest::testTotal\nUsage instructions\nLine src/Cart.php\n12 a description\nordinary php: text')).length, 0);
  assert.equal(php(scan('PHPUnit tests passed\nOK (2 tests, 2 assertions)')).length, 0);
});

test('PHPStan baseline survives moved diagnostics and safe exports omit messages', async () => {
  const table = n => ' ------ -----\n Line src/Cart.php\n ------ -----\n '+n+' Undefined synthetic method.\n ------ -----';
  const report = scan(table(12));
  assert.equal(php(report).length, 1);
  const moved = scan(table(88), {baseline: {schemaVersion:1, findings: [{signature:php(report)[0].signature}]}});
  assert.equal(moved.summary.new, 0);
  assert.equal(moved.summary.resolved, 0);
  assert.doesNotMatch(JSON.stringify(await exportReport(report)), /Undefined synthetic method/);
});

test('does not carry incomplete PHP blocks across combined CI log streams', () => {
  const lines = [
    ['a', 'There was 1 failure:'],
    ['a', '1) Demo\\CartTest::testTotal'],
    ['a', 'Failed asserting that 1 is 2.'],
    ['b', 'tests/Other.php:10'],
    ['c', ' ------ ----'],
    ['c', ' Line src/Cart.php'],
    ['c', ' ------ ----'],
    ['c', ' 12 Error text'],
    ['d', ' 13 Not a PHPStan diagnostic']
  ].map(([job, text]) => job+'\tstep\t2026-12-28T00:00:00.0000000Z '+text);
  const findings = php(scan(lines.join('\n')));
  assert.equal(findings.length, 2);
  assert.doesNotMatch(findings[0].evidence, /Other.php/);
  assert.equal(findings[1].count, 1);
});
