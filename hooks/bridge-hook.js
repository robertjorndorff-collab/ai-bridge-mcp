#!/usr/bin/env node
/**
 * Bridge Hook — Auto-reads guidance for the current agent.
 *
 * Used by Claude Code hooks (UserPromptSubmit, PreToolUse) to inject
 * pending bridge guidance into agent context automatically.
 *
 * Reads from per-agent file first (bridge-guidance-agent1.json),
 * falls back to broadcast file (bridge-guidance.json).
 *
 * Environment variables:
 *   BRIDGE_DIR     — Path to bridge data directory (required)
 *   CLODE_AGENT_ID — Agent identifier for per-agent guidance routing
 *
 * Exit codes:
 *   0 — success (stdout injected as context)
 *   1 — error (silent, no injection)
 */

const fs = require('fs');
const path = require('path');

const BRIDGE_DIR = process.env.BRIDGE_DIR || path.join(__dirname, '..');
const agentId = process.env.CLODE_AGENT_ID || '';
const lastSeenFile = path.join(BRIDGE_DIR, `.bridge-last-seen-${agentId || 'default'}`);

function readGuidance() {
  // Try per-agent file first, then broadcast
  const candidates = [];
  if (agentId) {
    candidates.push(path.join(BRIDGE_DIR, `bridge-guidance-${agentId}.json`));
  }
  candidates.push(path.join(BRIDGE_DIR, 'bridge-guidance.json'));

  for (const file of candidates) {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const guidance = JSON.parse(raw);
      // Skip empty or directive-less files — fall through to next candidate
      if (!guidance.directive) continue;
      return { guidance, source: path.basename(file) };
    } catch {
      continue;
    }
  }
  return null;
}

function getLastSeen() {
  try {
    const stat = fs.statSync(lastSeenFile);
    const ageMs = Date.now() - stat.mtimeMs;
    // If last-seen file is >1hr old, treat as stale (new session) and clear it
    if (ageMs > 60 * 60 * 1000) {
      fs.unlinkSync(lastSeenFile);
      return '';
    }
    return fs.readFileSync(lastSeenFile, 'utf8').trim();
  } catch {
    return '';
  }
}

function setLastSeen(timestamp) {
  try {
    fs.writeFileSync(lastSeenFile, timestamp);
  } catch {
    // Silent fail — non-critical
  }
}

try {
  const result = readGuidance();
  if (!result) process.exit(0);

  const { guidance, source } = result;

  // Skip if no guidance, already acknowledged, or already seen
  if (!guidance.directive) process.exit(0);

  const lastSeen = getLastSeen();
  if (guidance.timestamp === lastSeen) process.exit(0);

  // Check targeting — only show if targeted to this agent or 'all'
  const target = guidance.target_agent || 'all';
  if (target !== 'all' && agentId && target !== agentId) process.exit(0);

  // New guidance found — inject as context
  const priority = guidance.priority || 'normal';
  const from = guidance.from || 'unknown';
  const acked = guidance.acknowledged ? ' (already acked)' : ' (UNACKNOWLEDGED — call ack_guidance())';

  console.log(`[BRIDGE AUTO-READ] New ${priority} guidance from ${from}${acked} (via ${source}):`);
  console.log(guidance.directive);

  if (guidance.approvals && guidance.approvals.length > 0) {
    console.log(`\nApproved: ${guidance.approvals.join(', ')}`);
  }

  if (guidance.questions && guidance.questions.length > 0) {
    console.log(`\nQuestions to answer: ${guidance.questions.join('; ')}`);
  }

  // Mark as seen so we don't re-inject on next message
  setLastSeen(guidance.timestamp);

} catch (e) {
  // Silent fail — bridge unavailable is fine
  process.exit(0);
}
