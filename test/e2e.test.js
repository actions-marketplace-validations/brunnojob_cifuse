import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyze} from '../src/engine.js';

const fixture = readFileSync(new URL('./fixtures/e2e-failures.txt', import.meta.url), 'utf8');
const scan = (text, options) => analyze([{name:'build.log', text}], options);
const e2e = report => report.findings.filter(f => f.rule === 'e2e-failure');

test('groups browser failures and their retry attempts by named spec', () => {
  const report = scan(fixture);
  assert.deepEqual(e2e(report).map(({evidence, count}) => [evidence, count]), [
    ['Playwright tests/cart.spec.ts:7:5 › [chromium] › checkout › submits order: TimeoutError: Waiting for checkout (retries: 2)', 1],
    ['Cypress payment.cy.js › payment › displays confirmation: AssertionError: Timed out retrying after 4000ms: expected receipt to appear (retries: 2)', 1]
  ]);
  assert.deepEqual(report.errorGroups.find(group => group.rule === 'e2e-failure').files.map(f => f.path), ['tests/cart.spec.ts','payment.cy.js']);
  assert.deepEqual(report.findings.filter(f => f.rule !== 'e2e-failure').map(f => f.rule), ['generic-error']);
});

test('different browser projects and spec paths do not merge', () => {
  const line = (project, file) => `1) [${project}] › ${file}:8:5 › checkout ───\nError: expect(locator).toBeVisible() failed\n1 failed`;
  assert.equal(e2e(scan([line('chromium','cart.spec.ts'),line('firefox','cart.spec.ts'),line('chromium','other.spec.ts')].join('\n'))).length,3);
});

test('Playwright failures without a configured project keep their spec and title', () => {
  const report = scan([
    'Running 3 tests using 1 worker',
    '',
    '  1) tests/cart.spec.ts:12:1 › cart › adds an item ─────────────',
    '',
    '    Error: expect(locator).toBeVisible() failed',
    '',
    '    Retry #1 ─────────────',
    '',
    '    Error: expect(locator).toBeVisible() failed',
    '',
    '  2) tests/[slug]/page.spec.ts:8:3 › shows the page ─────────────',
    '',
    '    Error: expect(locator).toBeVisible() failed',
    '',
    '  2 failed',
    '    tests/cart.spec.ts:12:1 › cart › adds an item ─────────────',
    '    tests/[slug]/page.spec.ts:8:3 › shows the page ─────────────',
    '  1 passed (8.2s)'
  ].join('\n'));
  assert.deepEqual(report.findings.map(({rule, evidence, count}) => [rule, evidence, count]), [
    ['e2e-failure', 'Playwright tests/cart.spec.ts:12:1 › cart › adds an item: Error: expect(locator).toBeVisible() failed (retries: 1)', 1],
    ['e2e-failure', 'Playwright tests/[slug]/page.spec.ts:8:3 › shows the page: Error: expect(locator).toBeVisible() failed (retries: 0)', 1]
  ]);
  assert.deepEqual(report.errorGroups.map(group => group.files.map(file => file.path)), [['tests/cart.spec.ts','tests/[slug]/page.spec.ts']]);
});

test('lines without a number or a script position are not Playwright failures', () => {
  const reason = '\nError: expect(received).toBe(expected)\n1 failed';
  for (const header of ['tests/cart.spec.ts:12:1 › adds an item ───', '1) notes.md:12:1 › adds an item ───', '1) tests/cart.spec.ts › adds an item ───'])
    assert.equal(e2e(scan(header + reason)).length, 0, header);
});

test('ordinary exception messages and test progress alone remain outside E2E rule', () => {
  assert.equal(e2e(scan('TimeoutError: service not ready\nAssertionError: unrelated\n[chromium] › cart.spec.ts:3:5 › passed test')).length,0);
  assert.equal(e2e(scan('Running:  cart.cy.js (1 of 1)\n2 passing\n(Results)')).length,0);
});

test('Cypress retries are reset for each spec', () => {
  const report=scan('Running: a.cy.js (1 of 2)\n(Attempt 3 of 3) checkout\n1) checkout:\nAssertionError: bad\n(Results)\nRunning: b.cy.js (2 of 2)\n1) checkout:\nAssertionError: bad\n(Results)');
  assert.match(e2e(report)[0].evidence,/retries: 2/);
  assert.match(e2e(report)[1].evidence,/retries: 0/);
});

test('localized messages and timestamped CI lines use the same grouping', () => {
  const wrapped=fixture.split('\n').map(line=>'browser\tTest\t2026-12-28T11:00:00.0000000Z '+line).join('\n');
  assert.deepEqual(e2e(scan(wrapped)).map(f=>f.signature),e2e(scan(fixture)).map(f=>f.signature));
  assert.equal(e2e(scan(fixture,{lang:'pt-BR'}))[0].title,'Teste de ponta a ponta no navegador falhou');
});

test('numeric title variants, moved source positions and completed Cypress specs', () => {
  const line = (title, row) => `1) [chromium] › cart.spec.ts:${row}:5 › ${title} ───\nTimeoutError: timeout\n1 failed`;
  const first = scan(line('checkout 1', 7));
  const moved = scan(line('checkout 1', 70), {baseline: first});
  assert.equal(moved.summary.new,0);
  assert.equal(e2e(scan([line('checkout 1',7),line('checkout 2',7)].join('\n'))).length,2);
  assert.equal(e2e(scan('Running: a.cy.js (1 of 1)\n(Results)\n1) unrelated\nAssertionError: not Cypress')).length,0);
});

test('Cypress attaches only an unambiguous retry name to a suite title', () => {
  const run = (attempts, title = 'cart', child = 'submits') => e2e(scan([
    'Running: a.cy.js (1 of 1)', ...attempts, '1) ' + title, child + ':',
    'AssertionError: failed', '(Results)'
  ].join('\n')))[0].evidence;
  assert.match(run(['(Attempt 2 of 2) cart › submits']), /retries: 1/);
  assert.match(run(['(Attempt 2 of 2) submits', '(Attempt 3 of 3) cart › submits']), /retries: 0/);
  assert.match(run(['(Attempt 3 of 3) unrelated']), /retries: 0/);
});

test('Cypress retry suffixes preserve overlapping literal title separators', () => {
  const run = attempts => e2e(scan([
    'Running: a.cy.js (1 of 1)', ...attempts, '1) cart ›', 'submits:',
    'AssertionError: failed', '(Results)'
  ].join('\n')))[0].evidence;
  assert.match(run(['(Attempt 2 of 2) submits']), /cart › › submits: .*retries: 1/);
  assert.match(run(['(Attempt 2 of 2) submits', '(Attempt 3 of 3) › submits']), /retries: 0/);
  assert.match(run(['(Attempt 2 of 2) cart › › submits']), /retries: 1/);
});
