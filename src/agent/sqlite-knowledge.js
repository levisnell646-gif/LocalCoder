'use strict';

// SQLite-backed persistent knowledge store for LocalCoder.
//
// Replaces and extends the flat-JSON experience/project memory with:
//   - Full-text search (FTS5) over lesson text
//   - O(1) fingerprint lookups
//   - Atomic upserts
//   - Soft-delete / outdated marking
//   - Per-category confidence weighting
//   - Compatible read/write API mirroring ExperienceStore + ProjectMemoryStore
//
// Requires better-sqlite3 (native binding, no async I/O needed).
// Falls back gracefully if the module is unavailable.

const path = require('node:path');
const crypto = require('node:crypto');

let Database = null;
function getDatabase() {
  if (!Database) {
    try { Database = require('better-sqlite3'); }
    catch { Database = null; }
  }
  return Database;
}

const SCHEMA_VERSION = 1;

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS experiences (
  id              TEXT PRIMARY KEY,
  fingerprint     TEXT NOT NULL UNIQUE,
  category        TEXT NOT NULL,
  failure_sig     TEXT NOT NULL,
  root_cause      TEXT NOT NULL,
  correction_sum  TEXT NOT NULL,
  correction_meth TEXT,
  correction_paths TEXT,          -- JSON array
  failed_approaches TEXT,         -- JSON array
  verification    TEXT NOT NULL,  -- JSON
  source          TEXT,
  task_id         TEXT,
  request_text    TEXT,
  confidence      REAL NOT NULL DEFAULT 0.5,
  success_count   INTEGER NOT NULL DEFAULT 1,
  failure_count   INTEGER NOT NULL DEFAULT 0,
  reuse_count     INTEGER NOT NULL DEFAULT 0,
  verification_count INTEGER NOT NULL DEFAULT 1,
  outdated        INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_exp_category ON experiences (category, outdated);
CREATE INDEX IF NOT EXISTS idx_exp_fingerprint ON experiences (fingerprint);
CREATE INDEX IF NOT EXISTS idx_exp_updated ON experiences (updated_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS experiences_fts USING fts5(
  id UNINDEXED,
  category,
  failure_sig,
  root_cause,
  correction_sum,
  content='experiences',
  content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS exp_ai AFTER INSERT ON experiences BEGIN
  INSERT INTO experiences_fts (rowid, id, category, failure_sig, root_cause, correction_sum)
  VALUES (new.rowid, new.id, new.category, new.failure_sig, new.root_cause, new.correction_sum);
END;

CREATE TRIGGER IF NOT EXISTS exp_au AFTER UPDATE ON experiences BEGIN
  INSERT INTO experiences_fts (experiences_fts, rowid, id, category, failure_sig, root_cause, correction_sum)
  VALUES ('delete', old.rowid, old.id, old.category, old.failure_sig, old.root_cause, old.correction_sum);
  INSERT INTO experiences_fts (rowid, id, category, failure_sig, root_cause, correction_sum)
  VALUES (new.rowid, new.id, new.category, new.failure_sig, new.root_cause, new.correction_sum);
END;

CREATE TRIGGER IF NOT EXISTS exp_ad AFTER DELETE ON experiences BEGIN
  INSERT INTO experiences_fts (experiences_fts, rowid, id, category, failure_sig, root_cause, correction_sum)
  VALUES ('delete', old.rowid, old.id, old.category, old.failure_sig, old.root_cause, old.correction_sum);
END;

CREATE TABLE IF NOT EXISTS project_memory (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  kind       TEXT NOT NULL,
  text_hash  TEXT NOT NULL,
  text       TEXT NOT NULL,
  source     TEXT,
  tags       TEXT,            -- JSON array
  outdated   INTEGER NOT NULL DEFAULT 0,
  reuse_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, text_hash)
);

CREATE INDEX IF NOT EXISTS idx_pm_project ON project_memory (project_id, kind, outdated);
CREATE INDEX IF NOT EXISTS idx_pm_hash ON project_memory (text_hash);

CREATE VIRTUAL TABLE IF NOT EXISTS pm_fts USING fts5(
  id UNINDEXED,
  kind,
  text,
  content='project_memory',
  content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS pm_ai AFTER INSERT ON project_memory BEGIN
  INSERT INTO pm_fts (rowid, id, kind, text) VALUES (new.rowid, new.id, new.kind, new.text);
END;
CREATE TRIGGER IF NOT EXISTS pm_au AFTER UPDATE ON project_memory BEGIN
  INSERT INTO pm_fts (pm_fts, rowid, id, kind, text) VALUES ('delete', old.rowid, old.id, old.kind, old.text);
  INSERT INTO pm_fts (rowid, id, kind, text) VALUES (new.rowid, new.id, new.kind, new.text);
END;
CREATE TRIGGER IF NOT EXISTS pm_ad AFTER DELETE ON project_memory BEGIN
  INSERT INTO pm_fts (pm_fts, rowid, id, kind, text) VALUES ('delete', old.rowid, old.id, old.kind, old.text);
END;

CREATE TABLE IF NOT EXISTS benchmark_results (
  id          TEXT PRIMARY KEY,
  task_id     TEXT,
  suite       TEXT,
  task_type   TEXT,
  model       TEXT,
  outcome     TEXT NOT NULL,     -- verified | partial | failed | false_success
  verified    INTEGER NOT NULL DEFAULT 0,
  wall_ms     INTEGER,
  tokens      INTEGER,
  components  TEXT,              -- JSON array of active components
  notes       TEXT,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bench_outcome ON benchmark_results (outcome, created_at);
CREATE INDEX IF NOT EXISTS idx_bench_suite ON benchmark_results (suite, created_at);
`;

class KnowledgeDB {
  constructor(filePath) {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
      throw new Error('KnowledgeDB requires an absolute file path.');
    }
    this.filePath = filePath;
    this._db = null;
  }

  _open() {
    if (this._db) return this._db;
    const DB = getDatabase();
    if (!DB) throw new Error('better-sqlite3 is not available; install it to use KnowledgeDB.');
    const { mkdirSync } = require('node:fs');
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    this._db = new DB(this.filePath);
    // Apply schema (idempotent)
    this._db.exec(SCHEMA_SQL);
    // Check/set version
    const vrow = this._db.prepare("SELECT value FROM schema_meta WHERE key='version'").get();
    if (!vrow) {
      this._db.prepare("INSERT INTO schema_meta (key, value) VALUES ('version', ?)").run(String(SCHEMA_VERSION));
    }
    return this._db;
  }

  get isAvailable() { return Boolean(getDatabase()); }

  close() { if (this._db) { this._db.close(); this._db = null; } }

  // ── Experience operations ────────────────────────────────────────────────

  recordExperience(raw) {
    const db = this._open();
    const now = new Date().toISOString();
    // Normalize to flat fields
    const rec = {
      id: raw.id || crypto.randomUUID(),
      fingerprint: raw.fingerprint || _fingerprint(raw.category, raw.failureSignature, raw.rootCause, raw.correction?.summary),
      category: String(raw.category || '').slice(0, 80),
      failure_sig: String(raw.failureSignature || '').slice(0, 300),
      root_cause: String(raw.rootCause || '').slice(0, 500),
      correction_sum: String(raw.correction?.summary || '').slice(0, 600),
      correction_meth: String(raw.correction?.method || '').slice(0, 160) || null,
      correction_paths: JSON.stringify(Array.isArray(raw.correction?.paths) ? raw.correction.paths.slice(0, 12) : []),
      failed_approaches: JSON.stringify(Array.isArray(raw.failedApproaches) ? raw.failedApproaches.slice(0, 12) : []),
      verification: JSON.stringify(raw.verification || { passed: true }),
      source: String(raw.source || 'agent-runtime').slice(0, 80),
      task_id: raw.taskId ? String(raw.taskId).slice(0, 120) : null,
      request_text: raw.request ? String(raw.request).slice(0, 2000) : null,
      confidence: Number(raw.confidence) || 0.5,
      success_count: 1,
      failure_count: 0,
      reuse_count: 0,
      verification_count: 1,
      outdated: 0,
      created_at: now,
      updated_at: now
    };

    const existing = db.prepare('SELECT * FROM experiences WHERE fingerprint = ?').get(rec.fingerprint);
    if (existing) {
      // Upsert: increment counters, merge paths and failed approaches
      const existingPaths = _jsonParse(existing.correction_paths, []);
      const newPaths = _jsonParse(rec.correction_paths, []);
      const mergedPaths = [...new Set([...existingPaths, ...newPaths])].slice(0, 12);

      const existingApproaches = _jsonParse(existing.failed_approaches, []);
      const newApproaches = _jsonParse(rec.failed_approaches, []);
      const mergedApproaches = _mergeApproaches(existingApproaches, newApproaches);

      const newSuccessCount = (existing.success_count || 0) + 1;
      const newVerCount = (existing.verification_count || 1) + 1;
      const newConfidence = _computeConfidence(newSuccessCount, existing.failure_count || 0, newVerCount);

      db.prepare(`UPDATE experiences SET
        correction_paths = ?, failed_approaches = ?, verification = ?,
        success_count = ?, verification_count = ?, confidence = ?,
        updated_at = ?, outdated = 0
        WHERE fingerprint = ?
      `).run(
        JSON.stringify(mergedPaths), JSON.stringify(mergedApproaches),
        rec.verification, newSuccessCount, newVerCount, newConfidence,
        now, rec.fingerprint
      );
      return { saved: true, updated: true, duplicate: true, id: existing.id, fingerprint: rec.fingerprint, confidence: newConfidence };
    }

    db.prepare(`INSERT INTO experiences
      (id, fingerprint, category, failure_sig, root_cause, correction_sum, correction_meth,
       correction_paths, failed_approaches, verification, source, task_id, request_text,
       confidence, success_count, failure_count, reuse_count, verification_count, outdated,
       created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      rec.id, rec.fingerprint, rec.category, rec.failure_sig, rec.root_cause,
      rec.correction_sum, rec.correction_meth, rec.correction_paths,
      rec.failed_approaches, rec.verification, rec.source, rec.task_id,
      rec.request_text, rec.confidence, rec.success_count, rec.failure_count,
      rec.reuse_count, rec.verification_count, rec.outdated, rec.created_at, rec.updated_at
    );
    return { saved: true, updated: false, duplicate: false, id: rec.id, fingerprint: rec.fingerprint, confidence: rec.confidence };
  }

  retrieveExperiences({ category = '', failureSignature = '', query = '', limit = 3 } = {}) {
    const db = this._open();
    const maxResults = Math.max(1, Math.min(typeof limit === 'number' ? limit : 3, 8));
    const rows = new Map();

    // FTS search
    const searchText = [category, failureSignature, query].filter(Boolean).join(' ').slice(0, 500);
    if (searchText.trim()) {
      try {
        const ftsQuery = searchText.trim().split(/\s+/).filter(w => w.length >= 3)
          .map(w => w.replace(/[^a-zA-Z0-9_-]/g, '')).filter(Boolean).join(' OR ');
        if (ftsQuery) {
          const ftsRows = db.prepare(`
            SELECT e.* FROM experiences e
            JOIN experiences_fts f ON e.id = f.id
            WHERE f.experiences_fts MATCH ? AND e.outdated = 0
            ORDER BY rank LIMIT 20
          `).all(ftsQuery);
          for (const r of ftsRows) rows.set(r.id, { row: r, score: 10 });
        }
      } catch {}
    }

    // Category exact match (supplement FTS)
    if (category) {
      const catRows = db.prepare(
        'SELECT * FROM experiences WHERE category = ? AND outdated = 0 ORDER BY confidence DESC, updated_at DESC LIMIT 10'
      ).all(category.toLowerCase().replace(/[^a-z0-9_-]/g, '-'));
      for (const r of catRows) {
        const existing = rows.get(r.id);
        if (existing) existing.score += 4;
        else rows.set(r.id, { row: r, score: 4 });
      }
    }

    // If nothing found yet, fall back to recent high-confidence
    if (rows.size === 0) {
      const fallback = db.prepare(
        'SELECT * FROM experiences WHERE outdated = 0 ORDER BY confidence DESC, updated_at DESC LIMIT ?'
      ).all(maxResults);
      for (const r of fallback) rows.set(r.id, { row: r, score: 0.5 });
    }

    return [...rows.values()]
      .sort((a, b) => b.score - a.score || String(b.row.updated_at).localeCompare(String(a.row.updated_at)))
      .slice(0, maxResults)
      .map(({ row }) => _rowToExperience(row));
  }

  recordExperienceReuse(id, { success = true } = {}) {
    const db = this._open();
    const now = new Date().toISOString();
    const row = db.prepare('SELECT * FROM experiences WHERE id = ?').get(id);
    if (!row) throw new Error('Experience not found: ' + id);
    const newSuccess = (row.success_count || 0) + (success ? 1 : 0);
    const newFailure = (row.failure_count || 0) + (success ? 0 : 1);
    const newReuse = (row.reuse_count || 0) + 1;
    const newConf = _computeConfidence(newSuccess, newFailure, row.verification_count || 1);
    db.prepare(`UPDATE experiences SET success_count=?, failure_count=?, reuse_count=?, confidence=?, updated_at=? WHERE id=?`)
      .run(newSuccess, newFailure, newReuse, newConf, now, id);
    return { id, reuseCount: newReuse, confidence: newConf };
  }

  // ── Project memory operations ─────────────────────────────────────────────

  rememberFact({ projectId, kind = 'fact', text, source = 'agent', tags = [] } = {}) {
    const db = this._open();
    if (!projectId || !text) throw new Error('projectId and text are required.');
    const hash = crypto.createHash('sha256').update(String(text)).digest('hex');
    const now = new Date().toISOString();
    const existing = db.prepare('SELECT * FROM project_memory WHERE project_id=? AND text_hash=?').get(projectId, hash);
    if (existing) {
      db.prepare('UPDATE project_memory SET reuse_count=reuse_count+1, updated_at=?, outdated=0 WHERE id=?').run(now, existing.id);
      return { saved: true, duplicate: true, id: existing.id };
    }
    const id = crypto.randomUUID();
    db.prepare(`INSERT INTO project_memory (id, project_id, kind, text_hash, text, source, tags, outdated, reuse_count, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,0,0,?,?)`).run(
      id, String(projectId).slice(0, 200), String(kind).slice(0, 40), hash,
      String(text).slice(0, 4000), String(source).slice(0, 80),
      JSON.stringify(Array.isArray(tags) ? tags.slice(0, 20) : []),
      now, now
    );
    return { saved: true, duplicate: false, id };
  }

  recallFacts({ projectId, query = '', kind = null, limit = 5 } = {}) {
    const db = this._open();
    if (!projectId) throw new Error('projectId is required.');
    const max = Math.max(1, Math.min(typeof limit === 'number' ? limit : 5, 20));

    // FTS search
    const searchText = String(query || '').trim().slice(0, 500);
    const rows = new Map();
    if (searchText) {
      try {
        const ftsQuery = searchText.split(/\s+/).filter(w => w.length >= 3)
          .map(w => w.replace(/[^a-zA-Z0-9_-]/g, '')).filter(Boolean).join(' OR ');
        if (ftsQuery) {
          const ftsRows = db.prepare(`
            SELECT pm.* FROM project_memory pm
            JOIN pm_fts f ON pm.id = f.id
            WHERE f.pm_fts MATCH ? AND pm.project_id = ? AND pm.outdated = 0
            ${kind ? 'AND pm.kind = ?' : ''}
            ORDER BY rank LIMIT 20
          `).all(...(kind ? [ftsQuery, projectId, kind] : [ftsQuery, projectId]));
          for (const r of ftsRows) rows.set(r.id, r);
        }
      } catch {}
    }

    // Recency fallback
    if (rows.size < max) {
      const extra = db.prepare(`
        SELECT * FROM project_memory
        WHERE project_id = ? AND outdated = 0 ${kind ? 'AND kind = ?' : ''}
        ORDER BY reuse_count DESC, updated_at DESC LIMIT ?
      `).all(...(kind ? [projectId, kind, max * 2] : [projectId, max * 2]));
      for (const r of extra) if (!rows.has(r.id)) rows.set(r.id, r);
    }

    return [...rows.values()].slice(0, max).map(r => ({
      id: r.id,
      kind: r.kind,
      text: r.text,
      source: r.source,
      tags: _jsonParse(r.tags, []),
      reuseCount: r.reuse_count,
      updatedAt: r.updated_at
    }));
  }

  // ── Benchmark recording ───────────────────────────────────────────────────

  recordBenchmark({ taskId = null, suite = 'default', taskType = 'unknown', model = 'unknown',
    outcome, verified = false, wallMs = null, tokens = null, components = [], notes = '' } = {}) {
    const db = this._open();
    const id = crypto.randomUUID();
    db.prepare(`INSERT INTO benchmark_results
      (id, task_id, suite, task_type, model, outcome, verified, wall_ms, tokens, components, notes, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, taskId, String(suite).slice(0, 80), String(taskType).slice(0, 80),
      String(model).slice(0, 80), String(outcome).slice(0, 40), verified ? 1 : 0,
      typeof wallMs === 'number' ? wallMs : null, typeof tokens === 'number' ? tokens : null,
      JSON.stringify(Array.isArray(components) ? components : []),
      String(notes || '').slice(0, 500), new Date().toISOString()
    );
    return { id };
  }

  getBenchmarkSummary({ suite = null, since = null } = {}) {
    const db = this._open();
    let sql = 'SELECT outcome, verified, task_type, model, wall_ms, tokens FROM benchmark_results WHERE 1=1';
    const params = [];
    if (suite) { sql += ' AND suite = ?'; params.push(suite); }
    if (since) { sql += ' AND created_at >= ?'; params.push(since); }
    const rows = db.prepare(sql).all(...params);
    const totals = { total: rows.length, verified: 0, partial: 0, failed: 0, false_success: 0, avgWallMs: 0, avgTokens: 0 };
    for (const r of rows) {
      if (r.outcome === 'verified') totals.verified++;
      else if (r.outcome === 'partial') totals.partial++;
      else if (r.outcome === 'false_success') totals.false_success++;
      else totals.failed++;
      if (r.wall_ms) totals.avgWallMs += r.wall_ms;
      if (r.tokens) totals.avgTokens += r.tokens;
    }
    if (rows.length) {
      totals.avgWallMs = Math.round(totals.avgWallMs / rows.length);
      totals.avgTokens = Math.round(totals.avgTokens / rows.length);
    }
    totals.verifiedRate = rows.length ? Number((totals.verified / rows.length).toFixed(3)) : null;
    return totals;
  }

  // ── Migration from JSON ───────────────────────────────────────────────────

  migrateFromJSON(entries) {
    if (!Array.isArray(entries) || !entries.length) return { migrated: 0, skipped: 0 };
    let migrated = 0;
    let skipped = 0;
    const db = this._open();
    const insert = db.transaction((entries) => {
      for (const entry of entries) {
        try {
          if (!entry || entry.verification?.passed !== true) { skipped++; continue; }
          this.recordExperience(entry);
          migrated++;
        } catch { skipped++; }
      }
    });
    insert(entries);
    return { migrated, skipped };
  }

  stats() {
    const db = this._open();
    return {
      experiences: db.prepare('SELECT COUNT(*) as n FROM experiences WHERE outdated=0').get().n,
      experiencesOutdated: db.prepare('SELECT COUNT(*) as n FROM experiences WHERE outdated=1').get().n,
      projectFacts: db.prepare('SELECT COUNT(*) as n FROM project_memory WHERE outdated=0').get().n,
      benchmarks: db.prepare('SELECT COUNT(*) as n FROM benchmark_results').get().n
    };
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function _fingerprint(category, failureSig, rootCause, correctionSummary) {
  const normalized = [category, failureSig, rootCause, correctionSummary]
    .map(v => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())
    .join('|');
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

function _computeConfidence(successes, failures, verificationCount) {
  let c = 0.5 + Math.min(0.2, successes * 0.04) + Math.min(0.1, verificationCount * 0.02);
  c -= Math.min(0.35, failures * 0.08);
  return Number(Math.max(0.05, Math.min(0.99, c)).toFixed(3));
}

function _jsonParse(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

function _mergeApproaches(existing, incoming) {
  const seen = new Set(existing.map(a => String(a.approach || a).toLowerCase()));
  const merged = [...existing];
  for (const a of incoming) {
    const key = String(a.approach || a).toLowerCase();
    if (!seen.has(key)) { seen.add(key); merged.push(a); }
  }
  return merged.slice(-12);
}

function _rowToExperience(row) {
  return {
    id: row.id,
    category: row.category,
    failureSignature: row.failure_sig,
    rootCause: row.root_cause,
    correction: {
      summary: row.correction_sum,
      method: row.correction_meth || '',
      paths: _jsonParse(row.correction_paths, [])
    },
    failedApproaches: _jsonParse(row.failed_approaches, []),
    verification: _jsonParse(row.verification, { passed: true }),
    confidence: row.confidence,
    reuseCount: row.reuse_count || 0,
    successCount: row.success_count || 0,
    failureCount: row.failure_count || 0,
    updatedAt: row.updated_at,
    createdAt: row.created_at
  };
}

// ── Singleton factory ─────────────────────────────────────────────────────────

let _singleton = null;
function getKnowledgeDB(filePath) {
  if (!_singleton) {
    if (!filePath) throw new Error('A file path is required the first time getKnowledgeDB is called.');
    _singleton = new KnowledgeDB(filePath);
  }
  return _singleton;
}

module.exports = { KnowledgeDB, getKnowledgeDB };
