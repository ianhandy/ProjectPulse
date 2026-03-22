import Database from 'better-sqlite3';
import { existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { homedir } from 'os';

const DATA_DIR = join(homedir(), '.projectpulse');
if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = join(DATA_DIR, 'memory.db');

let _db;

export function getDb() {
  if (_db) return _db;
  _db = new Database(DB_PATH);
  _db.pragma('journal_mode = WAL');
  _db.pragma('foreign_keys = ON');
  migrate(_db);
  return _db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      last_ingested_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS commits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      hash TEXT NOT NULL,
      author TEXT,
      date TEXT NOT NULL,
      message TEXT NOT NULL,
      files_changed INTEGER DEFAULT 0,
      insertions INTEGER DEFAULT 0,
      deletions INTEGER DEFAULT 0,
      UNIQUE(project_id, hash)
    );

    CREATE TABLE IF NOT EXISTS file_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      commit_id INTEGER NOT NULL REFERENCES commits(id),
      file_path TEXT NOT NULL,
      change_type TEXT NOT NULL,
      insertions INTEGER DEFAULT 0,
      deletions INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      title TEXT NOT NULL,
      chose TEXT,
      why TEXT,
      alternatives TEXT,
      source_file TEXT,
      recorded_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      date TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT,
      source_file TEXT,
      keywords TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      question TEXT NOT NULL,
      status TEXT DEFAULT 'open',
      context TEXT,
      source_file TEXT,
      recorded_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_commits_project ON commits(project_id, date);
    CREATE INDEX IF NOT EXISTS idx_file_changes_commit ON file_changes(commit_id);
    CREATE INDEX IF NOT EXISTS idx_file_changes_path ON file_changes(file_path);
    CREATE INDEX IF NOT EXISTS idx_decisions_project ON decisions(project_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id, date);
  `);

  // FTS5 for full-text search
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS commits_fts USING fts5(
      message, content=commits, content_rowid=id
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS decisions_fts USING fts5(
      title, chose, why, alternatives, content=decisions, content_rowid=id
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS sessions_fts USING fts5(
      title, summary, keywords, content=sessions, content_rowid=id
    );
  `);

  // Triggers to keep FTS in sync
  const triggers = [
    { table: 'commits', fts: 'commits_fts', cols: 'message' },
    { table: 'decisions', fts: 'decisions_fts', cols: 'title, chose, why, alternatives' },
    { table: 'sessions', fts: 'sessions_fts', cols: 'title, summary, keywords' },
  ];

  for (const { table, fts, cols } of triggers) {
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS ${table}_ai AFTER INSERT ON ${table} BEGIN
        INSERT INTO ${fts}(rowid, ${cols}) VALUES (new.id, ${cols.split(',').map(c => `new.${c.trim()}`).join(', ')});
      END;
    `);
  }
}

export function getOrCreateProject(path, name) {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM projects WHERE path = ?').get(path);
  if (existing) return existing;
  const info = db.prepare('INSERT INTO projects (path, name) VALUES (?, ?)').run(path, name);
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(info.lastInsertRowid);
}

export function searchAll(query) {
  const db = getDb();
  const results = { commits: [], decisions: [], sessions: [] };

  const ftsQuery = query.split(/\s+/).map(w => `"${w}"`).join(' OR ');

  results.commits = db.prepare(`
    SELECT c.*, p.name as project_name FROM commits_fts f
    JOIN commits c ON c.id = f.rowid
    JOIN projects p ON p.id = c.project_id
    WHERE commits_fts MATCH ?
    ORDER BY c.date DESC LIMIT 20
  `).all(ftsQuery);

  results.decisions = db.prepare(`
    SELECT d.*, p.name as project_name FROM decisions_fts f
    JOIN decisions d ON d.id = f.rowid
    JOIN projects p ON p.id = d.project_id
    WHERE decisions_fts MATCH ?
    ORDER BY d.recorded_at DESC LIMIT 20
  `).all(ftsQuery);

  results.sessions = db.prepare(`
    SELECT s.*, p.name as project_name FROM sessions_fts f
    JOIN sessions s ON s.id = f.rowid
    JOIN projects p ON p.id = s.project_id
    WHERE sessions_fts MATCH ?
    ORDER BY s.date DESC LIMIT 20
  `).all(ftsQuery);

  return results;
}
