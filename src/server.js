#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { getDb, getOrCreateProject, searchAll } from './db.js';

const server = new McpServer({
  name: 'ProjectPulse',
  version: '1.0.0',
});

// --- Tool: search_memory ---
server.tool(
  'search_memory',
  'Search across all project memory — commits, decisions, session logs. Use this to find what was decided, what changed, or what happened.',
  { query: z.string().describe('Natural language search query') },
  async ({ query }) => {
    const results = searchAll(query);
    const total = results.commits.length + results.decisions.length + results.sessions.length;
    if (total === 0) {
      return { content: [{ type: 'text', text: `No results found for "${query}".` }] };
    }

    let text = `## Search results for "${query}"\n\n`;

    if (results.decisions.length > 0) {
      text += `### Decisions (${results.decisions.length})\n`;
      for (const d of results.decisions) {
        text += `- **${d.title}** (${d.project_name})\n  Chose: ${d.chose}\n  Why: ${d.why}\n`;
        if (d.alternatives) text += `  Alternatives: ${d.alternatives}\n`;
        text += '\n';
      }
    }

    if (results.sessions.length > 0) {
      text += `### Sessions (${results.sessions.length})\n`;
      for (const s of results.sessions) {
        text += `- **${s.title}** — ${s.date} (${s.project_name})\n`;
        if (s.summary) text += `  ${s.summary.slice(0, 200)}...\n`;
        text += '\n';
      }
    }

    if (results.commits.length > 0) {
      text += `### Commits (${results.commits.length})\n`;
      for (const c of results.commits) {
        text += `- \`${c.hash.slice(0, 8)}\` ${c.message} — ${c.date.slice(0, 10)} (${c.project_name})\n`;
      }
    }

    return { content: [{ type: 'text', text }] };
  }
);

// --- Tool: get_file_history ---
server.tool(
  'get_file_history',
  'Get the change history for a specific file across all ingested projects.',
  { file_path: z.string().describe('File path to search for (partial match supported)') },
  async ({ file_path }) => {
    const db = getDb();
    const changes = db.prepare(`
      SELECT fc.*, c.hash, c.message, c.date, c.author, p.name as project_name
      FROM file_changes fc
      JOIN commits c ON c.id = fc.commit_id
      JOIN projects p ON p.id = c.project_id
      WHERE fc.file_path LIKE ?
      ORDER BY c.date DESC LIMIT 50
    `).all(`%${file_path}%`);

    if (changes.length === 0) {
      return { content: [{ type: 'text', text: `No history found for "${file_path}".` }] };
    }

    let text = `## File history: ${file_path} (${changes.length} changes)\n\n`;
    for (const ch of changes) {
      text += `- \`${ch.hash.slice(0, 8)}\` ${ch.date.slice(0, 10)} — ${ch.message} (+${ch.insertions}/-${ch.deletions}) by ${ch.author}\n`;
    }
    return { content: [{ type: 'text', text }] };
  }
);

// --- Tool: list_decisions ---
server.tool(
  'list_decisions',
  'List all recorded decisions for a project, or search decisions by keyword.',
  {
    project: z.string().optional().describe('Project name filter (optional)'),
    keyword: z.string().optional().describe('Keyword to filter decisions (optional)'),
  },
  async ({ project, keyword }) => {
    const db = getDb();
    let query = `
      SELECT d.*, p.name as project_name FROM decisions d
      JOIN projects p ON p.id = d.project_id
      WHERE 1=1
    `;
    const params = [];
    if (project) { query += ' AND p.name LIKE ?'; params.push(`%${project}%`); }
    if (keyword) { query += ' AND (d.title LIKE ? OR d.chose LIKE ? OR d.why LIKE ?)'; params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`); }
    query += ' ORDER BY d.recorded_at DESC LIMIT 50';

    const decisions = db.prepare(query).all(...params);
    if (decisions.length === 0) {
      return { content: [{ type: 'text', text: 'No decisions found.' }] };
    }

    let text = `## Decisions (${decisions.length})\n\n`;
    for (const d of decisions) {
      text += `### ${d.title} (${d.project_name})\n`;
      text += `- **Chose:** ${d.chose}\n`;
      text += `- **Why:** ${d.why}\n`;
      if (d.alternatives) text += `- **Alternatives:** ${d.alternatives}\n`;
      if (d.source_file) text += `- *Source:* ${d.source_file}\n`;
      text += '\n';
    }
    return { content: [{ type: 'text', text }] };
  }
);

// --- Tool: project_summary ---
server.tool(
  'project_summary',
  'Get an overview of a project: recent commits, active files, open questions, key decisions.',
  { project: z.string().describe('Project name') },
  async ({ project }) => {
    const db = getDb();
    const proj = db.prepare('SELECT * FROM projects WHERE name LIKE ?').get(`%${project}%`);
    if (!proj) {
      return { content: [{ type: 'text', text: `Project "${project}" not found. Available: ${db.prepare('SELECT name FROM projects').all().map(p => p.name).join(', ')}` }] };
    }

    const commitCount = db.prepare('SELECT COUNT(*) as n FROM commits WHERE project_id = ?').get(proj.id).n;
    const recentCommits = db.prepare('SELECT * FROM commits WHERE project_id = ? ORDER BY date DESC LIMIT 10').all(proj.id);
    const decisions = db.prepare('SELECT * FROM decisions WHERE project_id = ? ORDER BY recorded_at DESC LIMIT 5').all(proj.id);
    const sessions = db.prepare('SELECT * FROM sessions WHERE project_id = ? ORDER BY date DESC LIMIT 5').all(proj.id);
    const openQuestions = db.prepare("SELECT * FROM questions WHERE project_id = ? AND status = 'open' ORDER BY recorded_at DESC LIMIT 10").all(proj.id);

    // Hot files — most frequently changed
    const hotFiles = db.prepare(`
      SELECT fc.file_path, COUNT(*) as changes, SUM(fc.insertions) as total_ins, SUM(fc.deletions) as total_del
      FROM file_changes fc
      JOIN commits c ON c.id = fc.commit_id
      WHERE c.project_id = ?
      GROUP BY fc.file_path
      ORDER BY changes DESC LIMIT 10
    `).all(proj.id);

    let text = `## ${proj.name}\n`;
    text += `**Path:** ${proj.path}\n`;
    text += `**Total commits:** ${commitCount}\n`;
    text += `**Last ingested:** ${proj.last_ingested_at || 'never'}\n\n`;

    if (recentCommits.length > 0) {
      text += `### Recent Commits\n`;
      for (const c of recentCommits) {
        text += `- \`${c.hash.slice(0, 8)}\` ${c.date.slice(0, 10)} — ${c.message}\n`;
      }
      text += '\n';
    }

    if (hotFiles.length > 0) {
      text += `### Hot Files (most changed)\n`;
      for (const f of hotFiles) {
        text += `- \`${f.file_path}\` — ${f.changes} changes (+${f.total_ins}/-${f.total_del})\n`;
      }
      text += '\n';
    }

    if (decisions.length > 0) {
      text += `### Recent Decisions\n`;
      for (const d of decisions) {
        text += `- **${d.title}:** ${d.chose}\n`;
      }
      text += '\n';
    }

    if (openQuestions.length > 0) {
      text += `### Open Questions\n`;
      for (const q of openQuestions) {
        text += `- ${q.question}\n`;
      }
      text += '\n';
    }

    if (sessions.length > 0) {
      text += `### Recent Sessions\n`;
      for (const s of sessions) {
        text += `- **${s.title}** — ${s.date}\n`;
      }
    }

    return { content: [{ type: 'text', text }] };
  }
);

// --- Tool: list_projects ---
server.tool(
  'list_projects',
  'List all ingested projects with basic stats.',
  {},
  async () => {
    const db = getDb();
    const projects = db.prepare(`
      SELECT p.*,
        (SELECT COUNT(*) FROM commits WHERE project_id = p.id) as commit_count,
        (SELECT COUNT(*) FROM decisions WHERE project_id = p.id) as decision_count,
        (SELECT COUNT(*) FROM sessions WHERE project_id = p.id) as session_count
      FROM projects p ORDER BY p.name
    `).all();

    if (projects.length === 0) {
      return { content: [{ type: 'text', text: 'No projects ingested yet. Run: `npx projectpulse-ingest /path/to/repo`' }] };
    }

    let text = `## Ingested Projects (${projects.length})\n\n`;
    text += '| Project | Commits | Decisions | Sessions | Last Ingested |\n';
    text += '|---------|---------|-----------|----------|---------------|\n';
    for (const p of projects) {
      text += `| ${p.name} | ${p.commit_count} | ${p.decision_count} | ${p.session_count} | ${p.last_ingested_at || 'never'} |\n`;
    }
    return { content: [{ type: 'text', text }] };
  }
);

// --- Tool: open_questions ---
server.tool(
  'open_questions',
  'List all open questions across projects — unresolved decisions, next steps, blockers.',
  { project: z.string().optional().describe('Filter by project name') },
  async ({ project }) => {
    const db = getDb();
    let query = `
      SELECT q.*, p.name as project_name FROM questions q
      JOIN projects p ON p.id = q.project_id
      WHERE q.status = 'open'
    `;
    const params = [];
    if (project) { query += ' AND p.name LIKE ?'; params.push(`%${project}%`); }
    query += ' ORDER BY q.recorded_at DESC LIMIT 30';

    const questions = db.prepare(query).all(...params);
    if (questions.length === 0) {
      return { content: [{ type: 'text', text: 'No open questions.' }] };
    }

    let text = `## Open Questions (${questions.length})\n\n`;
    for (const q of questions) {
      text += `- [${q.project_name}] ${q.question}\n`;
      if (q.context) text += `  *Context:* ${q.context}\n`;
      if (q.source_file) text += `  *Source:* ${q.source_file}\n`;
    }
    return { content: [{ type: 'text', text }] };
  }
);

// Start server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch(console.error);
