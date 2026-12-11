import {errorCode, rules} from './rules.js';
import {sourceLocations} from './locations.js';
export const MAX_BYTES = 5 * 1024 * 1024;
const bytes = value => new TextEncoder().encode(value).length;
export function redact(value) {
  return String(value)
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b/g, '[REDACTED]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+\/-]+/gi, '$1[REDACTED]')
    .replace(/\b((?:[A-Z_]*(?:TOKEN|PASSWORD|SECRET|API_KEY)[A-Z_]*)\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/g, '$1[REDACTED]@')
    .replace(/([?&](?:token|key|secret|password)=)[^&\s]+/gi, '$1[REDACTED]');
}
function clean(line) {
  return redact(line).replace(/^\d{4}-\d\d-\d\d[T ][\d:.]+Z?\s*/, '').trim();
}
export function signature(ruleId, line) {
  return ruleId + ':' + clean(line).replace(/\b\d+(?:\.\d+)?(?:ms|s|m)?\b/g, '#').replace(/\s+/g, ' ').toLowerCase();
}

function reportedFile(line, nextLine, rule) {
  const options = {relativeOnly: false, diagnosticOnly: true};
  const source = sourceLocations(line, options)[0];
  if (source) return source.path;
  if (/^(?:##\[error\]\s*)?error\[E\d{4}\]:/i.test(line)) {
    const span = /^-->\s+(.+)$/.exec(clean(nextLine ?? ''));
    return span ? sourceLocations(span[1], options)[0]?.path : undefined;
  }
  if (rule === 'test-failure') {
    const testFile = /^FAIL(?:ED)?\s+([\w@.\/\\-]+\.[A-Za-z][\w]*)(?=\s|$)/i.exec(line)?.[1];
    return testFile?.replaceAll('\\', '/').replace(/^\.\//, '');
  }
}

function recordError(errorGroups, finding, code, sourcePath, logFile, logLine, locationIndex) {
  const key = code ?? finding.rule;
  let group = errorGroups.get(key);
  if (!group) {
    group = {code, rule: finding.rule, title: finding.title, count: 0, files: new Map()};
    errorGroups.set(key, group);
  }

  const path = sourcePath ?? logFile;
  const kind = sourcePath ? 'source' : 'log';
  const fileKey = kind + ':' + path;
  let file = group.files.get(fileKey);
  if (!file) {
    file = {path, kind, count: 0, findings: new Map()};
    group.files.set(fileKey, file);
  }

  let entry = file.findings.get(finding.signature);
  if (!entry) {
    entry = {signature: finding.signature, count: 0, firstLocation: {file: logFile, line: logLine}, locationIndexes: []};
    file.findings.set(finding.signature, entry);
  }

  group.count++;
  file.count++;
  entry.count++;
  if (locationIndex !== undefined) entry.locationIndexes.push(locationIndex);
}

export function analyze(sources, {lang='en', baseline}={}) {
  if (!Array.isArray(sources) || sources.some(s=>typeof s.name!=='string'||typeof s.text!=='string')) throw new TypeError('Expected an array of {name, text} logs');
  if (sources.length>100 || sources.reduce((sum,s)=>sum+bytes(s.text)+bytes(s.name),0)>MAX_BYTES) throw new RangeError('Log limit: 100 files / 5 MiB total');
  const locale=lang==='pt-BR'?1:0, groups=new Map(), errorGroups=new Map(); let lines=0;
  for (const source of sources) {
    const logFile = redact(source.name);
    const all=source.text.split(/\r?\n/); lines+=all.length;
    for (let i=0;i<all.length;i++) {
      const line=clean(all[i]);
      let rule=rules.find(r=>r.match.test(line));
      const code=errorCode(rule?.id,line);
      if (!rule && !code) continue;
      rule ??= rules.at(-1);
      const key=signature(rule.id,line);
      let item=groups.get(key);
      if (!item) {
        item={signature:key,rule:rule.id,title:rule.title[locale],hint:rule.hint[locale],evidence:line.slice(0,1200),count:0,locations:[]};
        groups.set(key,item);
      }
      item.count++;
      const locationIndex = item.locations.length < 10 ? item.locations.length : undefined;
      if (locationIndex !== undefined) item.locations.push({file:logFile,line:i+1,context:all.slice(Math.max(0,i-1),i+2).map(x=>redact(x).slice(0,1200))});
      const sourcePath = reportedFile(line.slice(0, 1200), all[i + 1]?.slice(0, 1200), rule.id);
      recordError(errorGroups, item, code, sourcePath, logFile, i + 1, locationIndex);
    }
  }
  if(baseline && (baseline.schemaVersion!==1||!Array.isArray(baseline.findings)||baseline.findings.some(f=>typeof f.signature!=='string'))) throw new TypeError('Invalid CIFuse v1 baseline report');
  const previous=new Set(baseline?.findings.map(f=>f.signature)??[]);
  const findings=[...groups.values()].map(f=>({...f,status:baseline?(previous.has(f.signature)?'existing':'new'):'uncompared'}));
  const current=new Set(findings.map(f=>f.signature));
  const grouped = Array.from(errorGroups.values(), ({files, ...group}) => ({
    ...group,
    files: Array.from(files.values(), ({findings, ...file}) => ({...file, findings: [...findings.values()]}))
  }));
  return {schemaVersion:1,lang:locale?'pt-BR':'en',summary:{files:sources.length,lines,signals:findings.reduce((n,f)=>n+f.count,0),groups:findings.length,new:baseline?findings.filter(f=>f.status==='new').length:null,resolved:baseline?[...previous].filter(s=>!current.has(s)).length:null},findings,errorGroups:grouped};
}
const escapeMd = s=>String(s).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])).replace(/([\\`*_{}\[\]()#+!|])/g,'\\$1').replace(/[\r\n]/g,' ');
function appendEvidence(rows, finding, locations, pt, sourcePath) {
  rows.push(escapeMd(finding.evidence), '', escapeMd(finding.hint), '');
  if (finding.diagnosis?.rootCause) {
    rows.push(`**${pt ? 'Causa provável' : 'Likely cause'}** · ${escapeMd(finding.diagnosis.rootCause.explanation)}`, '');
  }
  for (const location of finding.codeLocations || []) {
    if (sourcePath && sourcePath !== location.path) continue;
    const verified = location.verified ? (pt ? 'verificado' : 'verified') : (pt ? 'não verificado' : 'unverified');
    rows.push(`- ${pt ? 'Código' : 'Code'}: ${escapeMd(location.path)}:${location.line} (${verified})${location.url ? ' ' + location.url : ''}`,
      ...location.snippet.map(line => `    ${line.line}: ${escapeMd(line.text)}`));
  }
  for (const diagnostic of finding.codeDiagnostics || []) {
    if (sourcePath && sourcePath !== diagnostic.path) continue;
    rows.push(escapeMd(`${diagnostic.path}:${diagnostic.line}: ${diagnostic.specifier} — ${diagnostic.status}; ${diagnostic.candidates.join(', ')}`), '');
  }
  for (const check of finding.diagnosis?.checks.slice(1) || []) rows.push(escapeMd(check), '');
  rows.push(...locations.map(location => `- ${escapeMd(location.file)}:${location.line}`), '');
}

export function markdown(report) {
  const pt = report.lang === 'pt-BR';
  const groupCount = report.errorGroups?.length ?? report.summary.groups;
  const rows = [
    `# CIFuse — ${pt ? 'relatório de falhas' : 'failure report'}`,
    '',
    `${groupCount} ${pt ? 'grupos' : 'groups'} · ${report.summary.groups} ${pt ? 'assinaturas' : 'signatures'} · ${report.summary.signals} ${pt ? 'sinais' : 'signals'} · ${report.summary.lines} ${pt ? 'linhas' : 'lines'}`,
    '',
    pt ? 'A ausência de sinais não comprova sucesso.' : 'No signals does not prove a successful build.',
    ''
  ];
  if (report.context) rows.push(`## ${pt ? 'Contexto do projeto' : 'Project context'}`, '', escapeMd(JSON.stringify(report.context)), '', escapeMd(report.investigation.explanation), '');
  if (report.validation) rows.push(`## ${pt ? 'Validação' : 'Validation'}`, '', escapeMd(JSON.stringify(report.validation)), '');
  if (report.repair) rows.push(`## ${pt ? 'Correção' : 'Repair'}`, '', escapeMd(JSON.stringify(report.repair)), '');

  if (!report.errorGroups) {
    for (const finding of report.findings) {
      rows.push(`## ${escapeMd(finding.title)} (${finding.count})`, '');
      appendEvidence(rows, finding, finding.locations, pt);
    }
    return rows.join('\n');
  }

  const findings = new Map(report.findings.map(finding => [finding.signature, finding]));
  for (const group of report.errorGroups) {
    const title = group.code ? `${group.code} · ${group.title}` : group.title;
    rows.push(`## ${escapeMd(title)} (${group.count})`, '');
    for (const file of group.files) {
      const label = file.kind === 'source' ? (pt ? 'Arquivo' : 'Source file') : 'Log';
      rows.push(`### ${label}: ${escapeMd(file.path)} (${file.count})`, '');
      for (const entry of file.findings) {
        const finding = findings.get(entry.signature);
        const status = {
          new: pt ? 'novo' : 'new',
          existing: pt ? 'existente' : 'existing'
        }[finding.status];
        rows.push(`**×${entry.count}**${status ? ' · ' + status : ''}`, '');
        const retained = entry.locationIndexes.map(index => finding.locations[index]);
        const locations = retained.length ? retained : [entry.firstLocation];
        appendEvidence(rows, finding, locations, pt, file.kind === 'source' ? file.path : undefined);
      }
    }
  }
  return rows.join('\n');
}
