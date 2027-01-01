import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyze} from '../src/engine.js';

const scan = (text, options) => analyze([{name: 'mix.log', text}], options);
const fixture = readFileSync(new URL('./fixtures/elixir-failures.txt', import.meta.url), 'utf8');
const compile = report => report.findings.filter(f => f.rule === 'elixir-compile-error');
const exunit = report => report.findings.filter(f => f.rule === 'test-failure');

test('groups Mix compile errors and ExUnit failures with file and line', () => {
  const report = scan(fixture);
  assert.deepEqual(compile(report).map(f => f.count), [1, 1]);
  assert.match(compile(report)[0].evidence, /^lib\/shop\/cart\.ex:12 CompileError: undefined function discount\/1/);
  assert.match(compile(report)[1].evidence, /^lib\/shop\/order\.ex:7:12 SyntaxError: unexpected token/);
  assert.equal(exunit(report).length, 3);
  assert.match(exunit(report)[0].evidence, /^test\/shop\/cart_test\.exs:12 test adds items \(Shop\.CartTest\): Assertion with == failed/);
  assert.match(exunit(report)[2].evidence, /test\/shop\/order_test\.exs:30 .*ArgumentError\) invalid quantity/);
  const group = report.errorGroups.find(g => g.rule === 'test-failure');
  assert.deepEqual(group.files.map(f => f.path), ['test/shop/cart_test.exs', 'test/shop/order_test.exs']);
});

test('reports missing terminators and localizes the title', () => {
  const report = scan('** (TokenMissingError) lib/shop/cart.ex:30:1: missing terminator: end (for "do" starting at line 1)', {lang: 'pt-BR'});
  assert.equal(compile(report).length, 1);
  assert.equal(compile(report)[0].title, 'Erro de compilação Elixir');
});

test('does not report non-Elixir logs or lookalike text', () => {
  const elixir = report => report.findings.filter(f => f.rule === 'elixir-compile-error' || /\.exs?:/.test(f.evidence));
  assert.equal(elixir(scan('** (CompileError) lib/app.rb:3: wrong language')).length, 0);
  assert.equal(elixir(scan('We saw a ** (CompileError) lib/a.ex:3: quoted in prose')).length, 0);
  assert.equal(elixir(scan('  1) test adds items (CartTest)\n     Some unrelated text\n\nAll good')).length, 0);
  assert.equal(elixir(scan('1) Shop\\Tests\\CartTest::testTotal\n3 tests, 0 failures')).length, 0);
  assert.equal(scan('Compiling 3 files (.ex)\nGenerated shop app\n3 tests, 0 failures').summary.groups, 0);
});

test('ExUnit signatures ignore moved lines', () => {
  const log = n => `  1) test adds (CartTest)\n     test/cart_test.exs:${n}\n     Assertion with == failed\n`;
  assert.equal(scan(log(5)).findings[0].signature, scan(log(50)).findings[0].signature);
});

const modern = readFileSync(new URL('./fixtures/elixir-1.15-failures.txt', import.meta.url), 'utf8');

test('reads Elixir 1.15+ diagnostic blocks and syntax headers', () => {
  const found = compile(scan(modern));
  assert.deepEqual(found.map(f => f.evidence), [
    'lib/shop/cart.ex:8:13 CompileError: undefined variable "discount"',
    'lib/shop/order.ex:7:12 SyntaxError: unexpected token: [REDACTED]',
    'lib/shop/item.ex:30:1 TokenMissingError: missing terminator: end (for "do" starting at line 1)',
    'lib/shop/tax.ex:5:3 MismatchedDelimiterError: unexpected token: [REDACTED]'
  ]);
});

test('reports each 1.15+ header form without a message line', () => {
  for (const kind of [['SyntaxError', 'invalid syntax found on'], ['TokenMissingError', 'token missing on'],
    ['MismatchedDelimiterError', 'mismatched delimiter found on']]) {
    const found = compile(scan(`** (${kind[0]}) ${kind[1]} lib/x.ex:7:12:`));
    assert.equal(found.length, 1);
    assert.match(found[0].evidence, new RegExp(`^lib/x\\.ex:7:12 ${kind[0]}`));
  }
});

test('does not report error blocks from other languages', () => {
  const rust = 'error[E0425]: cannot find value `x`\n --> src/x.rs:12:5\n';
  const ts = 'error: Unexpected token\n  │\n  └─ src/x.rs:12:5\nerror TS2304: Cannot find name\n  └─ src/app.ts:3:1';
  assert.equal(compile(scan(rust)).length, 0);
  assert.equal(compile(scan(ts)).length, 0);
});

test('ExUnit headers and locations must belong to the same Actions step', () => {
  const stamp = '2027-01-01T12:00:00.0000000Z ';
  const header = 'job\tA\t' + stamp + '  1) test adds (CartTest)\n';
  const location = stamp + '     test/cart_test.exs:5';
  assert.equal(exunit(scan(header + 'job\tA\t' + location)).length, 1);
  assert.equal(exunit(scan(header + 'job\tB\t' + location)).length, 0);
});
