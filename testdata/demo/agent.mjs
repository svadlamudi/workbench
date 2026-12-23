// agent.mjs stands in for claude and codex in a demo world: every command of the config that would
// start an agent (ticket_command, terminal_claude_cmd, agent_cmd, codex_cmd) runs it, so the demo
// never starts one; a walkthrough's claude is walk.mjs. It writes what it was asked, its arguments and then each line typed
// into its terminal, to the world's logs/agent.log, says so, and waits for more until its input ends.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const log = process.env.DEMO_AGENT_LOG;
const note = text => { if (log) appendFileSync(log, `${new Date().toISOString()} ${text}\n`); };
const args = process.argv.slice(2);

note(`started: ${JSON.stringify(args)}`);
console.log('The demo stands in for the agent here: it notes what it is asked and does nothing.');
if (args.length) console.log(`Asked: ${args[args.length - 1].split('\n')[0]}`);
if (!process.stdin.isTTY) process.exit(0);
const rl = createInterface({ input: process.stdin });
rl.on('line', line => note(`typed: ${line}`));
rl.on('close', () => process.exit(0));
