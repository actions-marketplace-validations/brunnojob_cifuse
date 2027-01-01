import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyze,exportReport,markdown} from '../src/engine.js';
import {sourceLocations} from '../src/locations.js';
import {enrich} from '../src/context.js';
const scan=(text,options)=>analyze([{name:'gradle.log',text}],options);
const fixture=readFileSync(new URL('./fixtures/gradle-kotlin.txt',import.meta.url),'utf8');
const gradle=r=>r.findings.filter(f=>f.rule==='kotlin-compilation');

test('groups real-shaped Kotlin compiler rows and task failures across Gradle subprojects',()=>{
  const report=scan(fixture);
  const findings=gradle(report);
  assert.equal(report.errorGroups.length,1);
  assert.equal(findings.length,3);
  assert.equal(findings[0].count,3);
  assert.deepEqual(report.errorGroups[0].files.map(f=>[f.kind,f.path,f.count]),[
    ['source','/home/runner/work/demo/shared/src/main/kotlin/cart/Cart.kt',2],
    ['log','gradle.log',2],
    ['source','app/src/main/kotlin/CartView.kt',1]
  ]);
  assert.match(findings[0].evidence,/12:7 Unresolved reference 'quantity'/);
  assert.deepEqual(findings[0].locations.map(l=>l.line),[2,3,6]);
});
test('extracts modern and older Kotlin file positions with spaces and Windows drives',()=>{
  const text=[
    'e: file:///C:/work/My%20Project/src/Main.kt:12:34 Unresolved reference: x',
    'e: src/old name.kts: (4, 6): Unexpected tokens',
    'e: C:\\checkout\\Foo.kt:9:2: Type mismatch',
    'ordinary/file.ts:2:5: error TS2322'
  ].join('\n');
  const expected=[
    {path:'C:/work/My Project/src/Main.kt',line:12,column:34},
    {path:'src/old name.kts',line:4,column:6},
    {path:'C:/checkout/Foo.kt',line:9,column:2},
    {path:'ordinary/file.ts',line:2,column:5}
  ];
  assert.deepEqual(sourceLocations(text,{relativeOnly:false}),expected);
  assert.deepEqual(sourceLocations(text),[expected[1],expected[3]]);
});
test('warnings, other Gradle tasks, success, and malformed coordinates are not Kotlin failures',()=>{
  const log=[
    'w: file:///checkout/src/A.kt:1:2 This is a warning',
    '> Task :test FAILED',
    '> Task :app:compileKotlin UP-TO-DATE',
    '> Task :app:compileKotlin',
    'e: src/x.kt:0:1 Invalid position',
    'e: src/x.kt:999999999999999999999:1 Invalid position',
    'e: https://example.org/src/x.kt:2:3 not a local source',
    'BUILD SUCCESSFUL in 4s'
  ].join('\n');
  assert.equal(gradle(scan(log)).length,0);
});
test('Kotlin grouping stays stable across files and moved lines',()=>{
  const first=scan('e: src/part1.kt:12:7 Type mismatch');
  const second=scan('e: src/part1.kt:24:9 Type mismatch\ne: src/part2.kt:12:7 Type mismatch',{baseline:first});
  assert.equal(gradle(second).length,1);
  assert.equal(second.summary.new,0);
  assert.equal(second.summary.unchanged,1);
  assert.equal(second.summary.resolved,0);
});
test('Portuguese rendering and export privacy preserve file and explicit location metadata',async()=>{
  const report=enrich(scan('e: src/Main.kt:2:4 Unresolved reference secretValue',{lang:'pt-BR'}),{'src/Main.kt':'fun main() {}\nval x = missing\n'});
  assert.equal(gradle(report)[0].title,'Falha de compilação Gradle / Kotlin');
  assert.deepEqual(gradle(report)[0].codeLocations.map(({path,line,column,verified})=>({path,line,column,verified})),[
    {path:'src/Main.kt',line:2,column:4,verified:true}
  ]);
  const shared=await exportReport(report);
  assert.doesNotMatch(JSON.stringify(shared),/secretValue/);
  assert.match(markdown(shared),/Falha de compilação Gradle \/ Kotlin/);
});

test('wrapped GitHub CLI and colored Kotlin diagnostics keep source positions and current signatures',()=>{
  const line='e: src/My File.kt:12:7 Type mismatch';
  const direct=scan(line);
  const wrapped=scan('build\tkotlin\t2026-12-27T00:00:00.0000000Z \x1b[31m'+line+'\x1b[0m');
  assert.equal(gradle(wrapped)[0].signature,gradle(direct)[0].signature);
  assert.deepEqual(wrapped.errorGroups,direct.errorGroups);
  const withSource=enrich(wrapped,{'src/My File.kt':Array(12).fill('// synthetic').join('\n')});
  assert.deepEqual(gradle(withSource)[0].codeLocations.map(({path,line,column,verified})=>({path,line,column,verified})),[
    {path:'src/My File.kt',line:12,column:7,verified:true}
  ]);
});
test('recognizes positive Kotlin task variants without misclassifying test/Java/noncompile tasks',()=>{
  const positives=['> Task :compileKotlin FAILED','> Task :app:compileDebugKotlin FAILED','> Task :lib:compileKotlinJvm FAILED','> Task :lib:compileTestKotlin FAILED'];
  assert.equal(gradle(scan(positives.join('\n'))).length,4);
  assert.equal(gradle(scan(['> Task :app:testKotlin FAILED','> Task :app:compileJava FAILED','> Task :app:compileKotlin UP-TO-DATE','> Task :app:compileKotlin FAILED in prose'].join('\n'))).length,0);
});
test('malformed URI/coordinates are not recognized, decoded credential-like paths are masked',()=>{
  const lines=['e: file:///work/a%2Fb.kt:2:3 broken','e: file:///work/a%5Cb.kt:2:3 broken','e: file:///work/a%00b.kt:2:3 broken','e: file:///work/a%ZZ.kt:2:3 broken','e: file://remote/work/a.kt:2:3 broken','e: src/a.kt:1:0 broken','e: src/a.kt:1:2'];
  assert.equal(gradle(scan(lines.join('\n'))).length,0);
  const token='ghp_'+'a'.repeat(36);
  const report=scan('e: file:///work/%67'+token.slice(1)+'/a.kt:1:2 broken');
  assert.equal(gradle(report).length,1);
  assert.doesNotMatch(JSON.stringify(report),new RegExp(token));
  assert.match(report.errorGroups[0].files[0].path,/\[REDACTED\]/);
});
test('source extraction maintains ordering around Kotlin and omits duplicate partial paths',()=>{
  const text=['src/before.ts:1:2','e: file:///work/My%20File.kt:3:4 Type mismatch','e: src/relative file.kt: (5, 6): Other error','src/after.ts:7:8'].join('\n');
  assert.deepEqual(sourceLocations(text,{relativeOnly:false}).map(x=>[x.path,x.line,x.column]),[
    ['src/before.ts',1,2],['/work/My File.kt',3,4],['src/relative file.kt',5,6],['src/after.ts',7,8]
  ]);
});
test('previous generic/missing-module baselines remain comparable when a specific Kotlin rule takes precedence',async()=>{
  const line="e: src/Main.kt:2:4 Error: Cannot find module 'foo'";
  const older={schemaVersion:1,findings:[{signature:"missing-module:e: src/main.kt:#:# error: cannot find module 'foo'"}]};
  const current=scan(line,{baseline:older});
  assert.equal(gradle(current).length,1);
  assert.equal(current.summary.new,0);
  assert.equal(current.summary.resolved,0);
  const shared=await exportReport(current,older);
  assert.equal(shared.summary.unchanged,1);
});

test('extracts Maven and Gradle root causes with compact evidence',()=>{
  const fixture=readFileSync(new URL('./fixtures/gradle-maven-failures.txt',import.meta.url),'utf8');
  const report=scan(fixture);
  const findings=report.findings.filter(f=>f.rule==='jvm-build');
  assert.deepEqual(findings.map(f=>f.evidence),[
    'FAILURE: Build failed with an exception.',
    'Could not resolve all dependencies for configuration \':app:compileClasspath\'.',
    'Caused by: java.lang.UnsupportedClassVersionError: com/example/App has been compiled by a more recent version of the Java Runtime (class file version 61.0), this version of the Java Runtime only recognizes class file versions up to 55.0',
    'BUILD FAILED in 12s'
  ]);
  assert.ok(findings.every(f=>f.evidence.length<=1200));
  assert.match(findings[1].hint,/dependency|dependência/);
  assert.match(findings[2].hint,/JDK/);
  assert.equal(findings[2].title,'Maven / Gradle build failure');
  assert.ok(findings.every(f=>f.rule!=='test-failure'));
});

test('keeps Maven COMPILATION ERROR blocks and ignores successful or unrelated JVM output',()=>{
  const compilation=scan('[ERROR] COMPILATION ERROR :\n[ERROR] /src/App.java:[3,5] cannot find symbol').findings;
  assert.deepEqual(compilation.map(f=>f.rule),['maven-compilation']);
  const clean=scan('> Task :app:compileJava\n> Task :app:test\nBUILD SUCCESSFUL in 4s\nFAILURE: Build failed with an exception.\n* Try:\nRun with --stacktrace').findings;
  assert.deepEqual(clean.map(f=>[f.rule,f.evidence]),[['jvm-build','FAILURE: Build failed with an exception.']]);
});
