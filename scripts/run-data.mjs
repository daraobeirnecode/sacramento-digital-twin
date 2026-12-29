// Runs the Python pipeline with the project venv, creating the venv on first use, then the City steps: trees, streetlights, 311.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
const py = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python';
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
if (!existsSync(py)) {
  run(process.platform === 'win32' ? 'python' : 'python3', ['-m', 'venv', '.venv']);
  run(py, ['-m', 'pip', 'install', '-q', '-r', 'requirements.txt']);
}
run(py, ['pipeline/build.py', ...process.argv.slice(2)]);
for (const step of ['trees', 'streetlights', 'calls311']) run(process.execPath, [`pipeline/${step}.mjs`, ...process.argv.slice(2)]);
