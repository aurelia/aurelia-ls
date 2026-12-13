import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { action, metrics } from './design.mjs';
import { evidence } from './evidence.mjs';

// A clean Codex CLI session on the existing local login. No persisted trust,
// user config edits, explicit credentials, or unrestricted sandbox.
export function clientArgs(root, arm) {
  const args = ['exec', '--ephemeral', '--ignore-user-config', '--approve-for-me',
    '--skip-git-repo-check', '-C', root, '--json', '-c', 'web_search="disabled"',
    '-c', 'features.multi_agent=false'];
  if (arm.server) {
    args.push('-c', 'mcp_servers.au-mcp.command="node"',
      '-c', 'mcp_servers.au-mcp.args=' + JSON.stringify([arm.server.replaceAll('\\', '/')]),
      '-c', 'mcp_servers.au-mcp.required=true', '-c', 'mcp_servers.au-mcp.startup_timeout_sec=45',
      '-c', 'mcp_servers.au-mcp.tool_timeout_sec=120');
  }
  return [...args, '-'];
}

export function clientEnv() {
  const allowed = /^(?:appdata|localappdata|home|userprofile|username|os|path|pathext|systemroot|windir|comspec|temp|tmp|programfiles.*|programdata|psmodulepath|homedrive|homepath|processor_architecture|number_of_processors|public|systemdrive|allusersprofile|computername)$/iu;
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key))),
    npm_config_offline: 'true', npm_config_update_notifier: 'false' };
}

export async function attempt({ client, root, arm, prompt, timeout, record, audit = false }) {
  const args = clientArgs(root, arm);
  const started = Date.now();
  const child = spawn(client, args, {
    cwd: root, env: clientEnv(), windowsHide: true, stdio: 'pipe', timeout,
  });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  const events = [];
  let final = '';
  let unreadable = 0;
  let approvalFailures = 0;
  let stdinFailure = null;
  child.stdin.on('error', e => { stdinFailure = e.code; });
  child.stdin.end(prompt);
  createInterface({ input: child.stderr }).on('line', line => {
    if (line.includes('approval request failed')) approvalFailures++;
  });
  for await (const line of createInterface({ input: child.stdout })) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      unreadable++;
      continue;
    }
    if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
      final = event.item.text;
    }
    const row = action(event);
    if (!row) continue;
    if (audit && event.type === 'item.completed') row.witness = evidence(event.item, arm);
    record(row);
    events.push(row);
  }
  const exit = await done;
  const elapsed = Date.now() - started;
  return {
    ...exit, elapsed, timedOut: exit.code !== 0 && elapsed >= timeout,
    unreadable, approvalFailures, stdinFailure,
    turnCompleted: events.some(row => row.type === 'usage'),
    metrics: metrics(events), final,
  };
}
