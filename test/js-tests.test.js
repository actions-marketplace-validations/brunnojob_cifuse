import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyze} from '../src/engine.js';

const scan = (text, options) => analyze([{name: 'js.log', text}], options);
const fixture = readFileSync(new URL('./fixtures/js-test-failures.txt', import.meta.url), 'utf8');
const js = report => report.findings.filter(f => f.rule === 'js-test-failure');

test('groups Vitest and Jest failures by test, with file, line and assertion', () => {
  const report = scan(fixture);
  // The same test reported by both runners is one group counted twice.
  assert.deepEqual(js(report).map(f => f.count), [2, 1, 1]);
  assert.match(js(report)[0].evidence, /src\/cart\.test\.ts:12 .*cart > adds items: AssertionError: expected 3 to be 2/);
  assert.match(js(report)[1].evidence, /src\/cart\.test\.ts:20 .*cart > removes items/);
  assert.match(js(report)[2].evidence, /src\/broken\.test\.ts/);
  // No separate findings for the FAIL / Expected / Received restatements.
  assert.equal(report.findings.filter(f => /^(Expected|Received):/.test(f.evidence)).length, 0);
});

test('keeps a more specific diagnosis below a suite failure visible', () => {
  const report = scan(fixture);
  assert.ok(report.findings.some(f => f.rule === 'missing-module'));
});

test('does not treat mentions of FAIL or passing runs as failures', () => {
  assert.equal(js(scan('FAIL is a word\nTest Suites: 1 passed, 1 total\nTests: 3 passed')).length, 0);
  assert.equal(js(scan('PASS src/cart.test.ts\n  ● Console\n    log output')).length, 0);
});

test('localizes the rule title and hint', () => {
  const report = scan(fixture, {lang: 'pt-BR'});
  assert.equal(js(report)[0].title, 'Falha de teste Vitest / Jest');
});

test('a passing suite, a run summary and an unrelated FAIL each end the failure block', () => {
  const start = 'FAIL a.test.ts\n  ● handles requests\n    Error: broken';
  for (const end of ['PASS b.test.ts', 'Test Suites: 1 failed, 1 total', 'FAIL deployment stage']) {
    const findings = scan(start + '\n' + end + '\n  ● a status update').findings;
    assert.equal(js({findings}).length, 1, end);
    assert.ok(!findings.some(f => f.evidence === 'Error: broken'), end);
    if (end.startsWith('FAIL')) assert.ok(findings.some(f => f.evidence === end));
  }
});

test('numbered tests keep distinct identities and prose cannot provide a stack frame', () => {
  const input = name => 'FAIL a.test.ts > ' + name + '\nAssertionError: wrong\nSee notes.ts:8:1';
  const groups = js(scan([input('case 1'), input('case 2'), input('case 1')].join('\n')));
  assert.deepEqual(groups.map(f => f.count), [2, 1]);
  assert.ok(groups.every(f => !f.evidence.includes('notes.ts')));
});

// Output of Vitest 5.1 and Jest 30.5 with two projects.
const vitestProjects = ` FAIL  |web| web/cart.test.js > adds a coupon
AssertionError: expected 2 to be 3 // Object.is equality

- Expected
+ Received

- 3
+ 2

 ❯ web/cart.test.js:2:45

 FAIL  |api| api/user.test.js > user > loads
AssertionError: expected { a: 1 } to deeply equal { a: 2 }

 ❯ api/user.test.js:3:62`;
const jestProjects = `FAIL api api/__tests__/user.js
  ● user › loads

    expect(received).toEqual(expected) // deep equality

      at Object.toEqual (api/__tests__/user.js:1:33)

FAIL web web/cart.test.js
  ● adds a coupon

    expect(received).toBe(expected) // Object.is equality

    Expected: 3
    Received: 2

      at Object.toBe (web/cart.test.js:1:39)

Test Suites: 2 failed, 2 total
Tests:       2 failed, 2 total`;

test('reads the test file after a Vitest or Jest project name', () => {
  const evidence = text => {
    const {findings} = scan(text);
    assert.deepEqual(findings.map(f => f.rule), ['js-test-failure', 'js-test-failure']);
    return findings.map(f => f.evidence);
  };
  assert.deepEqual(evidence(vitestProjects), [
    'web/cart.test.js:2 web/cart.test.js > adds a coupon: AssertionError: expected 2 to be 3 // Object.is equality',
    'api/user.test.js:3 api/user.test.js > user > loads: AssertionError: expected { a: 1 } to deeply equal { a: 2 }'
  ]);
  assert.deepEqual(evidence(jestProjects), [
    'api/__tests__/user.js:1 api/__tests__/user.js > user > loads: expect(received).toEqual(expected) // deep equality',
    'web/cart.test.js:1 web/cart.test.js > adds a coupon: expect(received).toBe(expected) // Object.is equality Expected: 3 Received: 2'
  ]);
  // A project name does not change the signature, also when it has spaces.
  const signatures = text => js(scan(text)).map(f => f.signature);
  for (const name of ['', 'web ', '|web (chromium)| ', 'web app '])
    assert.deepEqual(signatures(`FAIL ${name}web/cart.test.js > adds a coupon\nAssertionError: wrong`),
      ['js-test-failure:["web/cart.test.js","adds a coupon"]'], name);
});

test('a path or a file outside __tests__ is not a project or a test file', () => {
  for (const line of ['FAIL src/setup.ts a.test.ts > case', 'FAIL api src/user.js', 'FAIL api my__tests__/user.js'])
    assert.equal(js(scan(line + '\n  ● loads\n    Error: broken')).length, 0, line);
  // The first file is the one that failed, also when the test is named after another.
  assert.match(js(scan('FAIL a.test.ts > reads b.test.ts > case\nAssertionError: wrong'))[0].evidence, /^a\.test\.ts > reads b/);
});

test('prefers a Windows test frame over a preceding helper frame', () => {
  const report = scan([
    'FAIL src/cart.test.ts > adds a coupon',
    'AssertionError: wrong',
    '    at check (C:\\repo\\src\\helper.ts:4:2)',
    '    at run (C:\\repo\\src\\cart.test.ts:12:3)',
  ].join('\n'));
  assert.match(js(report)[0].evidence, /cart\.test\.ts:12 /);
});
