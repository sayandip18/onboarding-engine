// Runs the integration tests against the running stack. They add test students and move the virtual clock, and the
// last one resets the demo, so the database ends up back at the seed data.
import { spawnSync } from 'node:child_process';

const env = { ...process.env, INTEGRATION: '1', RESET_DEMO: '1' };
for (const args of [
  ['-w', '@onboarding/worker', '--', 'src/notifications'],
  ['-w', 'api', '--', '--no-file-parallelism'],
]) {
  const { status } = spawnSync('npm', ['test', ...args], { stdio: 'inherit', env, shell: true });
  if (status !== 0) process.exit(status ?? 1);
}
spawnSync('node', ['scripts/demo.mjs'], { stdio: 'inherit' });
