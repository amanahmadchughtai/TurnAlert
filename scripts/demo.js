// Cross-platform demo launcher (Windows, Mac, Linux): reseed demo data, then start the server with the time machine on.
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, DEMO_MODE: '1' };
const run = (f, args = []) => ({ cmd: process.execPath, args: ['--disable-warning=ExperimentalWarning', join(root, f), ...args] });
const seed = run('scripts/seed.js', ['--reset']);
const r = spawnSync(seed.cmd, seed.args, { env, stdio: 'inherit', cwd: root });
if (r.status !== 0) process.exit(r.status || 1);
const srv = run('server.js');
const p = spawn(srv.cmd, srv.args, { env, stdio: 'inherit', cwd: root });
p.on('exit', (c) => process.exit(c ?? 0));
process.on('SIGINT', () => p.kill('SIGINT'));
