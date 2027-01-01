'use strict';

// Adaptive inference-time reasoning budget controller.
//
// Responsibilities:
//   1. Classify task difficulty from the request and objective.
//   2. Select an appropriate model (4B fast path vs. 9B deep reasoning).
//   3. Track token, context, time, and iteration budgets.
//   4. Detect stalls (repetitive or unproductive reasoning loops).
//   5. Recommend whether to escalate, continue, or stop.
//   6. Decompose complex tasks into sub-objectives.
//
// Never calls the model directly; only advises the orchestrator.

const crypto = require('node:crypto');

// ── Constants ─────────────────────────────────────────────────────────────────

const DIFFICULTY = Object.freeze({ TRIVIAL: 1, EASY: 2, MEDIUM: 3, HARD: 4, VERY_HARD: 5 });

const MODEL_THRESHOLDS = {
  // Difficulty level at or above which we prefer the larger model
  escalateAt: DIFFICULTY.HARD,
  // Token budget per difficulty level (prompt + generated)
  tokenBudgets: {
    [DIFFICULTY.TRIVIAL]: 4096,
    [DIFFICULTY.EASY]: 8192,
    [DIFFICULTY.MEDIUM]: 16384,
    [DIFFICULTY.HARD]: 32768,
    [DIFFICULTY.VERY_HARD]: 65536
  },
  // Wall-time budget in ms per difficulty level
  timeBudgets: {
    [DIFFICULTY.TRIVIAL]: 60_000,
    [DIFFICULTY.EASY]: 120_000,
    [DIFFICULTY.MEDIUM]: 300_000,
    [DIFFICULTY.HARD]: 600_000,
    [DIFFICULTY.VERY_HARD]: 1_200_000
  },
  // Max repair iterations per difficulty
  maxRepairIterations: {
    [DIFFICULTY.TRIVIAL]: 2,
    [DIFFICULTY.EASY]: 4,
    [DIFFICULTY.MEDIUM]: 6,
    [DIFFICULTY.HARD]: 10,
    [DIFFICULTY.VERY_HARD]: 16
  }
};

// Known fast (small) and deep (larger) model names from the available set.
const FAST_MODELS = ['qwen3.5:4b', 'qwen3:4b', 'infinite-thinker-20k:latest'];
const DEEP_MODELS = ['qwen3.5:9b', 'qwen2.5-coder:7b'];
const LARGEST_MODELS = ['gpt-oss:20b'];

// Signals that indicate a task is harder than it first appeared.
const HARD_INDICATORS = [
  /\b(?:multi-?file|cross-?file|across\s+(?:multiple|several)\s+files)\b/i,
  /\b(?:refactor|architecture|redesign|migrate)\b/i,
  /\b(?:algorithm|dynamic\s+programming|graph\s+algorithm|tree\s+traversal)\b/i,
  /\b(?:concurren|parallel|async.*race|deadlock|mutex)\b/i,
  /\b(?:security|authentication|authorization|encrypt|hash)\b/i,
  /\b(?:parser|compiler|interpreter|tokenizer|lexer)\b/i,
  /\b(?:optimize|performance|benchmark|profil)\b/i
];

const EASY_INDICATORS = [
  /\b(?:rename|add\s+comment|fix\s+typo|update\s+string|change\s+constant)\b/i,
  /\b(?:single\s+file|one\s+file|simple\s+function)\b/i,
  /\b(?:hello\s+world|fizzbuzz|factorial|sum\s+of|count\s+the)\b/i
];

// ── Difficulty classifier ─────────────────────────────────────────────────────

function classifyDifficulty(request, { criteriaCount = 0, fileCount = 0, hasTests = false } = {}) {
  const text = String(request || '');
  let score = DIFFICULTY.MEDIUM;

  // Easy signals lower the score
  for (const pattern of EASY_INDICATORS) {
    if (pattern.test(text)) { score = Math.max(DIFFICULTY.TRIVIAL, score - 1); break; }
  }

  // Hard signals raise it
  let hardHits = 0;
  for (const pattern of HARD_INDICATORS) if (pattern.test(text)) hardHits++;
  score = Math.min(DIFFICULTY.VERY_HARD, score + Math.floor(hardHits / 2));

  // Structural signals
  if (fileCount >= 4) score = Math.min(DIFFICULTY.VERY_HARD, score + 1);
  if (criteriaCount >= 6) score = Math.min(DIFFICULTY.VERY_HARD, score + 1);
  if (text.length > 2000) score = Math.min(DIFFICULTY.VERY_HARD, score + 1);
  if (hasTests && /\b(?:all\s+tests?\s+must\s+pass|fix\s+(?:the\s+)?failing\s+tests?)\b/i.test(text)) {
    score = Math.min(DIFFICULTY.VERY_HARD, score + 1);
  }

  return Math.min(DIFFICULTY.VERY_HARD, Math.max(DIFFICULTY.TRIVIAL, score));
}

// ── Model selector ────────────────────────────────────────────────────────────

function selectModel(difficulty, { availableModels = [], forceModel = null, currentFailures = 0 } = {}) {
  if (forceModel) return { model: forceModel, reason: 'forced' };

  const available = Array.isArray(availableModels) ? availableModels : [];
  if (!available.length) {
    // No list provided; return recommendations only
    const useLarge = difficulty >= MODEL_THRESHOLDS.escalateAt || currentFailures >= 2;
    return { model: useLarge ? DEEP_MODELS[0] : FAST_MODELS[0], reason: useLarge ? 'escalated' : 'default', escalated: useLarge };
  }

  // Determine pool based on difficulty and failure count
  const shouldEscalate = difficulty >= MODEL_THRESHOLDS.escalateAt || currentFailures >= 2;
  const useLargest = difficulty === DIFFICULTY.VERY_HARD && currentFailures >= 3;

  let candidates;
  if (useLargest) candidates = [...LARGEST_MODELS, ...DEEP_MODELS, ...FAST_MODELS];
  else if (shouldEscalate) candidates = [...DEEP_MODELS, ...FAST_MODELS];
  else candidates = [...FAST_MODELS, ...DEEP_MODELS];

  // Pick first candidate that is available
  for (const name of candidates) {
    if (available.includes(name)) return { model: name, reason: shouldEscalate ? 'escalated' : 'default', escalated: shouldEscalate };
  }

  // Any available model as last resort
  return { model: available[0], reason: 'fallback', escalated: false };
}

// ── Budget tracker ────────────────────────────────────────────────────────────

class InferenceBudget {
  constructor({ difficulty, model, taskId = null } = {}) {
    this.taskId = taskId || crypto.randomUUID();
    this.difficulty = typeof difficulty === 'number' && difficulty >= 1 && difficulty <= 5 ? difficulty : DIFFICULTY.MEDIUM;
    this.model = model || FAST_MODELS[0];
    this.startedAt = Date.now();

    this.tokenBudget = MODEL_THRESHOLDS.tokenBudgets[this.difficulty];
    this.timeBudget = MODEL_THRESHOLDS.timeBudgets[this.difficulty];
    this.maxRepairIterations = MODEL_THRESHOLDS.maxRepairIterations[this.difficulty];

    this.tokensUsed = 0;
    this.wallMs = 0;
    this.iterations = 0;
    this.repairIterations = 0;
    this.escalations = 0;
    this.stalls = 0;

    // Stall detection
    this._recentSummaries = [];
    this._recentToolCalls = [];
  }

  consume({ promptTokens = 0, generatedTokens = 0, wallMs = 0 } = {}) {
    this.tokensUsed += (promptTokens || 0) + (generatedTokens || 0);
    this.wallMs += wallMs || 0;
    this.iterations++;
  }

  recordRepairAttempt() { this.repairIterations++; }

  recordEscalation(toModel) {
    this.model = toModel;
    this.escalations++;
    // Increase budgets slightly after escalation
    this.tokenBudget = Math.min(this.tokenBudget * 1.5, 65536);
    this.timeBudget = Math.min(this.timeBudget * 1.5, 1_200_000);
  }

  // Record a reasoning summary for stall detection
  recordThoughtSummary(summary) {
    const normalized = String(summary || '').toLowerCase().trim().replace(/\s+/g, ' ').slice(0, 300);
    this._recentSummaries.push(normalized);
    if (this._recentSummaries.length > 8) this._recentSummaries.shift();
  }

  // Record a tool call for repetition detection
  recordToolCall(toolName, argHash) {
    const key = String(toolName) + ':' + String(argHash || '');
    this._recentToolCalls.push(key);
    if (this._recentToolCalls.length > 12) this._recentToolCalls.shift();
  }

  get elapsed() { return Date.now() - this.startedAt; }

  get tokenFraction() { return this.tokenBudget > 0 ? this.tokensUsed / this.tokenBudget : 0; }
  get timeFraction() { return this.timeBudget > 0 ? this.elapsed / this.timeBudget : 0; }

  isTokenExhausted() { return this.tokensUsed >= this.tokenBudget; }
  isTimeExhausted() { return this.elapsed >= this.timeBudget; }
  isRepairExhausted() { return this.repairIterations >= this.maxRepairIterations; }

  isStalled() {
    // Check for repeated identical tool calls (requires at least 3 occurrences)
    if (this._recentToolCalls.length >= 3) {
      const counts = new Map();
      for (const k of this._recentToolCalls) counts.set(k, (counts.get(k) || 0) + 1);
      if ([...counts.values()].some(n => n >= 3)) return true;
    }

    if (this._recentSummaries.length < 4) return false;
    // Check for near-duplicate summaries
    const last = this._recentSummaries.slice(-4);
    let dupes = 0;
    for (let i = 0; i < last.length - 1; i++) {
      if (_similarity(last[i], last[i + 1]) > 0.8) dupes++;
    }
    if (dupes >= 2) return true;

    return false;
  }

  shouldEscalate() {
    if (this.escalations > 0) return false; // Already escalated once
    if (this.difficulty < MODEL_THRESHOLDS.escalateAt && this.repairIterations < 3) return false;
    return this.repairIterations >= 2 || this.isStalled();
  }

  status() {
    return {
      taskId: this.taskId,
      difficulty: this.difficulty,
      model: this.model,
      tokensUsed: this.tokensUsed,
      tokenBudget: this.tokenBudget,
      tokenFraction: Number(this.tokenFraction.toFixed(3)),
      elapsedMs: this.elapsed,
      timeBudgetMs: this.timeBudget,
      timeFraction: Number(this.timeFraction.toFixed(3)),
      iterations: this.iterations,
      repairIterations: this.repairIterations,
      maxRepairIterations: this.maxRepairIterations,
      escalations: this.escalations,
      stalls: this.stalls,
      exhausted: this.isTokenExhausted() || this.isTimeExhausted() || this.isRepairExhausted(),
      stalled: this.isStalled()
    };
  }
}

// ── Task decomposer ───────────────────────────────────────────────────────────

function decomposeTask(request, { criteriaCount = 0, fileCount = 0 } = {}) {
  const text = String(request || '');
  const objectives = [];

  // Numbered list items become sub-objectives
  const numbered = [...text.matchAll(/(?:^|\n)\s*(\d+)[.)]\s+(.+?)(?=\n\s*\d+[.)]|\n\n|$)/gs)];
  if (numbered.length >= 2) {
    for (const match of numbered) {
      const desc = match[2].trim();
      if (desc && desc.length >= 10) objectives.push({ id: 'SUB-' + match[1], description: desc.slice(0, 300) });
    }
  }

  // Multiple file mentions may indicate separate creation tasks
  const fileMentions = [...text.matchAll(/\b(?:create|implement|write|add)\s+(?:a\s+)?(?:file\s+(?:named|called)\s+)?([A-Za-z0-9_.-]+\.[a-z]{1,10})\b/gi)];
  if (fileMentions.length >= 2 && objectives.length === 0) {
    for (const match of fileMentions) {
      const file = match[1];
      objectives.push({ id: 'FILE-' + file.replace(/[^a-zA-Z0-9]/g, '-'), description: 'Create or update ' + file });
    }
  }

  return {
    decomposed: objectives.length >= 2,
    subObjectives: objectives.slice(0, 12),
    recommendParallel: objectives.length >= 3 && fileCount === 0
  };
}

// ── Deterministic reasoning strategy selector ────────────────────────────────

function selectReasoningStrategy({ difficulty, errorKinds = [], iterationsSinceLastProgress = 0, hasMathContent = false, hasConstraints = false } = {}) {
  const strategies = [];

  // Always applicable
  if (hasConstraints) strategies.push('symbolic_verification'); // Use Z3
  if (hasMathContent) strategies.push('symbolic_math');         // Use SymPy

  if (difficulty <= DIFFICULTY.EASY) {
    strategies.push('direct_generation');
  } else if (difficulty === DIFFICULTY.MEDIUM) {
    strategies.push('plan_then_generate');
  } else {
    strategies.push('hypothesis_then_verify');
  }

  if (errorKinds.includes('assertion-mismatch') || errorKinds.includes('type-error')) {
    strategies.push('root_cause_trace');
  }
  if (errorKinds.includes('syntax-error') || errorKinds.includes('module-not-found')) {
    strategies.push('structural_fix_first');
  }
  if (iterationsSinceLastProgress >= 3) {
    strategies.push('restart_from_scratch');
    strategies.push('reduce_scope');
  }

  return strategies.length ? strategies : ['direct_generation'];
}

// ── Helpers ───────────────────────────────────────────────────────────────────

// Rough string similarity (Jaccard on trigrams)
function _similarity(a, b) {
  if (!a || !b) return 0;
  const trigramsOf = s => {
    const set = new Set();
    for (let i = 0; i < s.length - 2; i++) set.add(s.slice(i, i + 3));
    return set;
  };
  const ta = trigramsOf(a);
  const tb = trigramsOf(b);
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / (ta.size + tb.size - shared || 1);
}

module.exports = {
  DIFFICULTY,
  FAST_MODELS,
  DEEP_MODELS,
  LARGEST_MODELS,
  classifyDifficulty,
  selectModel,
  InferenceBudget,
  decomposeTask,
  selectReasoningStrategy
};
