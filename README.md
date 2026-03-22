# ProjectPulse

**Persistent project memory for AI coding sessions.**

Every Claude Code / Cursor session boots with zero knowledge of prior work. ProjectPulse solves this by maintaining a queryable index of your git history, session decisions, and open questions — accessible via MCP or a web dashboard.

## Quick Start

```bash
# Install
npm install

# Ingest a repo
node src/ingest.js /path/to/your/repo

# Ingest with session logs
node src/ingest.js /path/to/repo --sessions /path/to/session-logs/

# Launch dashboard
node src/dashboard.js
# → http://localhost:3333
```

## MCP Server

Add to your Claude Code config (`.claude/settings.json`):

```json
{
  "mcpServers": {
    "projectpulse": {
      "command": "node",
      "args": ["/path/to/ProjectPulse/src/server.js"]
    }
  }
}
```

### Tools

| Tool | Description |
|------|-------------|
| `search_memory` | Full-text search across commits, decisions, and sessions |
| `get_file_history` | Change history for a specific file |
| `list_decisions` | Browse recorded architectural decisions |
| `project_summary` | Overview: recent commits, hot files, open questions |
| `list_projects` | All ingested projects with stats |
| `open_questions` | Unresolved questions across projects |

## How It Works

1. **Ingest** — `node src/ingest.js` parses git log, session markdown files, and decision records into SQLite with FTS5 full-text search
2. **Query** — MCP tools let any AI assistant search your project memory naturally
3. **Visualize** — The web dashboard shows activity heatmaps, commit velocity, hot files, and decisions

## Data Storage

All data is stored locally at `~/.projectpulse/memory.db` (SQLite). Nothing leaves your machine.

## License

MIT
