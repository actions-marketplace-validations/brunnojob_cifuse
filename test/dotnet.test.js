import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyze, exportReport} from '../src/engine.js';

const scan = (text, options) => analyze([{name: 'dotnet.log', text}], options);
const dotnet = report => report.findings.filter(finding => finding.rule === 'dotnet-compilation');
const fixture = readFileSync(new URL('./fixtures/dotnet-failures.txt', import.meta.url), 'utf8');
const missingName = "error CS0103: The name 'price' does not exist in the current context";

test('groups C# compiler errors by code and ranks them by frequency', () => {
  const report = scan(fixture);
  const groups = report.errorGroups.filter(group => group.rule === 'dotnet-compilation');
  assert.deepEqual(groups.map(({code, count}) => [code, count]), [['CS0103', 2], ['CS0246', 1]]);
  assert.deepEqual(groups[0].files.map(({path, kind, count}) => [path, kind, count]), [
    ['/home/runner/work/shop/shop/src/Cart.cs', 'source', 1],
    ['/home/runner/work/shop/shop/src/Order.cs', 'source', 1]
  ]);
  assert.equal(dotnet(report)[1].evidence,
    "/home/runner/work/shop/shop/src/Cart.cs:10:17 CS0103: The name 'price' does not exist in the current context");
});

test('reports each failed test with its message and source file', () => {
  const report = scan(fixture);
  assert.deepEqual(report.findings.filter(finding => finding.rule !== 'dotnet-compilation').map(({rule, evidence, count}) => [rule, evidence, count]), [
    ['test-failure', '/home/runner/work/shop/shop/tests/RateTests.cs:14 Tax.Tests.RateTests.AppliesDiscount: Assert.Equal() Failure: Values differ', 1],
    ['test-failure', '/home/runner/work/shop/shop/src/Rates.cs:31 Tax.Tests.RateTests.Rounds(amount: 1.5): System.InvalidOperationException : Rate table is empty', 1]
  ]);
});

test('reads Windows paths, node numbers, target frameworks, CSC and the ##[error] prefix', () => {
  const report = scan([
    `C:\\repo\\My Shop\\Cart.cs(3,5): ${missingName} [C:\\repo\\My Shop\\Shop.csproj::TargetFramework=net8.0]`,
    `     1>src/Order.cs(3,5,3,10): ${missingName} [/repo/Shop.csproj]`,
    `build\tcompile\t2026-12-28T00:00:00.0000000Z ##[error]./src/Tax.cs(3,5): ${missingName} [/repo/Shop.csproj]`,
    "CSC : error CS5001: Program does not contain a static 'Main' method suitable for an entry point [/repo/Shop.csproj]"
  ].join('\n'));
  assert.deepEqual(report.errorGroups.map(({code, files}) => [code, files.map(file => file.path)]), [
    ['CS0103', ['C:/repo/My Shop/Cart.cs', 'src/Order.cs', 'src/Tax.cs']],
    ['CS5001', ['dotnet.log']]
  ]);
  assert.equal(report.summary.groups, 2);
  assert.equal(dotnet(report)[1].evidence, "CS5001: Program does not contain a static 'Main' method suitable for an entry point");
});

test('skips only the errors that the build summary repeats', () => {
  const error = `src/Cart.cs(3,5): ${missingName} [/repo/Shop.csproj]`;
  const failed = ['Build FAILED.', '', error, '    0 Warning(s)', '    1 Error(s)'];
  assert.equal(dotnet(scan([error, ...failed].join('\n')))[0].count, 1);
  assert.equal(dotnet(scan(failed.join('\n')))[0].count, 1);
  assert.equal(dotnet(scan([error, ...failed, error, ...failed].join('\n')))[0].count, 2);
});

test('skips warnings, prose, passed runs and other tools', () => {
  const report = scan([
    'src/Cart.cs(7,13): warning CS0168: The variable is declared but never used [/repo/Shop.csproj]',
    'The guide explains error CS0103: and how to fix src/Cart.cs',
    '  Passed Shop.Tests.CartTests.Total [1 ms]',
    'Passed!  - Failed:     0, Passed:     4, Skipped:     0, Total:     4, Duration: 9 ms - Shop.Tests.dll (net8.0)',
    'Build succeeded.',
    '    0 Error(s)'
  ].join('\n'));
  assert.equal(report.summary.groups, 0);
  assert.equal(scan('Failed to load the cache').findings[0].evidence, 'Failed to load the cache');
  assert.equal(scan("src/a.ts(1,2): error TS2322: broken").findings[0].rule, 'type-error');
});

test('prefers the project source over frames of a library', () => {
  const report = scan([
    '  Failed AddsTax [3 ms]', '  Error Message:', '   Expected total to be 5.', '  Stack Trace:',
    '     at Lib.Execution.Fail(String message) in /_/src/Lib/Execution.cs:line 40',
    '   at Shop.Tests.CartTests.AddsTax() in C:\\repo\\tests\\CartTests.cs:line 9'
  ].join('\n'));
  assert.deepEqual(report.findings.map(finding => finding.evidence), ['C:/repo/tests/CartTests.cs:9 AddsTax: Expected total to be 5.']);
});

test('does not carry a failed test or a build summary across combined CI log streams', () => {
  const report = scan([
    ['a', '  Failed Shop.Tests.CartTests.Total [3 ms]'],
    ['b', '  Error Message:'],
    ['b', '   not from this test'],
    ['c', `src/Cart.cs(3,5): ${missingName} [/repo/Shop.csproj]`],
    ['c', 'Build FAILED.'],
    ['d', `src/Cart.cs(3,5): ${missingName} [/repo/Shop.csproj]`]
  ].map(([job, text]) => `${job}\tstep\t2026-12-28T00:00:00.0000000Z ${text}`).join('\n'));
  assert.doesNotMatch(report.findings[0].evidence, /not from this test/);
  assert.equal(dotnet(report)[0].count, 2);
});

test('baselines ignore moved lines and accept the former test signature', () => {
  const at = (line, column) => `src/Cart.cs(${line},${column}): ${missingName} [/repo/Shop.csproj]`;
  const baseline = {schemaVersion: 1, findings: [{signature: dotnet(scan(at(3, 5)))[0].signature}]};
  const moved = scan(at(40, 9), {baseline});
  assert.deepEqual([moved.summary.new, moved.summary.resolved], [0, 0]);

  const former = {schemaVersion: 1, findings: [{signature: 'test-failure:failed shop.tests.carttests.total [# ms]'}]};
  const upgraded = scan('  Failed Shop.Tests.CartTests.Total [3 ms]\n  Error Message:\n   Expected 5', {baseline: former});
  assert.deepEqual([upgraded.summary.new, upgraded.summary.resolved], [0, 0]);
});

test('Portuguese wording works and exports leave out the message', async () => {
  const report = scan('src/Cart.cs(3,5): error CS0103: TOKEN=sample-secret is unknown [/repo/Shop.csproj]', {lang: 'pt-BR'});
  assert.equal(dotnet(report)[0].title, 'Falha de compilação .NET');
  assert.doesNotMatch(JSON.stringify(report), /sample-secret/);
  assert.doesNotMatch(JSON.stringify(await exportReport(report)), /is unknown/);
});

test('long lines without a match stay fast', () => {
  const started = performance.now();
  scan(['a.cs('.repeat(3200), 'Failed ' + '[1 ms '.repeat(2700), 'src/a.cs(1,2): error CS0001: ' + ' [a'.repeat(5000),
    'Failed x\nError Message:\nm\nat ' + 'x in '.repeat(3200)].join('\n'));
  assert.ok(performance.now() - started < 2000);
});
