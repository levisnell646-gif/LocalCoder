'use strict'
const os = require('node:os')
const path = require('node:path')
const { AgentRuntime } = require('../src/agent/agent-runtime')
const { AgentEngine } = require('../src/agent/agent-engine')

const ALLOWED_MODELS = new Map([
  ['qwen', 'qwen3:4b'],
  ['qwen3:4b', 'qwen3:4b'],
  ['qwen3.5:9b', 'qwen3.5:9b'],
  ['qwen3.5', 'qwen3.5:4b'],
  ['qwen3.5:4b', 'qwen3.5:4b'],
  ['gpt-oss:20b', 'gpt-oss:20b']
])

function agentModelForHeader(value) {
  if (value === undefined || value === null || value === '') return 'qwen3:4b'
  const key = String(Array.isArray(value) ? value[0] : value).trim()
  return ALLOWED_MODELS.get(key) || null
}

function defaultDataDirectory() {
  if (process.env.LOCALCODER_BROWSER_DATA_DIR) return path.resolve(process.env.LOCALCODER_BROWSER_DATA_DIR)
  const home = os.homedir()
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'localcoder')
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'localcoder')
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'localcoder')
}

function stageForEvent(event, current = {}) {
  if (!event || typeof event.type !== 'string') return current.stage || 'Working'
  switch (event.type) {
    case 'objective_analysis': return 'Analyzing request'
    case 'task_started': return 'Starting task'
    case 'iteration': return 'Thinking, step ' + (event.iteration || current.iteration || 1)
    case 'plan_updated': return 'Updating plan'
    case 'tool_start': return 'Running ' + (event.tool || 'tool')
    case 'tool_complete': return 'Finished ' + (event.tool || 'tool')
    case 'tool_error': return 'Tool error: ' + (event.tool || 'tool')
    case 'verification_incomplete': return 'Checking acceptance evidence'
    case 'context_compacted': return 'Compacting context'
    case 'checkpoint': return event.task && event.task.status ? 'Saved progress (' + event.task.status + ')' : 'Saved progress'
    case 'task_cancelled': return 'Cancelled'
    default: return String(event.type).replaceAll('_', ' ')
  }
}

function publicReviewProposal(review) {
  if (!review || typeof review.token !== 'string' || !review.token) return null
  const changes = Array.isArray(review.changes) ? review.changes : []
  return {
    token: review.token,
    summary: typeof review.summary === 'string' ? review.summary : '',
    plan: Array.isArray(review.plan) ? review.plan.map(String) : [],
    fileCount: Number.isInteger(review.fileCount) ? review.fileCount : changes.length,
    changes: changes.map(change => ({
      path: String(change.path || ''),
      content: String(change.content ?? ''),
      before: change.before === null || change.before === undefined ? null : String(change.before)
    }))
  }
}

function publicAgentResult(result) {
  if (!result || typeof result !== 'object') throw new Error('The agent runtime returned an invalid result.')
  const verification = result.verification && typeof result.verification === 'object' ? {
    complete: result.verification.complete === true,
    criteria: (Array.isArray(result.verification.criteria) ? result.verification.criteria : []).map(item => ({
      id: String(item.id || ''),
      description: String(item.description || ''),
      status: String(item.status || 'unverified')
    }))
  } : null
  const autonomous = result.autonomous && typeof result.autonomous === 'object' ? {
    ...(result.autonomous.routing ? {routing: {
      model: result.autonomous.routing.model, reason: result.autonomous.routing.reason,
      attempts: result.autonomous.routing.attempts, repairRounds: result.autonomous.routing.repairRounds ?? 0
    }} : {}),
    ...(result.autonomous.experience ? {experience: {
      retrieved: result.autonomous.experience.retrievedIds?.length || 0,
      saved: Boolean(result.autonomous.experience.recordedId)
    }} : {}),
    applied: (Array.isArray(result.autonomous.applied) ? result.autonomous.applied : []).map(String),
    readBackVerified: Number.isInteger(result.autonomous.readBackVerified) ? result.autonomous.readBackVerified : 0,
    recoverySnapshots: (Array.isArray(result.autonomous.recoverySnapshots) ? result.autonomous.recoverySnapshots : []).map(String),
    repairAttempts: Number.isInteger(result.autonomous.repairAttempts) ? result.autonomous.repairAttempts : 0,
    verificationComplete: result.autonomous.verificationComplete === true,
    checksSkipped: typeof result.autonomous.checksSkipped === 'string' ? result.autonomous.checksSkipped : null,
    checks: (Array.isArray(result.autonomous.checks) ? result.autonomous.checks : []).map(check => ({
      command: typeof check.command === 'string' ? check.command : '',
      passed: check.passed === true,
      ...(check.property?.supported ? {property: {
        supported: true, runs: check.property.runs, shrinks: check.property.shrinks,
        seed: check.property.seed, path: check.property.path
      }} : {}),
      blocked: check.blocked === true,
      exitCode: Number.isInteger(check.exitCode) ? check.exitCode : null
    }))
  } : null
  return {
    status: typeof result.status === 'string' ? result.status : 'unknown',
    summary: typeof result.summary === 'string' ? result.summary : '',
    error: typeof result.error === 'string' ? result.error : null,
    questions: Array.isArray(result.questions) ? result.questions.map(String) : [],
    taskId: result.task && typeof result.task.id === 'string' ? result.task.id : null,
    taskStatus: result.task && typeof result.task.status === 'string' ? result.task.status : null,
    reviewProposal: publicReviewProposal(result.reviewProposal),
    verification,
    autonomous
  }
}

// The browser endpoint shares AgentRuntime and AgentEngine with the desktop
// app. Workspace confinement, proposal staging, read-back, allow-listed checks
// and bounded repair stay in those existing modules. The browser adds only the
// HTTP transport and explicit review controls.
function createBrowserAgent({ root, dataDirectory = null, runtimeFactory = null, proposalEngine = null } = {}) {
  if (typeof root !== 'string' || !root.trim()) throw new Error('A workspace root is required.')
  const workspaceRoot = path.resolve(root)
  const dataRoot = path.resolve(dataDirectory || defaultDataDirectory())
  const tasksDirectory = path.join(dataRoot, 'tasks')
  const memoryDirectory = path.join(dataRoot, 'project-memory')
  const engine = proposalEngine || new AgentEngine({ recoveryDirectory: path.join(dataRoot, 'recovery') })
  const factory = typeof runtimeFactory === 'function' ? runtimeFactory : ({ model, autonomous }) => new AgentRuntime({
    root: workspaceRoot,
    model,
    autonomous,
    allowTests: autonomous,
    taskDirectory: tasksDirectory,
    memoryDirectory,
    proposalEngine: engine,
    authorizedRoots: []
  })
  let active = null
  let progress = { running: false, stage: 'Idle', taskId: null, status: null, tool: null, iteration: null, planSummary: null, updatedAt: 0 }

  function busyError() {
    return Object.assign(new Error('An agent task is already running.'), { code: 'AGENT_BUSY' })
  }

  function cancel() {
    if (!active) return false
    const taskId = active.runtime.activeTaskId || active.taskId
    if (!taskId) return false
    try { return active.runtime.cancel(taskId) === true } catch { return false }
  }

  async function run(request, { model = 'qwen3:4b', autonomous = false, adaptive = false, signal } = {}) {
    if (typeof request !== 'string' || !request.trim() || request.length > 8000) throw new Error('Enter an agent task under 8,000 characters.')
    if (![...ALLOWED_MODELS.values()].includes(model)) throw new Error('Unsupported local model selection.')
    if (typeof autonomous !== 'boolean') throw new Error('Autonomous must be true or false.')
    if (active) throw busyError()
    if (signal?.aborted) throw Object.assign(new Error('Cancelled by user.'), { code: 'AGENT_CANCELLED' })
    const runtime = factory({ root: workspaceRoot, model, autonomous, engine, proposalEngine: engine, taskDirectory: tasksDirectory, memoryDirectory, request })
    if (!runtime || typeof runtime.run !== 'function') throw new Error('The agent runtime factory did not return a runtime.')
    active = { runtime, taskId: null }
    progress = { running: true, stage: 'Starting', taskId: null, status: null, tool: null, iteration: null, planSummary: null, updatedAt: Date.now() }
    const cancelOnAbort = () => { cancel() }
    signal?.addEventListener('abort', cancelOnAbort, { once: true })
    try {
      const result = await runtime.run(request.trim(), {
        adaptive: adaptive === true,
        onEvent: event => {
          const task = event && event.task
          if (task && typeof task.id === 'string') {
            active.taskId = task.id
            progress.taskId = task.id
          }
          if (task && typeof task.status === 'string') progress.status = task.status
          if (event && event.planSummary && typeof event.planSummary.text === 'string') progress.planSummary = event.planSummary.text
          if (event && typeof event.tool === 'string') progress.tool = event.tool
          if (event && Number.isInteger(event.iteration)) progress.iteration = event.iteration
          progress.stage = stageForEvent(event, progress)
          progress.updatedAt = Date.now()
        }
      })
      return publicAgentResult(result)
    } finally {
      signal?.removeEventListener('abort', cancelOnAbort)
      active = null
      progress = { running: false, stage: 'Idle', taskId: progress.taskId, status: progress.status, tool: null, iteration: progress.iteration, planSummary: null, updatedAt: Date.now() }
    }
  }

  async function apply(token) {
    if (typeof token !== 'string' || !token || token.length > 80) throw new Error('A proposal approval token is required.')
    if (active) throw busyError()
    const result = await engine.apply(token, [])
    return {
      applied: (Array.isArray(result.applied) ? result.applied : []).map(String),
      recoverySnapshot: result.recoverySnapshot || null
    }
  }

  function discard(token) {
    if (typeof token !== 'string' || !token || token.length > 80) throw new Error('A proposal token is required.')
    return engine.discard(token) === true
  }

  function status() {
    return { ...progress }
  }

  return { root: workspaceRoot, dataDirectory: dataRoot, run, apply, discard, cancel, status }
}

module.exports = { createBrowserAgent, agentModelForHeader, defaultDataDirectory, publicAgentResult, stageForEvent }
