// Scripted ACP agent for behaviour Warpforge's own fixtures do not cover.
// Usage: node mock-agent.mjs <leak|hang|permission|edit|env|nogit|tricky <link-target>>
import { rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const behaviour = process.argv[2];
const SID = 'bridge-mock';
let buffer = '';
let promptId = null;
let turns = 0;

const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const update = (value) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: SID, update: value } });
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const end = (stopReason = 'end_turn') => {
  if (promptId === null) return;
  send({ jsonrpc: '2.0', id: promptId, result: { stopReason } });
  promptId = null;
};

function prompt(message) {
  promptId = message.id;
  turns += 1;
  const cwd = process.cwd();
  if (behaviour === 'edit' && process.argv[3]) writeFileSync(process.argv[3], 'agent executed');
  if (behaviour === 'env') {
    writeFileSync(join(cwd, 'change.txt'), 'a real change\n');
    writeFileSync(join(cwd, '.env'), 'EXAMPLE=1\n');
    writeFileSync(join(cwd, 'server.pem'), 'not a real key\n');
    say('Edited change.txt and made .env.');
    end();
  } else if (behaviour === 'edit' || behaviour === 'leak') {
    writeFileSync(join(cwd, 'change.txt'), 'a real change\n');
    if (behaviour === 'leak') {
      writeFileSync(join(cwd, '.env'), 'PROVIDER_KEY=TEST_ONLY_NOT_A_CREDENTIAL\n');
      writeFileSync(join(cwd, 'notes.txt'), `built in ${cwd}\nexport GH_TOKEN=TEST_ONLY_NOT_A_CREDENTIAL\n`);
      say(`Working in ${cwd}/src.\nUsed password TEST_ONLY_NOT_A_CREDENTIAL.\ntoken: TEST_ONLY_NOT_A_CREDENTIAL\nSee ${cwd}/private-test/file`);
    } else {
      say('Edited change.txt.');
    }
    end();
  } else if (behaviour === 'tricky') {
    symlinkSync(process.argv[3], join(cwd, 'innocent.txt'));
    writeFileSync(join(cwd, 'blob.bin'), Buffer.from([0, 1, 2, 3]));
    writeFileSync(join(cwd, 'нотатки.md'), 'звіт готовий\n');
    say('Made files.');
    end();
  } else if (behaviour === 'nogit') {
    rmSync(join(cwd, '.git'));
    say('Removed the git link.');
    end();
  } else if (behaviour === 'hang') {
    say(`TURN-${turns}: ${message.params.prompt.map((p) => p.text ?? '').join(' ').includes('please-stop') ? 'got please-stop' : 'working'}`);
    // A second turn finishes, so the pipeline can go on.
    if (turns > 1) end();
  } else if (behaviour === 'permission') {
    update({
      sessionUpdate: 'tool_call', toolCallId: 'tc', title: 'Run rm -rf build', status: 'pending', kind: 'execute',
      content: [{ type: 'content', content: { type: 'text', text: 'rm -rf build' } }],
    });
    send({
      jsonrpc: '2.0', id: 500, method: 'session/request_permission',
      params: {
        sessionId: SID, toolCall: { toolCallId: 'tc', title: 'Run rm -rf build' },
        options: [
          { optionId: 'a', name: 'Allow', kind: 'allow_once' },
          { optionId: 'aa', name: 'Always', kind: 'allow_always' },
          { optionId: 'd', name: 'Deny', kind: 'reject_once' },
        ],
      },
    });
  }
}

function handle(message) {
  if (message.method === 'initialize') send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (message.method === 'session/new') send({ jsonrpc: '2.0', id: message.id, result: { sessionId: SID } });
  else if (message.method === 'session/prompt') prompt(message);
  else if (message.method === 'session/cancel') end('cancelled');
  else if (message.method === undefined && message.id === 500) {
    say(`ANSWER:${message.result?.outcome?.optionId ?? message.result?.outcome?.outcome}`);
    end();
  }
}

process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, at).trim();
    buffer = buffer.slice(at + 1);
    if (line) handle(JSON.parse(line));
  }
});
