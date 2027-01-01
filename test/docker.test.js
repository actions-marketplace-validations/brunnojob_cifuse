import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyze,exportReport,markdown,terminalReport} from '../src/engine.js';
const scan=(text,options)=>analyze([{name:'build.log',text}],options);
const docker=report=>report.findings.filter(f=>f.rule==='docker-build');
const fixture=readFileSync(new URL('./fixtures/docker-failures.txt',import.meta.url),'utf8');
test('interleaved BuildKit steps retain the matching instruction and explicit exit code',()=>{
  const result=scan(fixture);
  const findings=docker(result);
  assert.equal(findings.length,2);
  assert.match(findings[0].evidence,/\[runtime 2\/3\] COPY dist \/app/);
  assert.doesNotMatch(findings[0].evidence,/npm ci|exit code/);
  assert.match(findings[1].evidence,/\[builder 3\/4\] RUN npm ci.*exit code: 1/);
  assert.deepEqual(findings.map(f=>f.locations[0].line),[6,7]);
});
test('legacy Docker step failure retains instruction and non-zero code',()=>{
  const findings=docker(scan("Step 4/6 : RUN npm run build\n ---> Running in 123abc\nThe command '/bin/sh -c npm run build' returned a non-zero code: 2"));
  assert.equal(findings.length,1);
  assert.match(findings[0].evidence,/Step 4\/6 : RUN npm run build.*non-zero code: 2/);
});
test('TTY stage error and explicit final wrapper are recognized, without inventing an exit code',()=>{
  const findings=docker(scan(' => ERROR [stage-0 2/3] ADD app /app 0.0s\nERROR: failed to solve: failed to compute cache key'));
  assert.equal(findings.length,2);
  assert.match(findings[0].evidence,/\[stage-0 2\/3\] ADD app \/app/);
  assert.doesNotMatch(findings[0].evidence,/exit code/);
});
test('healthy progress and unrelated failures are not reclassified',()=>{
  const log='#7 [builder 3/4] RUN npm ci\n#7 DONE 0.2s\n#8 pulling fs layer\n#9 ERROR: unrelated error\nStep 5/7 : COPY ok /app\nSuccessfully built abc\nCOPY failed: unrelated text';
  assert.equal(docker(scan(log)).length,0);
});
test('Docker command stays private in exported reports and local output retains evidence',async()=>{
  const report=scan('#9 [build 2/2] RUN printf TOKEN=sample-secret\n#9 ERROR: process "printf TOKEN=sample-secret" did not complete successfully: exit code: 1',{lang:'pt-BR'});
  assert.equal(docker(report)[0].title,'Falha na construção Docker');
  assert.doesNotMatch(JSON.stringify(report),/sample-secret/);
  const shared=await exportReport(report);
  assert.doesNotMatch(JSON.stringify(shared),/printf|sample-secret/);
  assert.doesNotMatch(markdown(shared),/printf/);
  assert.match(terminalReport(report,shared),/\[build 2\/2\] RUN printf/);
});

test('plain stage identity and exit codes remain distinct; wrappers keep explicit code',()=>{
  const report=scan([
    '#1 [stage-0 2/3] RUN false','#1 ERROR: process "false" did not complete successfully: exit code: 1',
    '#2 [stage-1 2/3] RUN false','#2 ERROR: process "false" did not complete successfully: exit code: 1',
    '#3 [stage-1 2/3] RUN false','#3 ERROR: process "false" did not complete successfully: exit code: 2',
    'ERROR: failed to solve: process "false" did not complete successfully: exit code: 2'
  ].join('\n'));
  assert.equal(docker(report).length,4);
  assert.deepEqual(report.errorGroups.map(g=>[g.code,g.count]),[['Docker exit 1',2],['Docker exit 2',2]]);
});
test('step state is per source and completed IDs cannot attribute later errors',()=>{
  const report=analyze([
    {name:'a.log',text:'#2 [builder 2/3] RUN false\n#2 DONE 0.2s\n#2 ERROR: unrelated error\n#3 [runtime 2/2] COPY d /d'},
    {name:'b.log',text:'#3 ERROR: unrelated error'}
  ]);
  assert.equal(docker(report).length,0);
});
test('legacy COPY/ADD failures and stale shell stage do not invent an exit code',()=>{
  const report=scan('Step 2/4 : COPY missing /app\nCOPY failed: file not found in build context\nStep 3/4 : ADD missing /app\nADD failed: file not found\nStep 4/4 : COPY other /app\nThe command \'false\' returned a non-zero code: 7');
  assert.deepEqual(docker(report).map(f=>f.evidence),[
    'Step 2/4 : COPY missing /app — COPY failed: file not found in build context',
    'Step 3/4 : ADD missing /app — ADD failed: file not found',
    "The command 'false' returned a non-zero code: 7"
  ]);
});
test('GitHub columns and ANSI colors preserve diagnostic grouping',()=>{
  const wrapped=fixture.trimEnd().split('\n').map(line=>'build\tdocker\t2026-12-27T00:00:00.0000000Z \x1b[31m'+line+'\x1b[0m').join('\n');
  assert.deepEqual(docker(scan(wrapped)).map(f=>f.signature),docker(scan(fixture)).map(f=>f.signature));
});
test('previous test-failure baselines match the new Docker classification',async()=>{
  const line='ERROR: failed to solve: process "false" did not complete successfully: exit code: 1';
  const baseline={schemaVersion:1,findings:[{signature:'test-failure:error: failed to solve: process "false" did not complete successfully: exit code: #'}]};
  const report=scan(line,{baseline});
  assert.equal(report.summary.new,0);
  assert.equal(report.summary.resolved,0);
  const shared=await exportReport(report,baseline);
  assert.equal(shared.summary.unchanged,1);
});
test('unrelated numbered or step messages retain the normal diagnostics',()=>{
  const report=scan('Step 1/2 : Error: Cannot find module x\n#3 DONE but Error: ENOSPC');
  assert.deepEqual(report.findings.map(f=>f.rule),['missing-module','disk-full']);
});

test('GitHub CLI boundaries isolate Docker state across steps, jobs and unwrapped text',()=>{
  const gh=(job,step,line)=>job+'\t'+step+'\t2026-12-27T00:00:00.0000000Z '+line;
  const start=gh('build','docker build','#3 [builder 1/2] RUN false');
  for(const error of [gh('build','other step','#3 ERROR: unrelated error'),gh('other job','docker build','#3 ERROR: unrelated error'),'#3 ERROR: unrelated error']){
    assert.equal(docker(scan(start+'\n'+error)).length,0);
  }
  assert.equal(docker(scan('#3 [builder 1/2] RUN false\n'+gh('build','docker build','#3 ERROR: unrelated error'))).length,0);
  const same=scan([start,gh('build','docker build','#4 [runtime 2/3] COPY dist /app'),gh('build','docker build','#3 ERROR: command failed: exit code: 1')].join('\n'));
  assert.equal(docker(same).length,1);
  assert.match(docker(same)[0].evidence,/\[builder 1\/2\] RUN false/);
});
test('TTY wrapper retains a single exact recent RUN stage and its exit code',()=>{
  const header=' => ERROR [stage-0 3/3] RUN npm ci 0.3s';
  const wrapper='ERROR: failed to solve: process "/bin/sh -c npm ci" did not complete successfully: exit code: 1';
  const report=scan([header,'------',' > [stage-0 3/3] RUN npm ci:', '------',wrapper].join('\n'));
  assert.match(docker(report)[1].evidence,/^\[stage-0 3\/3\] RUN npm ci — ERROR:.*exit code: 1$/);
  for(const text of [
    [header,' => ERROR [stage-1 2/2] RUN npm ci 0.2s',wrapper].join('\n'),
    [header,'[+] Building 0.1s',wrapper].join('\n'),
    [header,...Array(101).fill('noise'),wrapper].join('\n'),
    [header,wrapper.replace('npm ci','npm install')].join('\n')
  ]) assert.match(docker(scan(text)).at(-1).evidence,/^ERROR: failed to solve:/);
});
test('explicit new-build markers and final wrappers discard stale numbered step state',()=>{
  for(const boundary of ['#0 building with "default" instance','[+] Building 0.1s','ERROR: failed to solve: another failure']){
    const report=scan('#3 [builder 1/2] RUN false\n'+boundary+'\n#3 ERROR: unrelated error');
    assert.equal(docker(report).some(f=>f.evidence.includes('[builder 1/2]')),false);
  }
});
test('legacy wrapper only attributes a RUN stage when its shell command matches',()=>{
  const report=scan("Step 1/2 : RUN echo first\nThe command '/bin/sh -c echo second' returned a non-zero code: 1");
  assert.equal(docker(report)[0].evidence,"The command '/bin/sh -c echo second' returned a non-zero code: 1");
});

test('matches Docker build failures, COPY context errors, OOM exits and disk exhaustion with useful hints',()=>{
  const fixture=readFileSync(new URL('./fixtures/docker-build-failures.txt',import.meta.url),'utf8');
  const report=scan(fixture);
  const findings=docker(report);
  assert.equal(findings.length,3);
  assert.match(findings[0].evidence,/failed to solve: failed to compute cache key/);
  assert.match(findings[0].hint,/BuildKit/);
  assert.match(findings[1].evidence,/^COPY failed: file not found in build context/);
  assert.match(findings[1].hint,/\.dockerignore/);
  assert.deepEqual(report.errorGroups.find(g=>g.code==='Docker exit 137').files.length,1);
  assert.match(findings[2].hint,/out of memory/);
  assert.ok(report.findings.some(f=>f.rule==='disk-full'&&/no space left on device/.test(f.evidence)));
  assert.equal(scan('#7 [builder 1/2] RUN echo ok\n#7 DONE 0.2s\nSuccessfully built abc\nStep 4/4 : COPY app /app\nSuccessfully tagged demo:latest').summary.groups,0);
});
