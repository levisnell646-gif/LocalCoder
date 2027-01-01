// Only fixed catalog entries cross the task boundary. Never replay log text as advice.
const methods = {
  contract: "Trace the failing input through each branch. Compare the first divergent value with the expected contract.",
  caller: "Trace backwards from the failing assertion through its caller. Check data shape, mutation and return values before editing.",
  parse: "Inspect the first parser location and the preceding statement for missing delimiters or invalid syntax.",
  binding: "Trace the failing identifier to its definition, scope and initialization order.",
  imports: "Check the import path, casing and export shape against existing project files.",
  async: "Trace unresolved promises, missing cleanup and loop termination. Preserve timeouts.",
  isolate: "Compare a passing case with the failing case. Isolate the smallest differing branch and challenge the previous diagnosis."
};
const first = new Map(Object.entries({
  "syntax-error":"parse", "module-not-found":"imports", "reference-error":"binding",
  "const-reassignment":"binding", "type-error":"caller", timeout:"async", "assertion-mismatch":"contract"
}));
const source = "adaptive-repair-v1";
function note(kind, method) {
  return "Repair guidance associated with passing checks [" + kind + "/" + method + "]: " + methods[method];
}
async function chooseRepair(diagnoses, previous, memory) {
  const kinds = new Set(diagnoses.flatMap(d => d.errorKinds || []));
  const kind = [...first.keys()].find(k => kinds.has(k)) || "runtime-error";
  const order = [...new Set([first.get(kind) || "caller", "isolate", "caller", "contract"])];
  let records = [];
  if (memory?.load) records = await memory.load().catch(() => []);
  const matches = records.filter(r => !r.outdated && r.source === source && r.kind === "solution" &&
    order.some(m => r.text === note(kind,m))).sort((a,b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const remembered = order.find(m => matches[0]?.text === note(kind,m));
  const retry = previous?.kind === kind;
  const method = retry ? order.find(m => m !== previous.method) : remembered || order[0];
  const origin = retry ? "alternate" : remembered ? "project-memory" : "diagnosis";
  return { kind, method, origin, guidance: (retry ? "Previous approach did not resolve this failure class. " : "") + methods[method] };
}
async function retainRepair(memory, strategy, commands, checks, complete, changed) {
  if (!memory?.remember || !strategy || !complete || !changed || !commands.length ||
      !checks.length || checks.some(c => c.blocked || c.passed !== true || c.exitCode !== 0) ||
      !commands.every(cmd => checks.some(c => c.command === cmd))) return false;
  await memory.remember(note(strategy.kind, strategy.method), source, ["repair",strategy.kind], {kind:"solution"});
  return true;
}
module.exports = { chooseRepair, retainRepair };
