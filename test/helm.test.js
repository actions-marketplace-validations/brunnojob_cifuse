import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analyze, exportReport} from '../src/engine.js';
import {sourceLocations} from '../src/locations.js';

const scan=(text,options)=>analyze([{name:'chart-ci.log',text}],options);
const helm=report=>report.findings.filter(f=>f.rule==='helm-kubernetes-validation');
const failure='Error: template: shop/templates/deployment.yaml:12:18: executing "shop/templates/deployment.yaml" at <.Values.app.name>: nil pointer evaluating interface {}.name';

test('groups repeated template errors with evidence and the exact template source position',()=>{
  const report=scan([failure,failure.replace(':12:18:',':15:20:'),failure.replaceAll('deployment.yaml','service.yaml')].join('\n'));
  assert.deepEqual(helm(report).map(f=>f.count),[2,1]);
  assert.deepEqual(helm(report)[0].locations.map(l=>l.line),[1,2]);
  assert.deepEqual(report.errorGroups[0].files.map(f=>f.path),['shop/templates/deployment.yaml','shop/templates/service.yaml']);
  assert.deepEqual(sourceLocations(helm(report)[0].evidence,{diagnosticOnly:true}),[{path:'shop/templates/deployment.yaml',line:12,column:18}]);
});

test('classifies lint, render, schema and kubectl validation failures',()=>{
  const report=scan([
    '[ERROR] templates/service.yaml: unable to parse YAML: yaml: line 4: did not find expected key',
    'Error: execution error at (shop/templates/deployment.yaml:8:4): app.name is required',
    'Error: YAML parse error on shop/templates/service.yaml: error converting YAML to JSON: yaml: line 5: did not find expected key',
    'Error: values don\'t meet the specifications of the schema(s) in the following chart(s):',
    'error: error validating "deploy/api.yaml": error validating data: ValidationError(Deployment.spec.replicas): invalid type',
    'error: error parsing deploy/api.yaml: error converting YAML to JSON: yaml: line 3: mapping values are not allowed in this context'
  ].join('\n'),{lang:'pt-BR'});
  assert.equal(helm(report).length,6);
  assert.equal(helm(report)[0].title,'Falha de validação de manifesto Helm / Kubernetes');
  assert.deepEqual(sourceLocations(helm(report)[2].evidence,{diagnosticOnly:true}),[]);
  assert.ok(report.errorGroups[0].files.some(f=>f.path==='deploy/api.yaml'));
});

test('does not misclassify warnings, healthy output, other tool failures or embedded examples',()=>{
  const report=scan([
    '[WARNING] templates/service.yaml: document is empty',
    '==> Linting shop',
    '1 chart(s) linted, 0 chart(s) failed',
    'example: [ERROR] templates/service.yaml: bad',
    '[ERROR] compilation failure',
    'Error: template: foo.go:5: bad',
    'Deployment/api configured (dry run)'
  ].join('\n'));
  assert.equal(helm(report).length,0);
});

test('normalizes GitHub CLI prefixes and redacts sensitive input before evidence and signatures',async()=>{
  const secret='sample-private-value';
  const report=scan('build\thelm\t2026-12-27T00:00:00.0000000Z \x1b[31m'+failure+' TOKEN='+secret+'\x1b[0m');
  assert.equal(helm(report).length,1);
  assert.doesNotMatch(JSON.stringify(report),new RegExp(secret));
  assert.doesNotMatch(JSON.stringify(await exportReport(report)),new RegExp(secret));
});

test('accepts former generic-error baseline when reclassifying a Helm template failure',()=>{
  const old={schemaVersion:1,findings:[{signature:'generic-error:'+failure.replace(/\b\d+\b/g,'#').toLowerCase()}]};
  const report=scan(failure,{baseline:old});
  assert.equal(report.summary.new,0);
  assert.equal(report.summary.resolved,0);
});

test('includes nested Helm lint template locations and groups schema messages separately',()=>{
  const header="Error: values don't meet the specifications of the schema(s) in the following chart(s):";
  const report=scan([
    '[ERROR] templates/: template: shop/templates/dep.yaml:9:3: missing value',
    header,'shop:','- app.name is required',
    header,'shop:','- app.name is required',
    header,'shop:','- app.port: Invalid type. Expected: integer, given: string'
  ].join('\n'));
  const findings=helm(report);
  assert.deepEqual(findings.map(f=>f.count),[1,2,1]);
  assert.match(findings[1].evidence,/app\.name is required/);
  assert.match(findings[2].evidence,/app\.port: Invalid type/);
  assert.deepEqual(sourceLocations(findings[0].evidence,{diagnosticOnly:true}),[{path:'shop/templates/dep.yaml',line:9,column:3}]);
});
