// Practice mode: the app on this computer with made-up data and no sign-in (README, "Practice mode").
// Run with `npm run practice -w @sentstamp/web`, then open http://localhost:3111.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const env = {
  ...process.env,
  SENTSTAMP_FIXTURES: '1',
  NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:54321',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'practice',
  APP_URL: 'http://localhost:3111',
  SLIDESHOW_FONT: fileURLToPath(new URL('../../../packages/slideshow/fonts/Inter-Bold.ttf', import.meta.url)),
};
const next = fileURLToPath(new URL('../../../node_modules/next/dist/bin/next', import.meta.url));
const child = spawn(process.execPath, [next, 'dev', '-p', process.env.PORT ?? '3111'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)), env, stdio: 'inherit',
});
child.on('exit', (code) => process.exit(code ?? 0));
