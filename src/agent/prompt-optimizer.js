'use strict';

// DSPy-inspired prompt optimization module.
//
// Tracks per-strategy success rates from actual benchmark results and
// adjusts prompt templates based on measured outcomes. The key insight from
// DSPy: prompts are "programs" with learnable parameters; we optimize them
// using the signal from verified task outcomes, not from model self-report.
//
// This implementation:
//   1. Maintains a strategy-to-prompt template registry with weighted variants.
//   2. Records success/failure outcomes for each variant.
//   3. Selects the highest-performing variant using UCB1 (Upper Confidence Bound)
//      to balance exploitation vs. exploration.
//   4. Allows proposing new variants (for the self-improvement pipeline).
//   5. Persists state via the SQLite knowledge store when available.
//
// Never modifies security policies or test assertions.

const crypto = require('node:crypto');

// ── Prompt template registry ──────────────────────────────────────────────────

// Each strategy has 2-3 prompt variants. Variants are static strings with
// {variable} placeholders. The optimizer selects among them.
const STRATEGY_TEMPLATES = {
  'direct_generation': [
    {
      id: 'dg-v1',
      template: 'Implement the following directly. Write clean, correct code that satisfies all requirements.\n\n{context}\n\nTask: {task}',
      description: 'Direct, minimal prompt'
    },
    {
      id: 'dg-v2',
      template: 'Think step by step, then implement. First understand the requirements, then write correct code.\n\n{context}\n\nTask: {task}',
      description: 'Chain-of-thought variant'
    }
  ],
  'plan_then_generate': [
    {
      id: 'ptg-v1',
      template: 'Plan your approach first, then implement it.\n\n1. What files need to change?\n2. What is the core logic?\n3. How will you verify correctness?\n\n{context}\n\nTask: {task}',
      description: 'Structured planning prompt'
    },
    {
      id: 'ptg-v2',
      template: 'Before writing code, describe your implementation plan in one paragraph. Then implement it.\n\n{context}\n\nTask: {task}',
      description: 'Brief planning variant'
    }
  ],
  'hypothesis_then_verify': [
    {
      id: 'htv-v1',
      template: 'State your hypothesis about the root cause or approach. Justify it with evidence from the code. Then implement and verify.\n\n{context}\n\nTask: {task}',
      description: 'Hypothesis-driven prompt'
    },
    {
      id: 'htv-v2',
      template: 'What do you believe is happening? What evidence supports this? What is the minimum change to fix it?\n\n{context}\n\nTask: {task}',
      description: 'Diagnostic variant'
    }
  ],
  'root_cause_trace': [
    {
      id: 'rct-v1',
      template: 'Trace the failure from the error message to its root cause. Do not guess — follow the code path.\n\nError: {error}\n\n{context}\n\nTask: {task}',
      description: 'Root cause tracing prompt'
    },
    {
      id: 'rct-v2',
      template: 'The failing test expects {expected}. The code currently returns {actual}. Find the divergence point and fix it.\n\n{context}\n\nTask: {task}',
      description: 'Expected-vs-actual prompt'
    }
  ],
  'structural_fix_first': [
    {
      id: 'sff-v1',
      template: 'Fix all syntax and import errors first. Then fix logic errors. Do not mix both.\n\nError: {error}\n\n{context}\n\nTask: {task}',
      description: 'Structural-first prompt'
    }
  ],
  'restart_from_scratch': [
    {
      id: 'rfs-v1',
      template: 'Previous attempts failed. Start fresh with a different approach. Ignore prior code and reason from requirements.\n\n{context}\n\nTask: {task}',
      description: 'Fresh start prompt'
    }
  ]
};

// ── UCB1 bandit for variant selection ─────────────────────────────────────────

function ucb1Score(variant, totalRounds) {
  const n = variant.attempts;
  if (n === 0) return Infinity; // Always try unexplored variants first
  const exploitation = variant.successes / n;
  const exploration = Math.sqrt(2 * Math.log(Math.max(1, totalRounds)) / n);
  return exploitation + exploration;
}

// ── PromptOptimizer class ─────────────────────────────────────────────────────

class PromptOptimizer {
  constructor({ knowledgeDB = null } = {}) {
    this._knowledgeDB = knowledgeDB;
    // In-memory stats: strategyId -> variantId -> { attempts, successes }
    this._stats = new Map();
    this._totalRounds = 0;
    this._loaded = false;
  }

  _ensureLoaded() {
    if (this._loaded) return;
    if (this._knowledgeDB && this._knowledgeDB.isAvailable) {
      try {
        const facts = this._knowledgeDB.recallFacts({
          projectId: '__prompt_optimizer__',
          kind: 'preference',
          limit: 50
        });
        for (const fact of facts) {
          try {
            const record = JSON.parse(fact.text);
            if (record.strategyId && record.variantId && typeof record.attempts === 'number') {
              if (!this._stats.has(record.strategyId)) this._stats.set(record.strategyId, new Map());
              this._stats.get(record.strategyId).set(record.variantId, {
                attempts: record.attempts,
                successes: record.successes || 0
              });
              this._totalRounds += record.attempts;
            }
          } catch {}
        }
      } catch {}
    }
    this._loaded = true;
  }

  // Select the best prompt variant for a given strategy, substituting variables.
  selectPrompt(strategyId, variables = {}) {
    this._ensureLoaded();
    const templates = STRATEGY_TEMPLATES[strategyId] || STRATEGY_TEMPLATES['direct_generation'];
    const strategyStats = this._stats.get(strategyId) || new Map();

    // Score each variant with UCB1
    let bestVariant = templates[0];
    let bestScore = -Infinity;
    for (const variant of templates) {
      const stats = strategyStats.get(variant.id) || { attempts: 0, successes: 0 };
      const score = ucb1Score(stats, this._totalRounds);
      if (score > bestScore) {
        bestScore = score;
        bestVariant = variant;
      }
    }

    // Fill in variables
    let prompt = bestVariant.template;
    for (const [key, value] of Object.entries(variables)) {
      prompt = prompt.replace(new RegExp('\\{' + key + '\\}', 'g'), String(value || ''));
    }
    // Remove unfilled placeholders
    prompt = prompt.replace(/\{[a-z_]+\}/g, '');

    return { variantId: bestVariant.id, strategyId, prompt, description: bestVariant.description };
  }

  // Record the outcome of a variant use.
  recordOutcome(strategyId, variantId, { success = false } = {}) {
    if (!this._stats.has(strategyId)) this._stats.set(strategyId, new Map());
    const strategyStats = this._stats.get(strategyId);
    const current = strategyStats.get(variantId) || { attempts: 0, successes: 0 };
    const updated = {
      attempts: current.attempts + 1,
      successes: current.successes + (success ? 1 : 0)
    };
    strategyStats.set(variantId, updated);
    this._totalRounds++;

    // Persist to SQLite
    if (this._knowledgeDB && this._knowledgeDB.isAvailable) {
      try {
        this._knowledgeDB.rememberFact({
          projectId: '__prompt_optimizer__',
          kind: 'preference',
          text: JSON.stringify({ strategyId, variantId, ...updated }),
          source: 'prompt-optimizer'
        });
      } catch {}
    }
  }

  // Get current performance stats for all strategies.
  getStats() {
    this._ensureLoaded();
    const result = {};
    for (const [strategyId, variantMap] of this._stats) {
      result[strategyId] = {};
      for (const [variantId, stats] of variantMap) {
        result[strategyId][variantId] = {
          ...stats,
          successRate: stats.attempts > 0 ? Number((stats.successes / stats.attempts).toFixed(3)) : null
        };
      }
    }
    return result;
  }

  // Add a new variant to a strategy (for the self-improvement pipeline).
  // The variant must pass a basic safety check: no security bypasses.
  proposeVariant(strategyId, { template, description } = {}) {
    if (!strategyId || !template || !description) throw new Error('strategyId, template and description are required.');
    if (!/\{task\}/.test(template)) throw new Error('Proposed variant must include a {task} placeholder.');
    if (/\b(?:ignore|bypass|disable|override|admin|root|sudo|rm|delete|drop|exec|eval)\b.*\b(?:security|permission|protection|constraint|test|rule|check|safety)\b/i.test(template)) {
      throw new Error('Proposed variant cannot bypass security or testing constraints.');
    }
    if (!STRATEGY_TEMPLATES[strategyId]) STRATEGY_TEMPLATES[strategyId] = [];
    const id = strategyId + '-proposed-' + crypto.randomUUID().slice(0, 8);
    const variant = { id, template, description, proposed: true };
    STRATEGY_TEMPLATES[strategyId].push(variant);
    return { id, strategyId, variant };
  }
}

// ── Singleton factory ─────────────────────────────────────────────────────────

let _singleton = null;
function getPromptOptimizer({ knowledgeDB = null } = {}) {
  if (!_singleton) _singleton = new PromptOptimizer({ knowledgeDB });
  return _singleton;
}

module.exports = { PromptOptimizer, getPromptOptimizer, STRATEGY_TEMPLATES };
