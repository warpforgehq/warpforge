// Scripted ACP agent for owner-control tests.
//
// Usage: node mock-acp-owner.mjs <log-file> <mcp|command>
//
// The first prompt of a process does some work and then blocks on a permission
// request, as a real agent does. It never ends that turn on its own: only a
// `session/cancel` ends it. Every later prompt is answered at once. Prompts,
// cancels and permission answers are appended to the log with the process id.
import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";

const [logFile, kind] = process.argv.slice(2);
const SID = "mock-session-owner";
let buf = "";
let prompts = 0;
let held = null;

const log = (entry) => appendFileSync(logFile, JSON.stringify({ pid: process.pid, ...entry }) + "\n");
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const update = (u) =>
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: SID, update: u } });
const text = (t) =>
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } });

process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) handle(JSON.parse(line));
  }
});

function produceFiles() {
  mkdirSync("artifacts", { recursive: true });
  writeFileSync("artifacts/scene.blend", Buffer.from([66, 76, 0, 1, 2, 3]));
  writeFileSync("notes.txt", "scene imported\nOPENAI_API_KEY=abc123\nsee /Users/someone/private\n");
  writeFileSync(".env", "PLAIN=visible-value\n");
  try {
    symlinkSync("/etc/hosts", "link-out");
  } catch {}
}

function ask() {
  const options = [
    { optionId: "opt-allow", name: "Allow", kind: "allow_once" },
    { optionId: "opt-always", name: "Always allow", kind: "allow_always" },
    { optionId: "opt-deny", name: "Deny", kind: "reject_once" },
  ];
  if (kind === "command") {
    send({
      jsonrpc: "2.0",
      id: 700,
      method: "session/request_permission",
      params: {
        sessionId: SID,
        toolCall: {
          toolCallId: "cmd-1",
          kind: "execute",
          title: "rm -rf build",
          rawInput: { command: "rm -rf build" },
        },
        options,
      },
    });
    return;
  }
  update({
    sessionUpdate: "tool_call",
    toolCallId: "call-1",
    title: "cua_repl: js",
    kind: "execute",
    status: "in_progress",
    content: [
      {
        type: "content",
        content: { type: "text", text: '{"code":"cua.getApp(\\"Blender\\")"}' },
      },
    ],
  });
  send({
    jsonrpc: "2.0",
    id: 700,
    method: "session/request_permission",
    params: {
      sessionId: SID,
      toolCall: { toolCallId: "call-1" },
      _meta: { is_mcp_tool_approval: true },
      options,
    },
  });
}

function handle(msg) {
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: SID } });
  } else if (msg.method === "session/prompt") {
    prompts += 1;
    const body = msg.params.prompt.map((block) => block.text ?? "").join("");
    log({ event: "prompt", n: prompts, text: body });
    if (prompts === 1) {
      held = msg.id;
      produceFiles();
      text("Imported the scene.\nGH_TOKEN=hunter2\nopened /Users/someone/hidden-place\n");
      ask();
    } else {
      text(`FOLLOW-UP-DONE: report finalized.`);
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }
  } else if (msg.method === "session/cancel") {
    log({ event: "cancel" });
    if (held !== null) {
      send({ jsonrpc: "2.0", id: held, result: { stopReason: "cancelled" } });
      held = null;
    }
  } else if (msg.method === undefined && msg.id === 700) {
    log({ event: "permission", outcome: msg.result?.outcome });
  }
}
