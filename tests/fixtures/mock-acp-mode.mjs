// ACP fixture that answers each prompt with the session's bridge mode and
// whether the prompt carried the lead's guidance.
let buf = "";
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

process.stdin.on("data", (chunk) => {
  buf += chunk;
  let newline;
  while ((newline = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, newline).trim();
    buf = buf.slice(newline + 1);
    if (line) handle(JSON.parse(line));
  }
});

function handle(message) {
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  } else if (message.method === "session/new") {
    send({ jsonrpc: "2.0", id: message.id, result: { sessionId: "mode-session" } });
  } else if (message.method === "session/prompt") {
    const text = message.params.prompt.map((block) => block.text ?? "").join("\n");
    const lead = text.includes("Do the work yourself by default");
    const mode = process.env.WARPFORGE_SESSION_MODE ?? "none";
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "mode-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `mode:${mode} lead:${lead}` } } } });
    send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  }
}
