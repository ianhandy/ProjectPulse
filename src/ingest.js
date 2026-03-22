#!/usr/bin/env node
import { execSync } from 'child_process';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { join, basename, resolve } from 'path';
import { getDb, getOrCreateProject } from './db.js';

/**
 * Ingest a git repo into ProjectPulse's memory.
 * Usage: node src/ingest.js /path/to/repo [--sessions path/to/sessions/]
 */

const repoPath = resolve(process.argv[2] || '.');
const sessionsFlag = process.argv.indexOf('--sessions');
const sessionsDir = sessionsFlag !== -1 ? resolve(process.argv[sessionsFlag + 1]) : null;

if (!existsSync(join(repoPath, '.git'))) {
  console.error(`Not a git repo: ${repoPath}`);
  process.exit(1);
}

const repoName = basename(repoPath);
console.log(`Ingesting ${repoName} from ${repoPath}...`);

const project = getOrCreateProject(repoPath, repoName);
const db = getDb();

// --- Git log ingestion ---
const lastCommit = db.prepare(
  'SELECT hash FROM commits WHERE project_id = ? ORDER BY date DESC LIMIT 1'
).get(project.id);

const sinceArg = lastCommit ? `${lastCommit.hash}..HEAD` : '';
let logOutput;
try {
  const args = ['git', '-C', repoPath, 'log'];
  if (sinceArg) args.push(sinceArg);
  args.push('--format=%H|%an|%aI|%s', '--shortstat');
  logOutput = execSync(args.map(a => `'${a.replace(/'/g, "'\\''")}'`).join(' '),
    { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, shell: '/bin/bash' }
  );
} catch {
  logOutput = '';
}

const insertCommit = db.prepare(`
  INSERT OR IGNORE INTO commits (project_id, hash, author, date, message, files_changed, insertions, deletions)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);

const insertFileChange = db.prepare(`
  INSERT INTO file_changes (commit_id, file_path, change_type, insertions, deletions)
  VALUES (?, ?, ?, ?, ?)
`);

let commitCount = 0;
const lines = logOutput.split('\n').filter(l => l.trim());
let currentCommit = null;

for (const line of lines) {
  if (line.includes('|')) {
    const parts = line.split('|');
    if (parts.length >= 4) {
      currentCommit = {
        hash: parts[0],
        author: parts[1],
        date: parts[2],
        message: parts.slice(3).join('|'),
        files: 0, ins: 0, del: 0
      };
    }
  } else if (currentCommit && line.includes('file')) {
    const filesMatch = line.match(/(\d+) file/);
    const insMatch = line.match(/(\d+) insertion/);
    const delMatch = line.match(/(\d+) deletion/);
    currentCommit.files = filesMatch ? parseInt(filesMatch[1]) : 0;
    currentCommit.ins = insMatch ? parseInt(insMatch[1]) : 0;
    currentCommit.del = delMatch ? parseInt(delMatch[1]) : 0;

    // Insert
    const info = insertCommit.run(
      project.id, currentCommit.hash, currentCommit.author,
      currentCommit.date, currentCommit.message,
      currentCommit.files, currentCommit.ins, currentCommit.del
    );
    if (info.changes > 0) {
      commitCount++;
      // Get file-level diff
      try {
        const diffStat = execSync(
          `git -C "${repoPath}" diff-tree --no-commit-id -r --numstat ${currentCommit.hash}`,
          { encoding: 'utf8' }
        );
        for (const dl of diffStat.split('\n').filter(l => l.trim())) {
          const [ins, del, ...pathParts] = dl.split('\t');
          const filePath = pathParts.join('\t');
          if (filePath) {
            insertFileChange.run(
              info.lastInsertRowid, filePath, 'modified',
              ins === '-' ? 0 : parseInt(ins),
              del === '-' ? 0 : parseInt(del)
            );
          }
        }
      } catch { /* skip binary diffs */ }
    }
    currentCommit = null;
  } else if (currentCommit && !line.includes('file')) {
    // Commit with no stat line (e.g. empty commit) — flush it
    insertCommit.run(
      project.id, currentCommit.hash, currentCommit.author,
      currentCommit.date, currentCommit.message, 0, 0, 0
    );
    commitCount++;
    currentCommit = null;
  }
}

// Flush last commit if pending
if (currentCommit) {
  insertCommit.run(
    project.id, currentCommit.hash, currentCommit.author,
    currentCommit.date, currentCommit.message, 0, 0, 0
  );
  commitCount++;
}

console.log(`  Ingested ${commitCount} new commits.`);

// --- Session log ingestion ---
if (sessionsDir && existsSync(sessionsDir)) {
  const insertSession = db.prepare(`
    INSERT OR REPLACE INTO sessions (project_id, date, title, summary, source_file, keywords)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const insertDecision = db.prepare(`
    INSERT INTO decisions (project_id, title, chose, why, alternatives, source_file)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const insertQuestion = db.prepare(`
    INSERT INTO questions (project_id, question, context, source_file)
    VALUES (?, ?, ?, ?)
  `);

  let sessionCount = 0;
  const files = readdirSync(sessionsDir).filter(f => f.endsWith('.md'));

  for (const file of files) {
    const content = readFileSync(join(sessionsDir, file), 'utf8');
    const dateMatch = file.match(/^(\d{4}-\d{2}-\d{2})/);
    const date = dateMatch ? dateMatch[1] : 'unknown';

    // Parse title
    const titleMatch = content.match(/^#\s+\d{4}-\d{2}-\d{2}\s*[—–-]\s*(.+)/m);
    const title = titleMatch ? titleMatch[1].trim() : file.replace('.md', '');

    // Parse keywords
    const kwMatch = content.match(/\*\*Keywords?:\*\*\s*(.+)/i);
    const keywords = kwMatch ? kwMatch[1].trim() : '';

    // Summary = first few lines of "What I Did"
    const whatMatch = content.match(/## What I Did\n([\s\S]*?)(?=\n##|$)/);
    const summary = whatMatch ? whatMatch[1].trim().slice(0, 500) : '';

    insertSession.run(project.id, date, title, summary, file, keywords);
    sessionCount++;

    // Parse decisions
    const decisionBlocks = content.matchAll(/### Decision:\s*(.+)\n([\s\S]*?)(?=\n###|\n##|$)/g);
    for (const [, decTitle, body] of decisionBlocks) {
      const chose = body.match(/\*\*Chose:\*\*\s*(.+)/)?.[1]?.trim() || '';
      const why = body.match(/\*\*Why:\*\*\s*(.+)/)?.[1]?.trim() || '';
      const alts = body.match(/\*\*Alternatives considered:\*\*\s*(.+)/)?.[1]?.trim() || '';
      insertDecision.run(project.id, decTitle.trim(), chose, why, alts, file);
    }

    // Parse open questions
    const questionsSection = content.match(/## Open Questions[^\n]*\n([\s\S]*?)(?=\n##|$)/);
    if (questionsSection) {
      const qLines = questionsSection[1].match(/[-*]\s+(.+)/g);
      if (qLines) {
        for (const q of qLines) {
          insertQuestion.run(project.id, q.replace(/^[-*]\s+/, ''), '', file);
        }
      }
    }
  }
  console.log(`  Ingested ${sessionCount} session logs.`);
}

// Update last ingested
db.prepare("UPDATE projects SET last_ingested_at = datetime('now') WHERE id = ?").run(project.id);
console.log('Done.');
