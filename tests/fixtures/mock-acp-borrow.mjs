// ACP agent for delegation tests: logs where every session and prompt runs,
// the bridge mode, and what lead.txt holds there, then writes one file.
// The first review rejects and later ones approve; a prompt with HANG never ends
// and one with READONLY, or an inbox reminder, writes nothing.
//
// Usage: node mock-acp-borrow.mjs <log-file>
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const log = process.argv[2];
const SID = "mock-session-borrow";
let buf = "";
let cwd = "";

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const update = (u) =>
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SID, update: u } });
const read = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) handle(JSON.parse(line));
  }
});

function handle(msg) {
  if (msg.method === "initialize") {
    reply(msg.id, { protocolVersion: 1, agentCapabilities: { loadSession: true } });
  } else if (msg.method === "session/new" || msg.method === "session/load") {
    cwd = msg.params.cwd;
    reply(msg.id, msg.method === "session/new" ? { sessionId: SID } : {});
  } else if (msg.method === "session/prompt") {
    const text = msg.params.prompt.map((block) => block.text ?? "").join("\n");
    const review = text.includes('"verdict"');
    const reviewed = read(log).includes('"review":true');
    const entry = {
      cwd,
      process: process.cwd(),
      lead: read(join(cwd, "lead.txt")),
      mode: process.env.WARPFORGE_SESSION_MODE ?? "none",
      review,
      diffSeen: text.includes("lead.txt"),
      text,
    };
    appendFileSync(log, `${JSON.stringify(entry)}\n`);
    if (text.includes("HANG")) return;
    if (!review && !/READONLY|^\[System\]/.test(text)) {
      const path = join(cwd, "child.txt");
      writeFileSync(path, `written ${Date.now()}\n`);
      update({
        sessionUpdate: "tool_call",
        toolCallId: `edit-${Date.now()}`,
        title: "write child.txt",
        kind: "edit",
        status: "completed",
        content: [{ type: "diff", path, oldText: null, newText: "written\n" }],
      });
    }
    const verdict = reviewed
      ? { verdict: "approve", findings: [] }
      : {
          verdict: "request_changes",
          findings: [{ severity: "high", file: "child.txt", description: "wrong" }],
        };
    update({
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: review ? "Reviewed.\n```json\n" + JSON.stringify(verdict) + "\n```" : "CHILD-DONE",
      },
    });
    reply(msg.id, { stopReason: "end_turn" });
  } else if (msg.id !== undefined && msg.method) {
    reply(msg.id, {});
  }
}
