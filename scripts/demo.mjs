// One command to a clean demo:
//   npm run demo         build and start everything, then reset to the seed data
//   npm run demo:reset   reset only (the stack is already running)
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');
const api = process.env.DEMO_API_URL ?? 'http://localhost:3001/api';
const token = process.env.ADMIN_TOKEN ?? 'dev-admin-token';

if (process.argv.includes('--start')) {
  // Pass .env explicitly: compose would otherwise look for it next to the compose file.
  const env = existsSync('.env') ? ['--env-file', '.env'] : [];
  const { status } = spawnSync('docker', ['compose', ...env, '-f', 'infra/docker-compose.yml', 'up', '-d', '--build'], { stdio: 'inherit' });
  if (status !== 0) {
    console.error('\nCould not start the stack. Is Docker running?');
    process.exit(1);
  }
}

/** Temporal takes a while on its very first start. */
async function healthy() {
  for (let i = 0; i < 90; i++) {
    const ok = await fetch(`${api}/health`).then((r) => r.ok, () => false);
    if (ok) return true;
    if (i === 0) process.stdout.write('Waiting for the API ');
    process.stdout.write('.');
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

if (!(await healthy())) {
  console.error(`\nThe API at ${api} is not healthy. Start everything with: npm run demo`);
  process.exit(1);
}
const res = await fetch(`${api}/admin/demo/reset`, { method: 'POST', headers: { 'x-admin-token': token } });
if (!res.ok) {
  console.error(`\nReset failed: ${res.status} ${await res.text()}`);
  process.exit(1);
}
console.log(`
Demo is ready: three students, real time, default settings.
  Admin        http://localhost:5173   (admin token: ${token === 'dev-admin-token' ? token : 'from your .env'})
  Temporal UI  http://localhost:8233`);
