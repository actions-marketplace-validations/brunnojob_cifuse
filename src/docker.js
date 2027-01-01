// Associate plain BuildKit failures with their own numbered step, not the
// last displayed step: several stages can be running at the same time.
const numbered = /^#(\d+)\s+(.+)$/;
const stage = /^\[(?:[^\]\r\n]+\s+)?\d+\/\d+\]\s+(?:RUN|COPY|ADD)\b\s+\S/;
const legacy = /^Step \d+\/\d+\s*:\s*(?:RUN|COPY|ADD)\b\s+\S/;
const ttyFailure = /^(?:=>\s*)?ERROR\s+(\[(?:[^\]\r\n]+\s+)?\d+\/\d+\]\s+(?:RUN|COPY|ADD)\b\s+\S.*)$/;
const exitCode = /\b(?:exit code|non-zero code):\s*([1-9]\d{0,9})\s*$/;
const legacyExit = /^The command '(.+)' returned a non-zero code:\s*[1-9]\d*\s*$/;
const wrap = /^ERROR:\s+failed to solve:\s+\S/;
const shellExit = /^ERROR:\s+failed to solve:\s+process "(.*)" did not complete successfully: exit code: [1-9]\d*$/;
const ttyRun = /^(\[[^\]\r\n]+\]\s+RUN\s+(\S.*?))\s+\d+(?:\.\d+)?s$/;
const copyFailure = /^(?:COPY|ADD) failed:\s+\S/;
const standaloneCopy = /^COPY failed: file not found\b/i;
const oomExit = /^(?:#\d+\s+)?ERROR:\s+.*\bexit code:?\s+137\b/i;
const oomKilled = /\bOOMKilled\b|\bKilled process\b.*\bout of memory\b/i;
const solveFailure = /^failed to solve:\s+\S/i;
const diagnostic = (message, instruction) => ({
  detail: instruction ? instruction + ' — ' + message : message,
  // Keep stage identity (including numeric names/step indexes) distinct even
  // though the engine normally normalizes numbers in diagnostic signatures.
  stage: /\[([^\]]*\d+\/\d+)\]/.exec(instruction ?? message)?.[1] ??
    /^Step (\d+\/\d+)/.exec(instruction ?? '')?.[1] ?? '',
  code: exitCode.exec(message)?.[1] ?? null
});

export function dockerReader() {
  const steps = new Map();
  let lastLegacy, tty, ttyCount=0, lineNumber=0;
  return line => {
    lineNumber++;
    if (/^(?:\[\+\] Building\b|#0 building with\b|Step \d+\/\d+\s*:)/.test(line)) {
      tty=undefined;ttyCount=0;steps.clear();lastLegacy=undefined;
    }
    const match = numbered.exec(line);
    if (match) {
      const [, id, message] = match;
      if (/^\[/.test(message)) {
        if (stage.test(message)) {
          steps.set(id, message);
          return {skip: true};
        }
        steps.delete(id);
      } else if (/^(?:DONE|CACHED|CANCELED)\b/.test(message)) {
        if (steps.delete(id)) return {skip: true};
      } else if (/^ERROR:\s+\S/.test(message) && steps.has(id)) {
        const instruction = steps.get(id);
        if (ttyCount) ttyCount++;
        steps.delete(id);
        return diagnostic(message, instruction);
      }
    }
    if (/^Step \d+\/\d+\s*:/.test(line)) {
      lastLegacy = legacy.test(line) ? line : undefined;
      if (lastLegacy) return {skip: true};
    }
    if (/^Successfully (?:built|tagged)\b/.test(line)) lastLegacy = undefined;
    const instruction = /^Step \d+\/\d+\s*:\s*(RUN|COPY|ADD)\b/.exec(lastLegacy ?? '')?.[1];
    const failedCommand=legacyExit.exec(line)?.[1];
    if (failedCommand || (copyFailure.test(line) && instruction === line.split(' ', 1)[0])) {
      // A stale header or an exec-form/custom-shell instruction may not match
      // the legacy wrapper. Keep the explicit failure without guessing a step.
      const run=/^Step \d+\/\d+\s*:\s*RUN\s+(.+)$/.exec(lastLegacy ?? '')?.[1];
      const result = diagnostic(line, !failedCommand || (run && failedCommand==='/bin/sh -c '+run) ? lastLegacy : undefined);
      lastLegacy = undefined;
      return result;
    }
    const failedStage=ttyFailure.exec(line);
    if (failedStage) {
      ttyCount++;
      const run=ttyRun.exec(failedStage[1]);
      if (run && ttyCount===1) tty={instruction:run[1], command:run[2], lineNumber};
      return diagnostic(line);
    }
    if (standaloneCopy.test(line) || oomExit.test(line) || oomKilled.test(line) || solveFailure.test(line)) {
      return diagnostic(line);
    }
    if (wrap.test(line)) {
      const command=shellExit.exec(line)?.[1];
      // The TTY headline has no exit code of its own. Attach its stage to the
      // final wrapper only for one recent, exactly matching shell RUN failure.
      const instruction=ttyCount===1 && tty && lineNumber-tty.lineNumber<=100 &&
        command==='/bin/sh -c '+tty.command ? tty.instruction : undefined;
      tty=undefined;ttyCount=0;steps.clear();lastLegacy=undefined;
      return diagnostic(line,instruction);
    }
  };
}
