import {kotlinDiagnostic} from './gradle.js';
const annotation = /^##\[(?:error|warning)\]\s*/;
const failedTask = /^> Task\s+(:[^\s]*compile[A-Za-z0-9_]*Kotlin[A-Za-z0-9_]*)\s+FAILED\s*$/;
// Track Gradle :compile*Kotlin task failures and Kotlin compiler diagnostics (`e: file:///...`).
// The signature uses only the normalized message (no line/column/task) so identical errors
// aggregate across subprojects and stay unchanged when lines move.
export function kotlinReader() {
  let activeTask;
  return cleanLine => {
    const line = cleanLine.replace(annotation, '');
    const taskMatch = failedTask.exec(line);
    if (taskMatch) {
      const task = taskMatch[1];
      activeTask = undefined;
      return {
        task,
        detail: `Task ${task} FAILED`,
        evidence: line.slice(0, 1200)
      };
    }

    const activeHeader = /^> Task\s+(:[^\s]*compile[A-Za-z0-9_]*Kotlin[A-Za-z0-9_]*)\s*$/.exec(line);
    if (activeHeader) {
      activeTask = activeHeader[1];
      return undefined;
    }

    const diagnostic = kotlinDiagnostic(line);
    if (!diagnostic) return undefined;
    const {path, line: lineNum, column: colNum, message} = diagnostic;

    return {
      task: activeTask,
      path,
      line: lineNum,
      column: colNum,
      detail: message,
      evidence: `${path}:${lineNum}:${colNum} ${message}`.slice(0, 1200)
    };
  };
}
