import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,writeFile,rm,readFile,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {copyMarkdown} from '../src/clipboard.js';

test('clipboard copies shared Markdown without changing stdout or threshold', {skip:process.platform!=='linux'}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cifuse-copy-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const captured=join(dir,'copied.txt'), calls=join(dir,'calls.txt');
  const env={...process.env,PATH:dir,CAPTURE:captured,CALLS:calls};
  delete env.WAYLAND_DISPLAY;
  // Run with fake local clipboard programs, never the real desktop clipboard.
  await writeFile(join(dir,'wl-copy'),'#!/bin/sh\nprintf \'wl-copy\\n\' >> "$CALLS"\nexit 1\n',{mode:0o700});
  await writeFile(join(dir,'xclip'),'#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$CALLS"\nexit 1\n',{mode:0o700});
  await writeFile(join(dir,'xsel'),'#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$CALLS"\n/bin/cat > "$CAPTURE"\n',{mode:0o700});
  const input='src/a.ts(2,1): error TS2322: PrivateType TOKEN=verySecretUnicodeé';
  const run=(...args)=>spawnSync(process.execPath,['bin/cifuse.js','-',...args],{env,input,encoding:'utf8'});
  const plain=run();
  assert.equal(plain.status,0,plain.stderr);
  await assert.rejects(access(captured),{code:'ENOENT'});
  const normal=run('--format','json','--fail-on','findings');
  const copied=run('--format','json','--fail-on','findings','--copy');
  assert.equal(copied.status,normal.status,copied.stderr);
  assert.equal(copied.status,1);
  assert.equal(copied.stdout,normal.stdout);
  assert.equal(copied.stderr,'');
  assert.equal((await readFile(captured,'utf8'))+'\n',plain.stdout);
  assert.doesNotMatch(await readFile(captured,'utf8'),/PrivateType|verySecretUnicode/);
  const personal = 'dev@example.com/src.ts(2,1): error TS2322: incompatible type';
  const redacted = spawnSync(process.execPath, ['bin/cifuse.js', '-', '--redact', '--copy'], {env,input:personal,encoding:'utf8'});
  assert.equal(redacted.status,0,redacted.stderr);
  assert.equal((await readFile(captured,'utf8'))+'\n',redacted.stdout);
  assert.match(redacted.stdout,/REDACTED/);
  assert.doesNotMatch(redacted.stdout,/dev@example\.com/);
  const collapsible=run('--format','markdown','--copy');
  assert.equal(collapsible.status,0,collapsible.stderr);
  assert.match(collapsible.stdout,/<details>/);
  assert.equal((await readFile(captured,'utf8'))+'\n',collapsible.stdout);
  run('--copy');
  const attempts=await readFile(calls,'utf8');
  assert.match(attempts,/-selection clipboard/);
  assert.match(attempts,/--clipboard --input/);
  const ttyEnv={...env};
  delete ttyEnv.CI;
  delete ttyEnv.GITHUB_ACTIONS;
  const tty=spawnSync(process.execPath,['--import','data:text/javascript,'+
    encodeURIComponent("Object.defineProperty(process.stdout,'isTTY',{value:true})"),
    'bin/cifuse.js','-','--local-details','--copy'],{env:ttyEnv,input,encoding:'utf8'});
  assert.equal(tty.status,0,tty.stderr);
  assert.match(tty.stdout,/PrivateType/);
  assert.equal((await readFile(captured,'utf8'))+'\n',plain.stdout);
  assert.doesNotMatch(await readFile(captured,'utf8'),/PrivateType|verySecretUnicode/);

});

test('clipboard utility failure is only a localized stderr notice', {skip:process.platform!=='linux'}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'cifuse-copy-unavailable-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const env={...process.env,PATH:dir};
  const run=(...args)=>spawnSync(process.execPath,['bin/cifuse.js','--demo',...args],{env,encoding:'utf8'});
  const baseline=run('--lang','pt-BR','--fail-on','findings','--format','junit');
  const result=run('--lang','pt-BR','--fail-on','findings','--format','junit','--copy');
  assert.equal(result.status,baseline.status);
  assert.equal(result.status,1);
  assert.equal(result.stdout,baseline.stdout);
  assert.match(result.stderr,/área de transferência/i);
  const english=run('--copy');
  assert.equal(english.status,0);
  assert.match(english.stderr,/clipboard/i);
});

test('clipboard uses bounded argv-only native commands and preserves Unicode input',()=>{
  const body='Português 😀';
  for(const [platform,command,encoding] of [['darwin','pbcopy','utf8'],['win32','clip.exe','utf16le']]){
    let count=0;
    assert.equal(copyMarkdown(body,{platform,run:(name,args,options)=>{
      count++;
      assert.equal(name,command);
      assert.deepEqual(args,[]);
      assert.equal(options.input.toString(encoding),platform==='win32'?'\uFEFF'+body:body);
      assert.deepEqual(options.stdio,['pipe','ignore','ignore']);
      assert.equal(options.timeout,3000);
      assert.notEqual(options.shell,true);
      return {status:0};
    }}),true);
    assert.equal(count,1);
  }
});

test('clipboard tries remaining choices on failure and stops after success',()=>{
  const calls=[];
  const run=(name,args)=>{
    calls.push([name,args]);
    if(name==='wl-copy')return {status:null,error:{code:'ETIMEDOUT'}};
    if(name==='xclip')return {status:0};
    assert.fail('unexpected extra attempt');
  };
  assert.equal(copyMarkdown('report',{platform:'linux',wayland:true,run}),true);
  assert.deepEqual(calls,[['wl-copy',[]],['xclip',['-selection','clipboard']]]);
  assert.equal(copyMarkdown('report',{platform:'linux',wayland:false,run:()=>({status:null,error:{code:'ENOENT'}})}),false);
  assert.equal(copyMarkdown('report',{platform:'freebsd',run:()=>assert.fail('unsupported platform')}),false);
});
