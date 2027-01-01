import {kotlinDiagnostic} from './gradle.js';
import {helmDiagnostic} from './helm.js';
// File-based routers put other characters at the start of a path segment: [slug] and (shop) in
// Next.js, +page in SvelteKit, $id in Remix. A path never starts right behind one of these.
const route = String.raw`[\\/](?:[+$]|\[{1,2}[\w.=-]{1,100}\]{1,2}|\([\w.-]{1,100}\)(?=[\w\\/[]))`;
const sourcePosition = new RegExp(String.raw`File "([^"\n]+)", line (\d+)|(?<![\w@.\/\\-]|${route})((?:[A-Za-z]:[\\/])?(?:${route}|[\w@.\/\\-])+\.[A-Za-z]\w*)(?::(\d+)(?::(\d+))?|\((\d+)(?:,(\d+))?\))`, 'g');
export function sourceLocations(text, {relativeOnly = true, diagnosticOnly = false} = {}) {
  const found = [];
  const allowed = path => !relativeOnly || !(path.startsWith('/') || /(?:^|\/)\.{1,2}(?:\/|$)/.test(path) || /^[A-Za-z]:/.test(path));
  // Match explicit Kotlin diagnostics first so the generic path regex cannot
  // mistake the latter half of a file URI (or a spaced path) for another file.
  const kotlin=[];
  for(const match of text.matchAll(/^[ \t]*(?:\d{4}-\d\d-\d\d[T ][\d:.]+Z?[ \t]*)?(?:##\[error\][ \t]*)?e:[^\r\n]*$/gm)){
    const location=kotlinDiagnostic(match[0].trim().replace(/^\d{4}-\d\d-\d\d[T ][\d:.]+Z?[ \t]*/,''));
    if(location)kotlin.push({start:match.index,end:match.index+match[0].length,location});
  }
  let next=0;
  const addKotlin=({location:{path,line,column}})=>{if(allowed(path))found.push({path,line,column});};
  for (const match of text.matchAll(sourcePosition)) {
    while(next<kotlin.length && kotlin[next].end<=match.index)addKotlin(kotlin[next++]);
    if(next<kotlin.length && kotlin[next].start<=match.index)continue;
    const path = (match[1] || match[3]).replaceAll('\\', '/').replace(/^\.\//, '');
    if(!allowed(path))continue;
    if (diagnosticOnly && !match[1]) {
      const prefix = text.slice(0, match.index).trimStart();
      const helm=helmDiagnostic(text.trim());
      if(helm?.path===path && Number(match[4] || match[6])===helm.line){
        found.push({path,line:helm.line,column:helm.column});
        continue;
      }
      if (!/^(?:##\[error\]\s*)?(?:(?:error|fatal):\s*)?$/i.test(prefix) && !/\bimported from\s+$/i.test(prefix)) continue;
    }
    found.push({path, line: Number(match[2] || match[4] || match[6]), column: Number(match[5] || match[7]) || null});
  }
  while(next<kotlin.length)addKotlin(kotlin[next++]);
  return found;
}
