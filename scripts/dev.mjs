import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

await import('./build.mjs');
const localCargo = join(homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo');
const hasLocalCargo = existsSync(localCargo);
const pathKey = Object.keys(process.env).find(name => name.toLowerCase() === 'path') ?? 'PATH';
const env = hasLocalCargo
  ? { ...process.env, [pathKey]: [dirname(localCargo), process.env[pathKey]].filter(Boolean).join(delimiter) }
  : process.env;
const child = spawn(hasLocalCargo ? localCargo : 'cargo',
  ['run', '--locked', '--release', '-p', 'x-shell', '--', ...process.argv.slice(2)],
  { stdio: 'inherit', env });
child.on('error', error => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', code => { process.exitCode = code ?? 1; });
