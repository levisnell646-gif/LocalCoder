const { OllamaModel } = require("./ollama-model");
const PLAN = "qwen3.5:4b";
const CODE = "qwen2.5-coder:7b";

// Serialize desktop pair requests across tasks. Leave the last model warm.
function createLane(release) {
  let tail = Promise.resolve(), resident;
  return (name, signal, work) => {
    const run = tail.then(async () => {
      signal?.throwIfAborted();
      if (resident && resident !== name) {
        await release(resident);
        resident = null;
      }
      signal?.throwIfAborted();
      resident = name;
      return work();
    });
    tail = run.catch(() => {});
    return run;
  };
}
const sharedLane = createLane(async model => {
  const reply = await fetch("http://127.0.0.1:11434/api/generate", {
    method: "POST", headers: {"content-type":"application/json"},
    body: JSON.stringify({model, prompt:"", stream:false, keep_alive:0}),
    signal: AbortSignal.timeout(30000)
  });
  if (reply.status === 404) return;
  if (!reply.ok || !(await reply.json()).done) throw new Error("Could not release previous Ollama model");
});

function createPair(lane = sharedLane, make = model => new OllamaModel({
  model, plannerModel:model, coderModel:model, criticModel:model,
  verifierModel:model, reasonerModel:model, numCtx:8192
})) {
  const clients = new Map([PLAN,CODE].map(name => [name,make(name)]));
  const routes = [];
  const unavailable = new Set();
  async function call(role, method, args, signal) {
    const preferred = role === "coder" ? CODE : PLAN;
    const other = preferred === PLAN ? CODE : PLAN;
    const order = [preferred,other].filter(name => !unavailable.has(name));
    for (const name of order) {
      signal?.throwIfAborted();
      const sample = {role, model:name, fallback:name !== preferred};
      routes.push(sample);
      try {
        const value = await lane(name,signal,()=>clients.get(name)[method](...args));
        sample.ok = true;
        return value;
      } catch (error) {
        sample.ok = false;
        if (signal?.aborted || !/^Ollama request failed: (404|500|503)$/.test(error.message) || name === order.at(-1)) throw error;
        unavailable.add(name);
      }
    }
    throw new Error("No local model available");
  }
  const forRole = role => ({ respond: input => call(role,"respond",[input],input.signal) });
  return {
    forRole,
    analyzeObjective: (draft,opts) => call("planner","analyzeObjective",[draft,opts],opts?.signal),
    ...forRole("coder"),
    getPerformanceSnapshot() {
      return {routes:routes.slice(), models:Object.fromEntries([...clients].map(([k,v])=>[k,v.getPerformanceSnapshot()]))};
    }
  };
}
module.exports = { createPair, createLane };
