import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyze, exportReport, markdown, terminalReport} from '../src/engine.js';

const scan = (text, options) => analyze([{name: 'gradle.log', text}], options);
const kotlin = report => report.findings.filter(f => f.rule === 'kotlin-compilation');
const fixture = readFileSync(new URL('./fixtures/kotlin-failures.txt', import.meta.url), 'utf8');

test('groups Gradle compileKotlin FAILED tasks and e: file:/// errors with locations', () => {
  const report = scan(fixture);
  const findings = kotlin(report);
  const group = report.errorGroups.find(g => g.rule === 'kotlin-compilation');
  assert.ok(group);
  // 3 compiler errors + 2 compileKotlin FAILED task lines (UP-TO-DATE, warning, :app:test excluded)
  assert.equal(group.count, 5);
  assert.equal(findings.some(f => /missingHelper/.test(f.evidence) && f.count === 2), true);
  assert.equal(findings.some(f => /Type mismatch/.test(f.evidence) && f.count === 1), true);
  assert.equal(findings.some(f => /unused/.test(f.evidence)), false);
  assert.equal(findings.some(f => /UP-TO-DATE/.test(f.evidence)), false);
  assert.equal(findings.some(f => /:app:test FAILED/.test(f.evidence)), false);
  const paths = group.files.filter(f => f.kind === 'source').map(f => f.path).sort();
  assert.deepEqual(paths, [
    '/workspace/app/src/main/kotlin/Main.kt',
    '/workspace/app/src/main/kotlin/Service.kt',
    '/workspace/worker/src/test/kotlin/WorkerTest.kt'
  ]);
});

test('aggregates duplicate compiler errors across subprojects and ignores moved line numbers', () => {
  const log = [
    '> Task :app:compileKotlin',
    'e: file:///workspace/shared/Model.kt:10:3 Unresolved reference: foo',
    '> Task :core:compileKotlin',
    'e: file:///workspace/shared/Model.kt:10:3 Unresolved reference: foo',
    'e: file:///workspace/core/Other.kt:99:1 Unresolved reference: foo'
  ].join('\n');
  const report = scan(log);
  const findings = kotlin(report);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].count, 3);

  const baseline = {schemaVersion: 1, findings: [{signature: findings[0].signature}]};
  const moved = scan('e: file:///workspace/shared/Model.kt:50:12 Unresolved reference: foo', {baseline});
  assert.equal(moved.summary.new, 0);
  assert.equal(moved.summary.resolved, 0);
});

test('supports legacy (line, col) format, Windows file URLs, GitHub columns, and ##[error] prefix', () => {
  const log = [
    'build\tgradle\t2026-12-27T00:00:00.0000000Z ##[error]e: file:///C:/repo/app/Main.kt:15:4 Unresolved reference: bar',
    'build\tgradle\t2026-12-27T00:00:00.0000000Z e: /repo/core/Util.kt: (7, 2): Unresolved reference: bar',
    'build\tgradle\t2026-12-27T00:00:00.0000000Z > Task :compileKotlin FAILED'
  ].join('\n');
  const report = scan(log);
  const findings = kotlin(report);
  assert.equal(findings.length, 2);
  const compiler = findings.find(f => /Unresolved reference: bar/.test(f.evidence));
  assert.equal(compiler.count, 2);
  const group = report.errorGroups.find(g => g.rule === 'kotlin-compilation');
  assert.deepEqual(
    group.files.filter(f => f.kind === 'source').map(f => f.path).sort(),
    ['/repo/core/Util.kt', 'C:/repo/app/Main.kt']
  );
});

test('negative cases: warnings, successful tasks, non-Kotlin failures, and prose are not Kotlin errors', () => {
  const log = [
    '> Task :compileKotlin',
    '> Task :compileKotlin UP-TO-DATE',
    '> Task :compileKotlin FROM-CACHE',
    '> Task :compileKotlin NO-SOURCE',
    '> Task :app:test FAILED',
    'w: file:///workspace/app/Main.kt:5:1 Unchecked cast: Any to String',
    'i: file:///workspace/app/Main.kt:6:1 Some compiler info',
    'e: ',
    'Note: example mentions e: file:///foo.kt:1:1 inline'
  ].join('\n');
  assert.equal(kotlin(scan(log)).length, 0);
});

test('Portuguese wording works and exported reports strip raw evidence and secrets', async () => {
  const log = [
    '> Task :app:compileKotlin FAILED',
    'e: file:///workspace/app/Secret.kt:4:2 Unresolved reference: TOKEN=sample-secret'
  ].join('\n');
  const report = scan(log, {lang: 'pt-BR'});
  const findings = kotlin(report);
  assert.equal(findings[0].title, 'Falha de compilação Gradle / Kotlin');
  assert.doesNotMatch(JSON.stringify(report), /sample-secret/);
  const shared = await exportReport(report);
  assert.doesNotMatch(JSON.stringify(shared), /sample-secret|Unresolved reference/);
  assert.doesNotMatch(markdown(shared), /sample-secret|Unresolved reference/);
  assert.match(terminalReport(report, shared), /Secret\.kt:4:2/);

  const baseline = {
    schemaVersion: 1,
    findings: [{signature: 'generic-error:##[error]e: file:///workspace/app/main.kt:#:# unresolved reference: baz'}]
  };
  const aliased = scan('##[error]e: file:///workspace/app/Main.kt:12:5 Unresolved reference: baz', {baseline});
  assert.equal(aliased.summary.new, 0);
  assert.equal(aliased.summary.resolved, 0);
});
