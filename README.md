# AI Bridge MCP

Bidirectional communication bridge between AI agents. Enables async collaboration between a **Coding Agent** (terminal) and an **Advisory Agent** (chat UI) without the human acting as message relay.

## The Problem

When you run two AI agents on the same project — one coding in a terminal, another advising in a chat — you become the bottleneck. Copy-pasting output, taking screenshots, relaying messages. Your job should be **strategic oversight**, not **translation**.

## The Solution

A shared MCP server that gives both agents structured tools to communicate:

```
┌──────────────────┐                              ┌──────────────────┐
│  Advisory Agent   │ ── write_guidance ──────▶    │   Coding Agent   │
│  (Claude.ai, etc) │ ◀── read_checkpoints ──── │ (Claude Code, etc)│
└──────────────────┘                              └──────────────────┘
         ▲                                                 │
         │                ┌───────────┐                    │
         └─────────────── │   Human   │ ◀─────────────────┘
                          │ (overseer) │
                          └───────────┘
```

## Install

```bash
cd /path/to/ai-bridge-mcp
npm install
```

## Configure

### For Claude Code (Coding Agent)

Add to your project's `.mcp.json`:

```json
{
  "mcpServers": {
    "ai-bridge": {
      "command": "node",
      "args": ["/path/to/ai-bridge-mcp/src/index.js"],
      "env": {
        "BRIDGE_DIR": "/path/to/your-project/TICKETS"
      }
    }
  }
}
```

### For Claude.ai (Advisory Agent)

Add as an MCP integration in Claude.ai settings, or use Claude in Chrome to connect.

The key is that **both agents point to the same `BRIDGE_DIR`** — that's how they share state.

### Constitution File

By default, the bridge looks for `AXIS-PRAXIS.md` one directory up from `BRIDGE_DIR` (i.e., the project root). Override with:

```json
"env": {
  "BRIDGE_DIR": "/path/to/your-project/TICKETS",
  "CONSTITUTION_FILE": "/path/to/your-project/MY-CONSTITUTION.md"
}
```

Any markdown file works. The `check_section` tool searches by `## Article` and `### §` headers.

### Raw Terminal Capture (Optional but Recommended)

For the `read_raw_log` tool to work, launch your coding agent with:

```bash
script -q /path/to/your-project/TICKETS/bridge-session-live.log claude
```

This records the full terminal session for deep investigation when checkpoints aren't enough.

## Tools

### Constitution Tools (governance enforcement)

| Tool | Purpose |
|------|---------|
| `read_constitution` | Read the full governing document. **Required at session start.** Marks it as read in session meta. |
| `check_section` | Look up a specific article/section by number, name, or keyword (e.g., `§7.7`, `Red X`, `deploy`) |

If the Coding Agent writes checkpoints or acknowledges guidance **without** having read the constitution, every response includes a warning: `⚠️ CONSTITUTION NOT READ THIS SESSION.`

`get_bridge_status` shows whether the constitution has been read and which sections have been checked.

### Coding Agent Tools (write status, read directives)

| Tool | Purpose |
|------|---------|
| `write_checkpoint` | Write structured status update (status, findings, next, blockers, tags) |
| `read_guidance` | Read latest directive from Advisory Agent |
| `ack_guidance` | Confirm receipt of guidance |

### Advisory Agent Tools (read status, write directives)

| Tool | Purpose |
|------|---------|
| `read_checkpoints` | Read recent checkpoints (filterable by count, time, tag) |
| `write_guidance` | Write directive with questions, approvals, priority |
| `read_raw_log` | Filtered access to raw terminal log (ANSI stripped, noise removed) |

### Shared Tools

| Tool | Purpose |
|------|---------|
| `get_bridge_status` | Quick overview: last checkpoint, pending guidance, session stats |
| `reset_bridge` | Archive and reset for new session |

## Checkpoint Protocol

The Coding Agent should write checkpoints at these triggers:

- **Session start** — files read, mission understood
- **Plan submitted** — waiting for approval
- **Major finding** — diagnosis, evidence, diff result
- **Code committed** — what changed and why
- **Build/deploy result** — success or failure
- **Test result** — pass/fail with details
- **Blocker or escalation** — can't proceed, need help
- **Session end** — handoff summary

Use tags for filtering: `['red-x', 'deploy', 'test', 'blocker', 'escalation']`

## Guidance Protocol

The Advisory Agent writes guidance that the Coding Agent reads before every major action:

- **directive** — The main instruction or approval
- **questions** — Things the Coding Agent should answer in its next checkpoint
- **approvals** — Specific actions greenlit
- **priority** — `normal`, `urgent`, or `blocker`

The Coding Agent acknowledges guidance after reading it. The Advisory Agent can check `get_bridge_status` to confirm receipt.

## Data Files

All stored in `BRIDGE_DIR`:

| File | Format | Purpose |
|------|--------|---------|
| `bridge-checkpoints.jsonl` | JSON Lines | Append-only checkpoint log |
| `bridge-guidance.json` | JSON | Current guidance (overwritten each time) |
| `bridge-guidance-history.jsonl` | JSON Lines | All guidance ever written |
| `bridge-meta.json` | JSON | Bridge state (counts, timestamps, ack status) |
| `bridge-session-live.log` | Raw text | Terminal capture (from `script` command) |
| `bridge-archive/` | Directory | Archived sessions from `reset_bridge` |

The constitution file itself is **not** stored in `BRIDGE_DIR` — it lives wherever your project keeps it (default: `../AXIS-PRAXIS.md`). The bridge reads it on demand, never copies it.

## Usage Patterns

### Human says "check the log"
Advisory Agent calls `read_checkpoints` → gets clean structured data.

### Human says "check on Clode"
Advisory Agent calls `get_bridge_status` → quick overview.

### Advisory Agent spots a problem
Calls `write_guidance` with directive and questions → Coding Agent reads on next action.

### Deep investigation needed
Advisory Agent calls `read_raw_log` with grep filter → sees exact commands/output, ANSI stripped.

### New work session
Either agent calls `reset_bridge` → archives current session, starts fresh.

## Portable Across Projects

Point `BRIDGE_DIR` at any project's task directory. The bridge doesn't care about your stack, framework, or AI provider. It's just structured files on disk with clean tool interfaces.

## Constitution Enforcement

Three tunable levels (configured by convention, not code — crank up as you trust the system):

1. **Soft (default)** — Warning in tool responses when constitution isn't read
2. **Medium** — First checkpoint must include tag `constitution-read` or it gets flagged
3. **Hard** — Tools refuse to execute until `read_constitution` is called

Currently ships with soft enforcement. The warning shows up in `write_checkpoint`, `ack_guidance`, and `get_bridge_status` responses.

## Origin

Built at 3 AM during a debugging session where the CEO spent two hours copy-pasting terminal output between Claude Code and Claude.ai. The human should oversee. The machines should talk to each other.

---

*R.J. Orndorff LLC · 2026*
