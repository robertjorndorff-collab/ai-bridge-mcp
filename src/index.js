#!/usr/bin/env node

/**
 * AI Bridge MCP Server
 * 
 * Bidirectional communication bridge between AI agents.
 * Enables async collaboration without human acting as message relay.
 * 
 * Usage:
 *   BRIDGE_DIR=/path/to/project/TICKETS node src/index.js
 *   
 * Or configure in Claude Code's .mcp.json / Claude.ai MCP settings.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from "fs";
import { join } from "path";

// --- Configuration ---

const BRIDGE_DIR = process.env.BRIDGE_DIR || process.argv[2] || ".";
const CHECKPOINTS_FILE = join(BRIDGE_DIR, "bridge-checkpoints.jsonl");
const GUIDANCE_FILE = join(BRIDGE_DIR, "bridge-guidance.json"); // Broadcast ("all") guidance
const GUIDANCE_HISTORY_FILE = join(BRIDGE_DIR, "bridge-guidance-history.jsonl");
const META_FILE = join(BRIDGE_DIR, "bridge-meta.json");
const RAW_LOG_FILE = join(BRIDGE_DIR, "bridge-session-live.log");

// Per-agent guidance file path helper
function agentGuidanceFile(agentId) {
  return join(BRIDGE_DIR, `bridge-guidance-${agentId}.json`);
}

// Constitution — the governing document for AI agents on this project.
// CONSTITUTION_FILE: path to the constitution (e.g., AXIS-PRAXIS.md)
// Defaults to AXIS-PRAXIS.md in the project root (one level up from BRIDGE_DIR/TICKETS).
const CONSTITUTION_FILE = process.env.CONSTITUTION_FILE || join(BRIDGE_DIR, "..", "AXIS-PRAXIS.md");

// Ensure bridge directory exists
if (!existsSync(BRIDGE_DIR)) {
  mkdirSync(BRIDGE_DIR, { recursive: true });
}

// --- Helpers ---

function now() {
  return new Date().toISOString();
}

function readJsonl(filepath) {
  if (!existsSync(filepath)) return [];
  const content = readFileSync(filepath, "utf-8").trim();
  if (!content) return [];
  return content.split("\n").map((line) => {
    try { return JSON.parse(line); }
    catch { return null; }
  }).filter(Boolean);
}

function appendJsonl(filepath, obj) {
  appendFileSync(filepath, JSON.stringify(obj) + "\n");
}

function readJson(filepath) {
  if (!existsSync(filepath)) return null;
  try { return JSON.parse(readFileSync(filepath, "utf-8")); }
  catch { return null; }
}

function writeJson(filepath, obj) {
  writeFileSync(filepath, JSON.stringify(obj, null, 2));
}

function readMeta() {
  return readJson(META_FILE) || {
    session_started: now(),
    last_checkpoint: null,
    last_guidance: null,
    guidance_acked: true,
    guidance_acked_at: null,
    checkpoint_count: 0,
    guidance_count: 0,
    constitution_read: false,
    constitution_read_at: null,
    constitution_sections_checked: [],
  };
}

function constitutionWarning(meta) {
  if (!meta.constitution_read) {
    return "\n\n⚠️  CONSTITUTION NOT READ THIS SESSION. Call read_constitution before proceeding. This is required by the governance protocol.";
  }
  return "";
}

function writeMeta(meta) {
  writeJson(META_FILE, meta);
}

function stripAnsi(str) {
  return str
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")
    .replace(/\x1b\[\?[0-9]*[hlm]/g, "")
    .replace(/\x1b\][0-9]*;[^\x07]*\x07/g, "")
    .replace(/\r/g, "");
}

// --- MCP Server ---

const server = new McpServer({
  name: "ai-bridge",
  version: "0.4.0",
});

// === TOOL: read_constitution ===
// Primary user: Coding Agent (required at session start)
// Returns the full constitution and marks it as read for this session.

server.tool(
  "read_constitution",
  "Read the project's governing constitution (e.g., AXIS-PRAXIS). REQUIRED at session start before any work begins. The constitution defines all rules, protocols, and prohibited actions for AI agents.",
  {},
  async () => {
    if (!existsSync(CONSTITUTION_FILE)) {
      return {
        content: [{
          type: "text",
          text: `Constitution file not found at ${CONSTITUTION_FILE}. Set CONSTITUTION_FILE env var to the correct path.`,
        }],
      };
    }

    const content = readFileSync(CONSTITUTION_FILE, "utf-8");
    
    const meta = readMeta();
    meta.constitution_read = true;
    meta.constitution_read_at = now();
    writeMeta(meta);

    return {
      content: [{
        type: "text",
        text: `=== CONSTITUTION (read at ${meta.constitution_read_at}) ===\n\n${content}\n\n=== END CONSTITUTION ===\n\nConstitution acknowledged. You are bound by all articles, sections, and clauses above for this session.`,
      }],
    };
  }
);

// === TOOL: check_section ===
// Primary user: Either agent
// Returns a specific article or section from the constitution.
// Useful for pulling relevant rules mid-session without re-reading the whole doc.

server.tool(
  "check_section",
  "Look up a specific article or section from the constitution. Use when you need to reference a specific rule (e.g., '§7.7' for Red X, 'Article XII' for context exhaustion). More efficient than re-reading the entire document.",
  {
    query: z.string().describe("Section reference (e.g., '§7.7', 'Article VII', 'Red X', 'Three Strikes', 'Silent Failure', 'deploy') — searches by section number, article name, or keyword"),
  },
  async ({ query }) => {
    if (!existsSync(CONSTITUTION_FILE)) {
      return {
        content: [{ type: "text", text: `Constitution file not found at ${CONSTITUTION_FILE}.` }],
      };
    }

    const content = readFileSync(CONSTITUTION_FILE, "utf-8");
    const lines = content.split("\n");
    
    // Find matching sections
    const queryLower = query.toLowerCase();
    const results = [];
    let currentSection = null;
    let currentLines = [];
    let sectionDepth = 0;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const isArticle = /^## Article/i.test(line);
      const isSection = /^### §/i.test(line);

      if (isArticle || isSection) {
        // Save previous section if it was collecting
        if (currentSection && currentLines.length > 0) {
          results.push({ header: currentSection, content: currentLines.join("\n") });
        }
        // Check if this header matches the query
        if (line.toLowerCase().includes(queryLower) ||
            // Also match section numbers like §7.7
            line.includes(query) ||
            // Match article numbers
            (query.match(/^\d+$/) && line.includes(`Article ${query}`))) {
          currentSection = line;
          currentLines = [];
          sectionDepth = isArticle ? 2 : 3;
        } else if (currentSection && isArticle) {
          // Hit next article — stop collecting
          currentSection = null;
          currentLines = [];
        } else if (currentSection && isSection && sectionDepth === 3) {
          // Hit next section at same level — stop collecting
          currentSection = null;
          currentLines = [];
        } else {
          currentSection = null;
          currentLines = [];
        }
      } else if (currentSection) {
        currentLines.push(line);
      }
    }
    // Don't forget the last section
    if (currentSection && currentLines.length > 0) {
      results.push({ header: currentSection, content: currentLines.join("\n") });
    }

    // If no header match, do a broader keyword search
    if (results.length === 0) {
      let capturing = false;
      let captureHeader = null;
      let captureLines = [];

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.toLowerCase().includes(queryLower)) {
          // Find the nearest header above this line
          let header = "(no header)";
          for (let j = i; j >= 0; j--) {
            if (/^##+ /.test(lines[j])) {
              header = lines[j];
              break;
            }
          }
          // Capture from header to next header
          if (header !== captureHeader) {
            if (captureHeader) {
              results.push({ header: captureHeader, content: captureLines.join("\n") });
            }
            captureHeader = header;
            captureLines = [];
            // Find header line and capture from there
            for (let j = i; j >= 0; j--) {
              if (lines[j] === header) {
                for (let k = j + 1; k < lines.length; k++) {
                  if (/^##+ /.test(lines[k]) && k > j) break;
                  captureLines.push(lines[k]);
                }
                break;
              }
            }
          }
        }
      }
      if (captureHeader) {
        results.push({ header: captureHeader, content: captureLines.join("\n") });
      }
    }

    if (results.length === 0) {
      return {
        content: [{ type: "text", text: `No sections found matching "${query}". Try a section number (§7.7), article name (Article VII), or keyword (deploy, diagnosis, testing).` }],
      };
    }

    // Track which sections have been checked
    const meta = readMeta();
    if (!meta.constitution_sections_checked) meta.constitution_sections_checked = [];
    meta.constitution_sections_checked.push({ query, checked_at: now() });
    writeMeta(meta);

    const formatted = results.map((r) => `${r.header}\n${r.content}`).join("\n\n---\n\n");

    return {
      content: [{
        type: "text",
        text: `Found ${results.length} matching section(s) for "${query}":\n\n${formatted}`,
      }],
    };
  }
);

// === TOOL: write_checkpoint ===
// Primary user: Coding Agent
// Writes a structured status update that the Advisory Agent can read.

server.tool(
  "write_checkpoint",
  "Write a structured checkpoint. Use at: session start, plan submitted, major finding, code committed, build/deploy result, test result, blocker/escalation, session end.",
  {
    status: z.string().describe("What just happened (required)"),
    findings: z.string().optional().describe("Evidence, data, results discovered"),
    next: z.string().optional().describe("What you're doing next"),
    blockers: z.string().optional().describe("Anything blocking progress (omit if none)"),
    tags: z.array(z.string()).optional().describe("Tags for filtering, e.g. ['red-x', 'deploy', 'test']"),
    agent_id: z.string().optional().describe("Your agent identifier (e.g. 'clode1', 'clode2', 'cursor'). Required for multi-agent sessions."),
  },
  async ({ status, findings, next, blockers, tags, agent_id }) => {
    const checkpoint = {
      timestamp: now(),
      agent_id: agent_id || null,
      status,
      findings: findings || null,
      next: next || null,
      blockers: blockers || null,
      tags: tags || [],
    };

    appendJsonl(CHECKPOINTS_FILE, checkpoint);

    const meta = readMeta();
    meta.last_checkpoint = checkpoint.timestamp;
    meta.checkpoint_count += 1;
    writeMeta(meta);

    const warning = constitutionWarning(meta);

    return {
      content: [
        {
          type: "text",
          text: `Checkpoint #${meta.checkpoint_count} written at ${checkpoint.timestamp}.${warning}`,
        },
      ],
    };
  }
);

// === TOOL: read_checkpoints ===
// Primary user: Advisory Agent
// Reads recent structured checkpoints from the Coding Agent.

server.tool(
  "read_checkpoints",
  "Read structured checkpoints written by Coding Agents. Returns clean, parsed data — no ANSI codes, no noise.",
  {
    last_n: z.number().optional().describe("Number of most recent checkpoints to return (default: 5)"),
    since: z.string().optional().describe("ISO timestamp — only return checkpoints after this time"),
    tag: z.string().optional().describe("Filter by tag (e.g. 'red-x', 'deploy')"),
    agent_id: z.string().optional().describe("Filter by agent (e.g. 'clode1', 'clode2'). Omit for all agents."),
  },
  async ({ last_n, since, tag, agent_id }) => {
    let checkpoints = readJsonl(CHECKPOINTS_FILE);

    if (since) {
      checkpoints = checkpoints.filter((c) => c.timestamp > since);
    }
    if (tag) {
      checkpoints = checkpoints.filter((c) => c.tags && c.tags.includes(tag));
    }
    if (agent_id) {
      checkpoints = checkpoints.filter((c) => c.agent_id === agent_id);
    }

    const limit = last_n || 5;
    checkpoints = checkpoints.slice(-limit);

    if (checkpoints.length === 0) {
      return {
        content: [{ type: "text", text: "No checkpoints found matching criteria." }],
      };
    }

    const formatted = checkpoints.map((c, i) => {
      let entry = `--- CHECKPOINT ${c.timestamp}${c.agent_id ? ` [${c.agent_id}]` : ""} ---\nSTATUS: ${c.status}`;
      if (c.findings) entry += `\nFINDINGS: ${c.findings}`;
      if (c.next) entry += `\nNEXT: ${c.next}`;
      if (c.blockers) entry += `\nBLOCKERS: ${c.blockers}`;
      if (c.tags && c.tags.length > 0) entry += `\nTAGS: ${c.tags.join(", ")}`;
      return entry;
    }).join("\n\n");

    return {
      content: [{ type: "text", text: `${checkpoints.length} checkpoint(s):\n\n${formatted}` }],
    };
  }
);

// === TOOL: write_guidance ===
// Primary user: Advisory Agent
// Writes a directive that the Coding Agent reads before its next action.

server.tool(
  "write_guidance",
  "Write guidance for a Coding Agent. This overwrites the current guidance — the targeted agent reads the latest before every major action.",
  {
    from: z.string().describe("Who is writing (e.g. 'Clai', 'CSO', 'Advisory Agent')"),
    directive: z.string().describe("The main instruction or approval"),
    questions: z.array(z.string()).optional().describe("Questions the Coding Agent should answer"),
    approvals: z.array(z.string()).optional().describe("Specific actions approved"),
    priority: z.enum(["normal", "urgent", "blocker"]).optional().describe("Priority level (default: normal)"),
    target_agent: z.string().optional().describe("Target agent (e.g. 'clode1', 'clode2'). Omit for all agents."),
  },
  async ({ from, directive, questions, approvals, priority, target_agent }) => {
    const guidance = {
      timestamp: now(),
      from,
      target_agent: target_agent || "all",
      directive,
      questions: questions || [],
      approvals: approvals || [],
      priority: priority || "normal",
      acknowledged: false,
      acknowledged_at: null,
    };

    // Write to per-agent file if targeted, otherwise broadcast file
    const targetFile = (target_agent && target_agent !== "all")
      ? agentGuidanceFile(target_agent)
      : GUIDANCE_FILE;
    writeJson(targetFile, guidance);
    appendJsonl(GUIDANCE_HISTORY_FILE, guidance);

    const meta = readMeta();
    meta.last_guidance = guidance.timestamp;
    meta.guidance_acked = false;
    meta.guidance_count += 1;
    writeMeta(meta);

    const fileLabel = (target_agent && target_agent !== "all")
      ? `bridge-guidance-${target_agent}.json`
      : "bridge-guidance.json (broadcast)";

    return {
      content: [
        {
          type: "text",
          text: `Guidance written at ${guidance.timestamp}. Priority: ${guidance.priority}. File: ${fileLabel}. Agent will see it on next read.`,
        },
      ],
    };
  }
);

// === TOOL: read_guidance ===
// Primary user: Coding Agent
// Reads the latest guidance from the Advisory Agent.

server.tool(
  "read_guidance",
  "Read the latest guidance from the Advisory Agent. Call this BEFORE every major action (code changes, deploys, new tasks).",
  {
    agent_id: z.string().optional().describe("Your agent identifier (e.g. 'clode1', 'clode2'). If set, only returns guidance targeted to you or to 'all'."),
  },
  async ({ agent_id }) => {
    // Per-agent guidance: check agent-specific file first, then broadcast file
    // Returns the NEWEST unacknowledged guidance from either source.
    // If both have unacknowledged guidance, agent-specific takes priority.
    let guidance = null;
    let guidanceSource = null;

    if (agent_id) {
      const agentFile = agentGuidanceFile(agent_id);
      const agentGuidance = readJson(agentFile);
      if (agentGuidance && !agentGuidance.acknowledged) {
        guidance = agentGuidance;
        guidanceSource = `bridge-guidance-${agent_id}.json`;
      }
    }

    // Also check broadcast file
    const broadcastGuidance = readJson(GUIDANCE_FILE);
    if (broadcastGuidance && !broadcastGuidance.acknowledged) {
      // Use broadcast if no agent-specific, or if broadcast is newer
      if (!guidance || broadcastGuidance.timestamp > guidance.timestamp) {
        guidance = broadcastGuidance;
        guidanceSource = "bridge-guidance.json (broadcast)";
      }
    }

    // If no unacknowledged guidance, show the latest acknowledged from either source
    if (!guidance) {
      if (agent_id) {
        const agentGuidance = readJson(agentGuidanceFile(agent_id));
        if (agentGuidance) {
          guidance = agentGuidance;
          guidanceSource = `bridge-guidance-${agent_id}.json`;
        }
      }
      if (!guidance && broadcastGuidance) {
        // Check if broadcast is targeted to someone else
        if (agent_id && broadcastGuidance.target_agent && broadcastGuidance.target_agent !== "all" && broadcastGuidance.target_agent !== agent_id) {
          return {
            content: [{ type: "text", text: `No guidance for ${agent_id}. Proceed with current plan.` }],
          };
        }
        guidance = broadcastGuidance;
        guidanceSource = "bridge-guidance.json (broadcast)";
      }
    }

    if (!guidance) {
      return {
        content: [{ type: "text", text: "No guidance posted. Proceed with current plan." }],
      };
    }

    let formatted = `--- GUIDANCE (${guidance.timestamp}) [${guidanceSource}] ---\nFROM: ${guidance.from}\nTARGET: ${guidance.target_agent || "all"}\nPRIORITY: ${guidance.priority}\nACKNOWLEDGED: ${guidance.acknowledged ? "yes" : "NO — acknowledge after reading"}\n\nDIRECTIVE:\n${guidance.directive}`;

    if (guidance.questions && guidance.questions.length > 0) {
      formatted += `\n\nQUESTIONS (answer these in your next checkpoint):\n${guidance.questions.map((q, i) => `  ${i + 1}. ${q}`).join("\n")}`;
    }
    if (guidance.approvals && guidance.approvals.length > 0) {
      formatted += `\n\nAPPROVED ACTIONS:\n${guidance.approvals.map((a) => `  ✓ ${a}`).join("\n")}`;
    }

    return {
      content: [{ type: "text", text: formatted }],
    };
  }
);

// === TOOL: ack_guidance ===
// Primary user: Coding Agent
// Acknowledges receipt of guidance so the Advisory Agent knows it landed.

server.tool(
  "ack_guidance",
  "Acknowledge receipt of the current guidance. Call this after reading guidance so the Advisory Agent knows you received it.",
  {
    agent_id: z.string().optional().describe("Your agent identifier (e.g. 'clode', 'cursor')"),
    response: z.string().optional().describe("Brief response to questions or acknowledgment"),
  },
  async ({ agent_id, response }) => {
    // Find the correct guidance file to ack: agent-specific first, then broadcast
    let guidance = null;
    let guidanceFile = null;

    if (agent_id) {
      const agentFile = agentGuidanceFile(agent_id);
      const agentGuidance = readJson(agentFile);
      if (agentGuidance && !agentGuidance.acknowledged) {
        guidance = agentGuidance;
        guidanceFile = agentFile;
      }
    }

    // Check broadcast file if no unacked agent guidance
    if (!guidance) {
      const broadcastGuidance = readJson(GUIDANCE_FILE);
      if (broadcastGuidance && !broadcastGuidance.acknowledged) {
        guidance = broadcastGuidance;
        guidanceFile = GUIDANCE_FILE;
      }
    }

    if (!guidance) {
      return {
        content: [{ type: "text", text: "No guidance to acknowledge." }],
      };
    }

    guidance.acknowledged = true;
    guidance.acknowledged_at = now();
    guidance.acknowledged_by = agent_id || "coding-agent";
    guidance.response = response || null;
    writeJson(guidanceFile, guidance);

    const meta = readMeta();
    meta.guidance_acked = true;
    meta.guidance_acked_at = guidance.acknowledged_at;
    writeMeta(meta);

    const warning = constitutionWarning(meta);

    return {
      content: [
        {
          type: "text",
          text: `Guidance acknowledged at ${guidance.acknowledged_at}. File: ${guidanceFile.split("/").pop()}. Advisory Agent will see confirmation on next status check.${warning}`,
        },
      ],
    };
  }
);

// === TOOL: get_bridge_status ===
// Primary user: Either agent or human
// Quick overview of bridge state.

server.tool(
  "get_bridge_status",
  "Get a quick overview of the bridge: last checkpoint, pending guidance, session stats.",
  {},
  async () => {
    const meta = readMeta();
    const checkpoints = readJsonl(CHECKPOINTS_FILE);
    const lastCheckpoint = checkpoints.length > 0 ? checkpoints[checkpoints.length - 1] : null;
    const guidance = readJson(GUIDANCE_FILE);

    let status = `=== BRIDGE STATUS ===\nSession started: ${meta.session_started}\nCheckpoints written: ${meta.checkpoint_count}\nGuidance messages: ${meta.guidance_count}\n`;

    status += `\nConstitution read: ${meta.constitution_read ? `✅ (${meta.constitution_read_at})` : "❌ NOT READ"}`;
    if (meta.constitution_sections_checked && meta.constitution_sections_checked.length > 0) {
      status += `\nSections checked: ${meta.constitution_sections_checked.map(s => s.query).join(", ")}`;
    }

    if (lastCheckpoint) {
      status += `\n\nLast checkpoint (${lastCheckpoint.timestamp}):\n  STATUS: ${lastCheckpoint.status}`;
      if (lastCheckpoint.next) status += `\n  NEXT: ${lastCheckpoint.next}`;
      if (lastCheckpoint.blockers) status += `\n  BLOCKERS: ${lastCheckpoint.blockers}`;
    } else {
      status += `\nNo checkpoints yet.`;
    }

    // Show broadcast guidance
    if (guidance) {
      status += `\n\nBroadcast guidance (${guidance.timestamp}):`;
      status += `\n  FROM: ${guidance.from}`;
      status += `\n  PRIORITY: ${guidance.priority}`;
      status += `\n  ACKNOWLEDGED: ${guidance.acknowledged ? `yes (${guidance.acknowledged_at})` : "⚠️  NO — PENDING"}`;
      if (!guidance.acknowledged) {
        status += `\n  DIRECTIVE PREVIEW: ${guidance.directive.substring(0, 100)}...`;
      }
    } else {
      status += `\n\nNo broadcast guidance posted.`;
    }

    // Show per-agent guidance status
    for (const agent of ["clode1", "clode2", "clode3"]) {
      const agentGuidance = readJson(agentGuidanceFile(agent));
      if (agentGuidance) {
        status += `\n\n${agent} guidance (${agentGuidance.timestamp}):`;
        status += `\n  ACKNOWLEDGED: ${agentGuidance.acknowledged ? `yes (${agentGuidance.acknowledged_at})` : "⚠️  NO — PENDING"}`;
        if (!agentGuidance.acknowledged) {
          status += `\n  DIRECTIVE PREVIEW: ${agentGuidance.directive.substring(0, 100)}...`;
        }
      }
    }

    return {
      content: [{ type: "text", text: status }],
    };
  }
);

// === TOOL: read_raw_log ===
// Primary user: Advisory Agent
// Filtered access to the raw terminal capture when deeper investigation is needed.

server.tool(
  "read_raw_log",
  "Read the raw terminal session log with ANSI codes stripped. Use when checkpoints don't have enough detail and you need to see exact commands/output.",
  {
    tail_n: z.number().optional().describe("Number of lines from the end (default: 100)"),
    grep: z.string().optional().describe("Filter lines containing this string (case-insensitive)"),
    strip_noise: z.boolean().optional().describe("Remove spinner/progress lines (default: true)"),
  },
  async ({ tail_n, grep, strip_noise }) => {
    if (!existsSync(RAW_LOG_FILE)) {
      return {
        content: [{ type: "text", text: "No raw session log found. Is the session recording with `script`?" }],
      };
    }

    let content = readFileSync(RAW_LOG_FILE, "utf-8");
    content = stripAnsi(content);

    let lines = content.split("\n");

    // Strip noise by default
    if (strip_noise !== false) {
      const noisePatterns = [
        /^\s*$/,
        /^\s*[·✢✳✶✻✽⏺⏵]/,
        /thinking/i,
        /Composing|Embellishing|Skedaddling|Caramelizing|Grooving|Discombobulating|Brewed|Crunched/,
        /esc to interrupt/i,
        /^───+$/,
        /^\? for shortcuts/,
        /ctrl\+o to expand/,
        /shift\+tab to cycle/,
        /^\s*[a-z]\s*$/,  // single character lines from terminal rendering
        /^\s*\d{1,2}\s*$/,  // single/double digit lines from terminal rendering
      ];
      lines = lines.filter((line) => !noisePatterns.some((p) => p.test(line)));
    }

    if (grep) {
      const pattern = new RegExp(grep, "i");
      lines = lines.filter((line) => pattern.test(line));
    }

    const limit = tail_n || 100;
    lines = lines.slice(-limit);

    if (lines.length === 0) {
      return {
        content: [{ type: "text", text: "No matching lines found in raw log." }],
      };
    }

    return {
      content: [{ type: "text", text: `${lines.length} lines from raw log:\n\n${lines.join("\n")}` }],
    };
  }
);

// === TOOL: reset_bridge ===
// Primary user: Human or start of new session
// Clears bridge state for a fresh session while preserving history.

server.tool(
  "reset_bridge",
  "Reset the bridge for a new session. Archives current checkpoints and guidance, starts fresh. Use at the beginning of a new work session.",
  {
    archive: z.boolean().optional().describe("Archive current session files before reset (default: true)"),
  },
  async ({ archive }) => {
    const shouldArchive = archive !== false;

    if (shouldArchive) {
      const archiveDir = join(BRIDGE_DIR, "bridge-archive");
      if (!existsSync(archiveDir)) mkdirSync(archiveDir, { recursive: true });

      const timestamp = new Date().toISOString().replace(/[:.]/g, "-").substring(0, 19);

      if (existsSync(CHECKPOINTS_FILE)) {
        const dest = join(archiveDir, `checkpoints-${timestamp}.jsonl`);
        writeFileSync(dest, readFileSync(CHECKPOINTS_FILE));
      }
      if (existsSync(GUIDANCE_HISTORY_FILE)) {
        const dest = join(archiveDir, `guidance-history-${timestamp}.jsonl`);
        writeFileSync(dest, readFileSync(GUIDANCE_HISTORY_FILE));
      }
      if (existsSync(META_FILE)) {
        const dest = join(archiveDir, `meta-${timestamp}.json`);
        writeFileSync(dest, readFileSync(META_FILE));
      }
    }

    // Reset files
    writeFileSync(CHECKPOINTS_FILE, "");
    writeFileSync(GUIDANCE_HISTORY_FILE, "");
    if (existsSync(GUIDANCE_FILE)) writeFileSync(GUIDANCE_FILE, "");
    // Clear per-agent guidance files
    for (const agent of ["clode1", "clode2", "clode3"]) {
      const agentFile = agentGuidanceFile(agent);
      if (existsSync(agentFile)) writeFileSync(agentFile, "");
    }

    const meta = {
      session_started: now(),
      last_checkpoint: null,
      last_guidance: null,
      guidance_acked: true,
      guidance_acked_at: null,
      checkpoint_count: 0,
      guidance_count: 0,
      constitution_read: false,
      constitution_read_at: null,
      constitution_sections_checked: [],
    };
    writeMeta(meta);

    return {
      content: [
        {
          type: "text",
          text: `Bridge reset at ${meta.session_started}.${shouldArchive ? " Previous session archived." : ""} Ready for new session.`,
        },
      ],
    };
  }
);

// --- Start ---

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[ai-bridge] MCP server running. BRIDGE_DIR=${BRIDGE_DIR}`);
}

main().catch((err) => {
  console.error("[ai-bridge] Fatal:", err);
  process.exit(1);
});
