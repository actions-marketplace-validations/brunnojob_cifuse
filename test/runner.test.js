import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analyze} from '../src/engine.js';

const scan = (text, options) => analyze([{name: 'build.log', text}], options);
const rulesOf = text => scan(text).findings.map(f => f.rule);

test('a job that the platform stopped is not an unclassified error', () => {
  for (const line of [
    '2026-12-30T10:00:00.1234567Z ##[error]The operation was canceled.',
    'The hosted runner: GitHub Actions 12 lost communication with the server. Anything in your workflow that terminates the runner process can cause this error.',
    'The self-hosted runner: build-01 lost communication with the server. Verify the machine is running and has a healthy network connection.',
    'The hosted runner encountered an error while running your job. (Error Type: Disconnect).',
    '##[error]The runner has received a shutdown signal. This can happen when the runner service is stopped, or a manually started runner is canceled.',
    '##[error]The job running on runner GitHub Actions 3 has exceeded the maximum execution time of 360 minutes.'
  ]) assert.deepEqual(rulesOf(line), ['runner-stopped'], line);
});

test('primary and secondary API rate limits share a rule', () => {
  for (const line of [
    'HttpError: API rate limit exceeded for installation ID 123.',
    'gh: API rate limit already exceeded for user ID 456. (HTTP 403)',
    '##[error]You have exceeded a secondary rate limit. Please wait a few minutes before you try again.'
  ]) assert.deepEqual(rulesOf(line), ['api-rate-limit'], line);
});

test('a full disk and a slow step keep their rules', () => {
  assert.deepEqual(rulesOf('write error: No space left on device'), ['disk-full']);
  assert.deepEqual(rulesOf("##[error]The action 'Test' has timed out after 10 minutes."), ['timeout']);
});

test('text about runners, cancellation and limits is not a finding', () => {
  assert.deepEqual(rulesOf([
    'INFO retry when the operation was canceled.', 'The operation was canceled by the user, starting again',
    'docs: what to do when The runner has received a shutdown signal', 'API rate limit: 4999 of 5000 left', 'handle API rate limit exceeded'
  ].join('\n')), []);
});

test('the hint fits the way the job ended, in both languages', () => {
  const hint = (text, lang) => scan(text, {lang}).findings[0].hint;
  const lost = 'The hosted runner: GitHub Actions 12 lost communication with the server.';
  const slow = 'The job running on runner GitHub Actions 3 has exceeded the maximum execution time of 360 minutes.';
  assert.match(hint(lost), /lost the machine/);
  assert.match(hint(slow), /timeout-minutes/);
  assert.match(hint('The operation was canceled.'), /concurrency group/);
  assert.match(hint(lost, 'pt-BR'), /perdeu a máquina/);
  assert.match(hint(slow, 'pt-BR'), /limite de tempo/);
});

test('a baseline that holds the line as a generic error still matches', () => {
  const baseline = {schemaVersion: 1, findings: [{signature: 'generic-error:##[error]the operation was canceled.'}]};
  const report = scan('##[error]The operation was canceled.', {baseline});
  assert.deepEqual(report.findings.map(f => [f.rule, f.status]), [['runner-stopped', 'existing']]);
  assert.equal(report.summary.resolved, 0);
});
