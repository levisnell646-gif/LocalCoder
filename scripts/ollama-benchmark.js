const { performance } = require("node:perf_hooks");
const model = process.env.LOCALCODER_BENCH_MODEL || "qwen3:4b";
const base = process.env.OLLAMA_HOST || "http://127.0.0.1:11434";
async function sample(label) {
  const started = performance.now();
  const response = await fetch(`${base}/api/chat`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream: false, think: false, keep_alive: "10m", options: { num_predict: 128, temperature: 0 }, messages: [{ role: "user", content: "In one short sentence, explain what a JavaScript module export does." }] }), signal: AbortSignal.timeout(180000) });
  if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status}`);
  const data = await response.json();
  const total = performance.now() - started;
  const ns = data.eval_duration || 0;
  console.log(JSON.stringify({ label, model, wall_ms: Math.round(total), load_ms: Math.round((data.load_duration || 0) / 1e6), prompt_tokens: data.prompt_eval_count, prompt_eval_ms: Math.round((data.prompt_eval_duration || 0) / 1e6), generated_tokens: data.eval_count, generation_ms: Math.round(ns / 1e6), tokens_per_second: ns ? +(data.eval_count / ns * 1e9).toFixed(2) : null, done_reason: data.done_reason, response_chars: data.message?.content?.length || 0, response: (data.message?.content || "").slice(0, 180) }));
}
async function unload() {
  const response = await fetch(`${base}/api/generate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, keep_alive: 0, prompt: "" }), signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Ollama unload returned HTTP ${response.status}`);
  await response.json();
}
(async () => { await unload(); await sample("cold_after_explicit_unload"); await sample("warm_1"); await sample("warm_2"); })().catch(error => { console.error(error.message); process.exitCode = 1; });
