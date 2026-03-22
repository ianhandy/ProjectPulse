#!/usr/bin/env node
import { createServer } from 'http';
import { getDb } from './db.js';

const PORT = process.env.PORT || 3333;

function getStats() {
  const db = getDb();
  const projects = db.prepare(`
    SELECT p.*,
      (SELECT COUNT(*) FROM commits WHERE project_id = p.id) as commit_count,
      (SELECT COUNT(*) FROM decisions WHERE project_id = p.id) as decision_count,
      (SELECT COUNT(*) FROM sessions WHERE project_id = p.id) as session_count,
      (SELECT MAX(date) FROM commits WHERE project_id = p.id) as last_commit_date
    FROM projects p ORDER BY last_commit_date DESC
  `).all();

  const totalCommits = db.prepare('SELECT COUNT(*) as n FROM commits').get().n;
  const totalDecisions = db.prepare('SELECT COUNT(*) as n FROM decisions').get().n;
  const totalSessions = db.prepare('SELECT COUNT(*) as n FROM sessions').get().n;
  const totalFiles = db.prepare('SELECT COUNT(DISTINCT file_path) as n FROM file_changes').get().n;

  const recentCommits = db.prepare(`
    SELECT c.*, p.name as project_name FROM commits c
    JOIN projects p ON p.id = c.project_id
    ORDER BY c.date DESC LIMIT 30
  `).all();

  const hotFiles = db.prepare(`
    SELECT fc.file_path, COUNT(*) as changes,
      SUM(fc.insertions) as total_ins, SUM(fc.deletions) as total_del,
      p.name as project_name
    FROM file_changes fc
    JOIN commits c ON c.id = fc.commit_id
    JOIN projects p ON p.id = c.project_id
    GROUP BY fc.file_path, p.name
    ORDER BY changes DESC LIMIT 20
  `).all();

  const decisions = db.prepare(`
    SELECT d.*, p.name as project_name FROM decisions d
    JOIN projects p ON p.id = d.project_id
    ORDER BY d.recorded_at DESC LIMIT 20
  `).all();

  const openQuestions = db.prepare(`
    SELECT q.*, p.name as project_name FROM questions q
    JOIN projects p ON p.id = q.project_id
    WHERE q.status = 'open'
    ORDER BY q.recorded_at DESC LIMIT 20
  `).all();

  // Activity heatmap — commits per day for last 90 days
  const activity = db.prepare(`
    SELECT DATE(date) as day, COUNT(*) as count
    FROM commits
    WHERE date >= datetime('now', '-90 days')
    GROUP BY DATE(date)
    ORDER BY day
  `).all();

  // Commit velocity — commits per week for last 12 weeks
  const velocity = db.prepare(`
    SELECT strftime('%Y-W%W', date) as week, COUNT(*) as count
    FROM commits
    WHERE date >= datetime('now', '-84 days')
    GROUP BY week
    ORDER BY week
  `).all();

  return { projects, totalCommits, totalDecisions, totalSessions, totalFiles, recentCommits, hotFiles, decisions, openQuestions, activity, velocity };
}

function searchData(query) {
  const db = getDb();
  const ftsQuery = query.split(/\s+/).filter(w => w.length > 0).map(w => `"${w.replace(/"/g, '')}"`).join(' OR ');
  if (!ftsQuery) return { commits: [], decisions: [], sessions: [] };

  let commits = [], decisions = [], sessions = [];
  try {
    commits = db.prepare(`
      SELECT c.*, p.name as project_name FROM commits_fts f
      JOIN commits c ON c.id = f.rowid
      JOIN projects p ON p.id = c.project_id
      WHERE commits_fts MATCH ? ORDER BY c.date DESC LIMIT 20
    `).all(ftsQuery);
  } catch {}
  try {
    decisions = db.prepare(`
      SELECT d.*, p.name as project_name FROM decisions_fts f
      JOIN decisions d ON d.id = f.rowid
      JOIN projects p ON p.id = d.project_id
      WHERE decisions_fts MATCH ? ORDER BY d.recorded_at DESC LIMIT 20
    `).all(ftsQuery);
  } catch {}
  try {
    sessions = db.prepare(`
      SELECT s.*, p.name as project_name FROM sessions_fts f
      JOIN sessions s ON s.id = f.rowid
      JOIN projects p ON p.id = s.project_id
      WHERE sessions_fts MATCH ? ORDER BY s.date DESC LIMIT 20
    `).all(ftsQuery);
  } catch {}

  return { commits, decisions, sessions };
}

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === '/api/stats') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getStats()));
    return;
  }

  if (url.pathname === '/api/search') {
    const q = url.searchParams.get('q') || '';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(searchData(q)));
    return;
  }

  // Serve the dashboard HTML
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(DASHBOARD_HTML);
});

server.listen(PORT, () => {
  console.log(`ProjectPulse dashboard: http://localhost:${PORT}`);
});

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>ProjectPulse — Project Memory</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@300;400;500;600;700&family=Inter:wght@300;400;500;600;700&display=swap');

  :root {
    --bg-deep: #241200;
    --bg-dark: #1A0D00;
    --bg-card: #2D1800;
    --bg-card-hover: #3A2200;
    --gold: #DDC165;
    --gold-light: #FFE9A3;
    --gold-dim: #8B7A3E;
    --orange: #E5591C;
    --orange-glow: #FF7A3D;
    --text: #E8DCC8;
    --text-dim: #9B8E7A;
    --text-muted: #6B5F4E;
    --border: #3D2A10;
    --success: #4ADE80;
    --danger: #F87171;
  }

  * { margin: 0; padding: 0; box-sizing: border-box; }

  body {
    background: var(--bg-deep);
    color: var(--text);
    font-family: 'Inter', system-ui, sans-serif;
    min-height: 100vh;
    overflow-x: hidden;
  }

  /* Ambient glow background */
  body::before {
    content: '';
    position: fixed;
    top: -50%;
    left: -50%;
    width: 200%;
    height: 200%;
    background: radial-gradient(ellipse at 30% 20%, rgba(221,193,101,0.03) 0%, transparent 50%),
                radial-gradient(ellipse at 70% 80%, rgba(229,89,28,0.02) 0%, transparent 50%);
    pointer-events: none;
    z-index: 0;
  }

  .container {
    max-width: 1400px;
    margin: 0 auto;
    padding: 0 24px;
    position: relative;
    z-index: 1;
  }

  /* Header */
  header {
    padding: 32px 0 24px;
    border-bottom: 1px solid var(--border);
    margin-bottom: 32px;
  }

  .header-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 24px;
    flex-wrap: wrap;
  }

  .logo {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .logo-icon {
    width: 40px;
    height: 40px;
    position: relative;
  }

  .logo-icon .pulse-ring {
    position: absolute;
    width: 100%;
    height: 100%;
    border: 2px solid var(--gold);
    border-radius: 50%;
    animation: pulse-ring 2s ease-out infinite;
  }

  .logo-icon .pulse-ring:nth-child(2) { animation-delay: 0.5s; }
  .logo-icon .pulse-ring:nth-child(3) { animation-delay: 1s; }

  .logo-icon .pulse-core {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: 12px;
    height: 12px;
    background: var(--gold);
    border-radius: 50%;
    box-shadow: 0 0 12px var(--gold), 0 0 24px rgba(221,193,101,0.3);
  }

  @keyframes pulse-ring {
    0% { transform: scale(0.5); opacity: 1; }
    100% { transform: scale(1.2); opacity: 0; }
  }

  h1 {
    font-size: 24px;
    font-weight: 700;
    color: var(--gold);
    letter-spacing: -0.5px;
  }

  h1 span {
    color: var(--text-dim);
    font-weight: 400;
  }

  /* Search */
  .search-box {
    position: relative;
    width: 400px;
    max-width: 100%;
  }

  .search-box input {
    width: 100%;
    padding: 10px 16px 10px 40px;
    background: var(--bg-dark);
    border: 1px solid var(--border);
    border-radius: 8px;
    color: var(--text);
    font-family: 'JetBrains Mono', monospace;
    font-size: 13px;
    outline: none;
    transition: all 0.2s;
  }

  .search-box input:focus {
    border-color: var(--gold-dim);
    box-shadow: 0 0 0 3px rgba(221,193,101,0.1);
  }

  .search-box input::placeholder { color: var(--text-muted); }

  .search-box svg {
    position: absolute;
    left: 12px;
    top: 50%;
    transform: translateY(-50%);
    width: 16px;
    height: 16px;
    color: var(--text-muted);
  }

  /* Stats row */
  .stats-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 16px;
    margin-bottom: 32px;
  }

  .stat-card {
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 20px;
    position: relative;
    overflow: hidden;
    transition: all 0.3s;
  }

  .stat-card:hover {
    border-color: var(--gold-dim);
    transform: translateY(-2px);
    box-shadow: 0 8px 24px rgba(0,0,0,0.3);
  }

  .stat-card::after {
    content: '';
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    height: 3px;
    background: linear-gradient(90deg, var(--gold), var(--orange));
    opacity: 0;
    transition: opacity 0.3s;
  }

  .stat-card:hover::after { opacity: 1; }

  .stat-label {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 1.5px;
    color: var(--text-muted);
    margin-bottom: 8px;
  }

  .stat-value {
    font-size: 32px;
    font-weight: 700;
    color: var(--gold);
    font-family: 'JetBrains Mono', monospace;
  }

  .stat-sub {
    font-size: 12px;
    color: var(--text-dim);
    margin-top: 4px;
  }

  /* Grid layout */
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 24px;
    margin-bottom: 32px;
  }

  @media (max-width: 900px) {
    .grid { grid-template-columns: 1fr; }
  }

  .grid-full { grid-column: 1 / -1; }

  /* Cards */
  .card {
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: 12px;
    overflow: hidden;
  }

  .card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 20px;
    border-bottom: 1px solid var(--border);
  }

  .card-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--gold-light);
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .card-badge {
    font-size: 11px;
    background: rgba(221,193,101,0.15);
    color: var(--gold);
    padding: 2px 8px;
    border-radius: 10px;
    font-family: 'JetBrains Mono', monospace;
  }

  .card-body { padding: 16px 20px; }

  /* Activity heatmap */
  .heatmap {
    display: flex;
    gap: 3px;
    flex-wrap: wrap;
    padding: 16px 20px;
  }

  .heatmap-cell {
    width: 14px;
    height: 14px;
    border-radius: 3px;
    background: var(--bg-dark);
    transition: all 0.2s;
    cursor: pointer;
    position: relative;
  }

  .heatmap-cell:hover {
    transform: scale(1.3);
    z-index: 2;
  }

  .heatmap-cell[data-level="1"] { background: rgba(221,193,101,0.2); }
  .heatmap-cell[data-level="2"] { background: rgba(221,193,101,0.4); }
  .heatmap-cell[data-level="3"] { background: rgba(221,193,101,0.6); }
  .heatmap-cell[data-level="4"] { background: var(--gold); box-shadow: 0 0 6px rgba(221,193,101,0.3); }

  .heatmap-cell .tooltip {
    display: none;
    position: absolute;
    bottom: 100%;
    left: 50%;
    transform: translateX(-50%);
    background: var(--bg-dark);
    border: 1px solid var(--border);
    color: var(--text);
    font-size: 11px;
    padding: 4px 8px;
    border-radius: 4px;
    white-space: nowrap;
    pointer-events: none;
    margin-bottom: 4px;
    font-family: 'JetBrains Mono', monospace;
  }

  .heatmap-cell:hover .tooltip { display: block; }

  /* Commit list */
  .commit-list { list-style: none; }

  .commit-item {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 12px 20px;
    border-bottom: 1px solid rgba(61,42,16,0.5);
    transition: background 0.2s;
  }

  .commit-item:hover { background: var(--bg-card-hover); }
  .commit-item:last-child { border-bottom: none; }

  .commit-hash {
    font-family: 'JetBrains Mono', monospace;
    font-size: 12px;
    color: var(--orange);
    background: rgba(229,89,28,0.1);
    padding: 2px 6px;
    border-radius: 4px;
    flex-shrink: 0;
  }

  .commit-msg {
    font-size: 13px;
    color: var(--text);
    flex: 1;
    line-height: 1.4;
  }

  .commit-meta {
    font-size: 11px;
    color: var(--text-muted);
    flex-shrink: 0;
    text-align: right;
    font-family: 'JetBrains Mono', monospace;
  }

  .commit-project {
    font-size: 10px;
    color: var(--gold-dim);
    background: rgba(221,193,101,0.08);
    padding: 1px 6px;
    border-radius: 3px;
    margin-top: 2px;
    display: inline-block;
  }

  /* Hot files */
  .hot-file {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 20px;
    border-bottom: 1px solid rgba(61,42,16,0.5);
    transition: background 0.2s;
  }

  .hot-file:hover { background: var(--bg-card-hover); }
  .hot-file:last-child { border-bottom: none; }

  .hot-bar {
    height: 4px;
    border-radius: 2px;
    background: linear-gradient(90deg, var(--gold), var(--orange));
    flex-shrink: 0;
    min-width: 20px;
    transition: width 0.5s ease;
  }

  .hot-file-path {
    font-family: 'JetBrains Mono', monospace;
    font-size: 12px;
    color: var(--text);
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .hot-file-stats {
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .hot-file-stats .ins { color: var(--success); }
  .hot-file-stats .del { color: var(--danger); }

  /* Decisions */
  .decision-item {
    padding: 14px 20px;
    border-bottom: 1px solid rgba(61,42,16,0.5);
    transition: background 0.2s;
  }

  .decision-item:hover { background: var(--bg-card-hover); }
  .decision-item:last-child { border-bottom: none; }

  .decision-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--gold-light);
    margin-bottom: 6px;
  }

  .decision-chose {
    font-size: 13px;
    color: var(--text);
    margin-bottom: 4px;
  }

  .decision-why {
    font-size: 12px;
    color: var(--text-dim);
    font-style: italic;
  }

  .decision-project {
    font-size: 10px;
    color: var(--gold-dim);
    margin-top: 4px;
  }

  /* Questions */
  .question-item {
    padding: 10px 20px;
    border-bottom: 1px solid rgba(61,42,16,0.5);
    display: flex;
    align-items: flex-start;
    gap: 10px;
  }

  .question-item:last-child { border-bottom: none; }

  .question-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--orange);
    box-shadow: 0 0 6px rgba(229,89,28,0.4);
    flex-shrink: 0;
    margin-top: 5px;
  }

  .question-text {
    font-size: 13px;
    color: var(--text);
    line-height: 1.4;
  }

  .question-project {
    font-size: 10px;
    color: var(--text-muted);
  }

  /* Velocity chart */
  .velocity-chart {
    display: flex;
    align-items: flex-end;
    gap: 8px;
    height: 120px;
    padding: 16px 20px;
  }

  .velocity-bar {
    flex: 1;
    background: linear-gradient(to top, var(--gold), var(--orange));
    border-radius: 4px 4px 0 0;
    min-height: 4px;
    position: relative;
    transition: all 0.5s ease;
    cursor: pointer;
  }

  .velocity-bar:hover {
    filter: brightness(1.2);
    box-shadow: 0 0 12px rgba(221,193,101,0.3);
  }

  .velocity-bar .tooltip {
    display: none;
    position: absolute;
    bottom: 100%;
    left: 50%;
    transform: translateX(-50%);
    background: var(--bg-dark);
    border: 1px solid var(--border);
    color: var(--text);
    font-size: 11px;
    padding: 4px 8px;
    border-radius: 4px;
    white-space: nowrap;
    pointer-events: none;
    margin-bottom: 4px;
    font-family: 'JetBrains Mono', monospace;
  }

  .velocity-bar:hover .tooltip { display: block; }

  /* Projects list */
  .project-item {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 14px 20px;
    border-bottom: 1px solid rgba(61,42,16,0.5);
    transition: background 0.2s;
  }

  .project-item:hover { background: var(--bg-card-hover); }
  .project-item:last-child { border-bottom: none; }

  .project-name {
    font-size: 14px;
    font-weight: 600;
    color: var(--gold-light);
    flex: 1;
  }

  .project-stat {
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    color: var(--text-dim);
    text-align: center;
    min-width: 60px;
  }

  .project-stat strong {
    display: block;
    font-size: 16px;
    color: var(--text);
  }

  /* Search results overlay */
  .search-results {
    display: none;
    position: fixed;
    inset: 0;
    background: rgba(26,13,0,0.9);
    backdrop-filter: blur(8px);
    z-index: 100;
    overflow-y: auto;
    padding: 80px 24px 24px;
  }

  .search-results.active { display: block; }

  .search-results-inner {
    max-width: 800px;
    margin: 0 auto;
  }

  .search-results h2 {
    color: var(--gold);
    font-size: 18px;
    margin-bottom: 20px;
  }

  .search-close {
    position: fixed;
    top: 24px;
    right: 24px;
    background: none;
    border: 1px solid var(--border);
    color: var(--text);
    padding: 8px 16px;
    border-radius: 6px;
    cursor: pointer;
    font-family: 'JetBrains Mono', monospace;
    font-size: 12px;
    z-index: 101;
  }

  .search-close:hover { border-color: var(--gold-dim); }

  .search-section { margin-bottom: 24px; }
  .search-section h3 {
    color: var(--gold-dim);
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 1.5px;
    margin-bottom: 12px;
  }

  /* Empty state */
  .empty-state {
    text-align: center;
    padding: 48px 24px;
    color: var(--text-muted);
  }

  .empty-state h3 {
    font-size: 18px;
    color: var(--text-dim);
    margin-bottom: 12px;
  }

  .empty-state code {
    display: inline-block;
    background: var(--bg-dark);
    padding: 8px 16px;
    border-radius: 6px;
    font-family: 'JetBrains Mono', monospace;
    font-size: 13px;
    color: var(--gold);
    margin-top: 12px;
  }

  /* Loading shimmer */
  .loading {
    background: linear-gradient(90deg, var(--bg-card) 25%, var(--bg-card-hover) 50%, var(--bg-card) 75%);
    background-size: 200% 100%;
    animation: shimmer 1.5s infinite;
    height: 200px;
    border-radius: 12px;
  }

  @keyframes shimmer {
    0% { background-position: 200% 0; }
    100% { background-position: -200% 0; }
  }

  /* Scrollbar */
  ::-webkit-scrollbar { width: 8px; }
  ::-webkit-scrollbar-track { background: var(--bg-deep); }
  ::-webkit-scrollbar-thumb { background: var(--border); border-radius: 4px; }
  ::-webkit-scrollbar-thumb:hover { background: var(--gold-dim); }

  footer {
    text-align: center;
    padding: 24px;
    color: var(--text-muted);
    font-size: 12px;
    border-top: 1px solid var(--border);
    margin-top: 32px;
  }

  footer a { color: var(--gold-dim); text-decoration: none; }
  footer a:hover { color: var(--gold); }
</style>
</head>
<body>

<div class="container">
  <header>
    <div class="header-top">
      <div class="logo">
        <div class="logo-icon">
          <div class="pulse-ring"></div>
          <div class="pulse-ring"></div>
          <div class="pulse-ring"></div>
          <div class="pulse-core"></div>
        </div>
        <h1>ProjectPulse <span>— project memory</span></h1>
      </div>
      <div class="search-box">
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
        </svg>
        <input type="text" id="search" placeholder="Search memory... (commits, decisions, sessions)" />
      </div>
    </div>
  </header>

  <div id="content">
    <div class="loading"></div>
  </div>
</div>

<div class="search-results" id="searchResults">
  <button class="search-close" onclick="closeSearch()">ESC to close</button>
  <div class="search-results-inner" id="searchResultsInner"></div>
</div>

<script>
  let data = null;

  async function load() {
    const res = await fetch('/api/stats');
    data = await res.json();
    render();
  }

  function render() {
    if (!data || data.totalCommits === 0) {
      document.getElementById('content').innerHTML = \`
        <div class="empty-state">
          <h3>No projects ingested yet</h3>
          <p>Run the ingest command to populate your project memory:</p>
          <code>node src/ingest.js /path/to/your/repo</code>
          <p style="margin-top:12px">Add session logs with:</p>
          <code>node src/ingest.js /path/to/repo --sessions /path/to/sessions/</code>
        </div>
      \`;
      return;
    }

    const html = \`
      <div class="stats-row">
        <div class="stat-card">
          <div class="stat-label">Projects</div>
          <div class="stat-value">\${data.projects.length}</div>
          <div class="stat-sub">tracked repositories</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Commits</div>
          <div class="stat-value">\${data.totalCommits.toLocaleString()}</div>
          <div class="stat-sub">total indexed</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Decisions</div>
          <div class="stat-value">\${data.totalDecisions}</div>
          <div class="stat-sub">recorded choices</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Sessions</div>
          <div class="stat-value">\${data.totalSessions}</div>
          <div class="stat-sub">coding sessions</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Files</div>
          <div class="stat-value">\${data.totalFiles.toLocaleString()}</div>
          <div class="stat-sub">unique files touched</div>
        </div>
      </div>

      <div class="grid">
        \${renderActivityCard()}
        \${renderVelocityCard()}
        \${renderCommitsCard()}
        \${renderHotFilesCard()}
        \${renderDecisionsCard()}
        \${renderQuestionsCard()}
        \${renderProjectsCard()}
      </div>

      <footer>
        ProjectPulse — persistent project memory for AI coding sessions &middot;
        <a href="https://github.com/ianhandy/ProjectPulse">GitHub</a>
      </footer>
    \`;
    document.getElementById('content').innerHTML = html;
  }

  function renderActivityCard() {
    if (!data.activity.length) return '';
    const maxCount = Math.max(...data.activity.map(a => a.count), 1);
    const activityMap = {};
    data.activity.forEach(a => activityMap[a.day] = a.count);

    // Build 90 days of cells
    let cells = '';
    const today = new Date();
    for (let i = 89; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const key = d.toISOString().split('T')[0];
      const count = activityMap[key] || 0;
      const level = count === 0 ? 0 : Math.min(4, Math.ceil((count / maxCount) * 4));
      cells += \`<div class="heatmap-cell" data-level="\${level}"><span class="tooltip">\${key}: \${count} commits</span></div>\`;
    }

    return \`
      <div class="card grid-full">
        <div class="card-header">
          <div class="card-title">Activity (90 days)</div>
          <span class="card-badge">\${data.activity.reduce((s,a) => s + a.count, 0)} commits</span>
        </div>
        <div class="heatmap">\${cells}</div>
      </div>
    \`;
  }

  function renderVelocityCard() {
    if (!data.velocity.length) return '';
    const maxV = Math.max(...data.velocity.map(v => v.count), 1);
    const bars = data.velocity.map(v => {
      const h = Math.max(4, (v.count / maxV) * 100);
      return \`<div class="velocity-bar" style="height:\${h}%"><span class="tooltip">\${v.week}: \${v.count} commits</span></div>\`;
    }).join('');

    return \`
      <div class="card grid-full">
        <div class="card-header">
          <div class="card-title">Commit Velocity (12 weeks)</div>
        </div>
        <div class="velocity-chart">\${bars}</div>
      </div>
    \`;
  }

  function renderCommitsCard() {
    const items = data.recentCommits.slice(0, 15).map(c => \`
      <li class="commit-item">
        <span class="commit-hash">\${c.hash.slice(0,8)}</span>
        <div>
          <div class="commit-msg">\${esc(c.message)}</div>
          <span class="commit-project">\${esc(c.project_name)}</span>
        </div>
        <span class="commit-meta">\${c.date.slice(0,10)}</span>
      </li>
    \`).join('');

    return \`
      <div class="card">
        <div class="card-header">
          <div class="card-title">Recent Commits</div>
          <span class="card-badge">\${data.recentCommits.length}</span>
        </div>
        <ul class="commit-list">\${items}</ul>
      </div>
    \`;
  }

  function renderHotFilesCard() {
    if (!data.hotFiles.length) return '';
    const maxChanges = Math.max(...data.hotFiles.map(f => f.changes), 1);
    const items = data.hotFiles.slice(0, 12).map(f => {
      const w = Math.max(20, (f.changes / maxChanges) * 120);
      return \`
        <div class="hot-file">
          <div class="hot-bar" style="width:\${w}px"></div>
          <span class="hot-file-path" title="\${esc(f.file_path)}">\${esc(f.file_path)}</span>
          <span class="hot-file-stats">\${f.changes}x <span class="ins">+\${f.total_ins}</span>/<span class="del">-\${f.total_del}</span></span>
        </div>
      \`;
    }).join('');

    return \`
      <div class="card">
        <div class="card-header">
          <div class="card-title">Hot Files</div>
          <span class="card-badge">most changed</span>
        </div>
        \${items}
      </div>
    \`;
  }

  function renderDecisionsCard() {
    if (!data.decisions.length) return '';
    const items = data.decisions.slice(0, 8).map(d => \`
      <div class="decision-item">
        <div class="decision-title">\${esc(d.title)}</div>
        \${d.chose ? \`<div class="decision-chose">Chose: \${esc(d.chose)}</div>\` : ''}
        \${d.why ? \`<div class="decision-why">"\${esc(d.why)}"</div>\` : ''}
        <div class="decision-project">\${esc(d.project_name)}</div>
      </div>
    \`).join('');

    return \`
      <div class="card">
        <div class="card-header">
          <div class="card-title">Decisions</div>
          <span class="card-badge">\${data.totalDecisions}</span>
        </div>
        \${items}
      </div>
    \`;
  }

  function renderQuestionsCard() {
    if (!data.openQuestions.length) return '';
    const items = data.openQuestions.slice(0, 10).map(q => \`
      <div class="question-item">
        <div class="question-dot"></div>
        <div>
          <div class="question-text">\${esc(q.question)}</div>
          <div class="question-project">\${esc(q.project_name)}</div>
        </div>
      </div>
    \`).join('');

    return \`
      <div class="card">
        <div class="card-header">
          <div class="card-title">Open Questions</div>
          <span class="card-badge">\${data.openQuestions.length} open</span>
        </div>
        \${items}
      </div>
    \`;
  }

  function renderProjectsCard() {
    const items = data.projects.map(p => \`
      <div class="project-item">
        <span class="project-name">\${esc(p.name)}</span>
        <div class="project-stat"><strong>\${p.commit_count}</strong>commits</div>
        <div class="project-stat"><strong>\${p.decision_count}</strong>decisions</div>
        <div class="project-stat"><strong>\${p.session_count}</strong>sessions</div>
      </div>
    \`).join('');

    return \`
      <div class="card grid-full">
        <div class="card-header">
          <div class="card-title">Projects</div>
          <span class="card-badge">\${data.projects.length} tracked</span>
        </div>
        \${items}
      </div>
    \`;
  }

  function esc(s) {
    if (!s) return '';
    return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  // Search
  let searchTimeout;
  const searchInput = document.getElementById('search');
  const searchResults = document.getElementById('searchResults');
  const searchResultsInner = document.getElementById('searchResultsInner');

  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimeout);
    const q = searchInput.value.trim();
    if (q.length < 2) { closeSearch(); return; }
    searchTimeout = setTimeout(() => doSearch(q), 300);
  });

  async function doSearch(q) {
    const res = await fetch('/api/search?q=' + encodeURIComponent(q));
    const results = await res.json();
    const total = results.commits.length + results.decisions.length + results.sessions.length;

    if (total === 0) {
      searchResultsInner.innerHTML = \`<h2>No results for "\${esc(q)}"</h2>\`;
      searchResults.classList.add('active');
      return;
    }

    let html = \`<h2>Results for "\${esc(q)}" (\${total} matches)</h2>\`;

    if (results.decisions.length) {
      html += '<div class="search-section"><h3>Decisions</h3>';
      results.decisions.forEach(d => {
        html += \`<div class="decision-item">
          <div class="decision-title">\${esc(d.title)}</div>
          \${d.chose ? \`<div class="decision-chose">Chose: \${esc(d.chose)}</div>\` : ''}
          \${d.why ? \`<div class="decision-why">"\${esc(d.why)}"</div>\` : ''}
          <div class="decision-project">\${esc(d.project_name)}</div>
        </div>\`;
      });
      html += '</div>';
    }

    if (results.sessions.length) {
      html += '<div class="search-section"><h3>Sessions</h3>';
      results.sessions.forEach(s => {
        html += \`<div class="decision-item">
          <div class="decision-title">\${esc(s.title)}</div>
          <div class="decision-chose">\${s.date} — \${esc(s.project_name)}</div>
          \${s.summary ? \`<div class="decision-why">\${esc(s.summary.slice(0,200))}</div>\` : ''}
        </div>\`;
      });
      html += '</div>';
    }

    if (results.commits.length) {
      html += '<div class="search-section"><h3>Commits</h3><ul class="commit-list">';
      results.commits.forEach(c => {
        html += \`<li class="commit-item">
          <span class="commit-hash">\${c.hash.slice(0,8)}</span>
          <div><div class="commit-msg">\${esc(c.message)}</div><span class="commit-project">\${esc(c.project_name)}</span></div>
          <span class="commit-meta">\${c.date.slice(0,10)}</span>
        </li>\`;
      });
      html += '</ul></div>';
    }

    searchResultsInner.innerHTML = html;
    searchResults.classList.add('active');
  }

  function closeSearch() {
    searchResults.classList.remove('active');
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSearch();
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && document.activeElement !== searchInput) {
      e.preventDefault();
      searchInput.focus();
    }
  });

  load();
</script>
</body>
</html>`;
