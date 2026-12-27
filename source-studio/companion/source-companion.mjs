#!/usr/bin/env node
// Source Studio companion. Needs Node.js 20 or newer and nothing else.
import { existsSync, mkdirSync, readFileSync } from 'node:fs'; import os from 'node:os'; import { join } from 'node:path'; import { createInterface } from 'node:readline';
import { Vault, systemStore } from './vault.mjs'; import { Server, VERSION } from './server.mjs'; import { reportAgent } from './feeds.mjs';
const args = process.argv.slice(2), flag = n => args.includes(`--${n}`), option = (n, d) => args.find(a => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d, words = args.filter(a => !a.startsWith('--')), folder = option('folder', join(os.homedir(), '.source-studio'));
const HELP = `Source Studio companion ${VERSION}

  source-companion [start]          only for apps on this computer
  source-companion start --lan      also for the phone, in the same network
  source-companion agent <name> <working|waiting|done|failed> [what]
                                  tell your glasses what an agent is doing

  --port=8787  --folder=${folder}
  --passphrase                    encrypt with a passphrase instead of the system's key store

While it runs: Enter shows a new pairing code, q quits.
Processes that widgets may start are listed in ${join(folder, 'processes.json')}:
  { "backup": { "label": "Start the backup", "command": ["/path/to/program", "argument"] } }
`;
const ask = q => new Promise(r => { const i = createInterface({ input: process.stdin, output: process.stdout }); const w = i._writeToOutput; i.question(q, a => { i.close(); console.log(); r(a); }); i._writeToOutput = () => {}; void w; });
if (flag('help') || words[0] === 'help') console.log(HELP);
else if (words[0] === 'agent') { if (words.length < 3) { console.error('Usage: source-companion agent <name> <working|waiting|done|failed> [what]'); process.exit(1); } mkdirSync(folder, { recursive: true, mode: 0o700 }); try { reportAgent(folder, words[1], words[2], words.slice(3).join(' ')); } catch (e) { console.error(e.message); process.exit(1); } }
else {
  try {
    const store = flag('passphrase') ? null : systemStore(folder); if (!store && !flag('passphrase')) console.log('This system has no key store that can be used. A passphrase protects the credentials instead.'); const vault = new Vault(folder, { store, passphrase: store ? null : process.env.SOURCE_PASSPHRASE ?? await ask('Passphrase: ') });
    let processes = {}; const file = join(folder, 'processes.json'); if (existsSync(file)) { processes = JSON.parse(readFileSync(file, 'utf8')); for (const [k, p] of Object.entries(processes)) if (!/^[\w-]{1,40}$/.test(k) || !Array.isArray(p.command) || !p.command.length || !p.command.every(x => typeof x === 'string')) throw new Error(`processes.json: "${k}" needs a command like ["/path/to/program", "argument"]`); }
    const server = new Server({ vault, folder, processes, log: t => console.log(`${new Date().toTimeString().slice(0, 8)} ${t}`) }), lan = flag('lan'), port = await server.listen(+option('port', 8787), lan ? '0.0.0.0' : '127.0.0.1'); const show = () => { console.log(`\nPairing code (5 minutes, one phone):  ${server.newCode()}\n`); }; server.paired = () => console.log('Press Enter to pair another phone.');
    console.log(`Source Studio companion ${VERSION}. Credentials are protected by: ${vault.how}`); const ips = lan ? Object.values(os.networkInterfaces()).flat().filter(i => i.family === 'IPv4' && !i.internal).map(i => i.address) : ['127.0.0.1']; for (const ip of ips) console.log(`Address for the phone app:  http://${ip}:${port}`); if (!lan) console.log('Only reachable from this computer. Add --lan to use it from the phone.');
    show(); if (process.stdin.isTTY) { process.stdin.resume(); process.stdin.on('data', d => { if (String(d).trim() === 'q') process.exit(0); show(); }); }
  } catch (e) { console.error(e.message); process.exit(1); }
}
