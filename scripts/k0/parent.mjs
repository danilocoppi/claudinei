// O processo intermediário reproduz o supervisor, sem o serviço instalado.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { simulator } from './k0-model.mjs';
import { randomUUID } from 'node:crypto';
if (process.cwd() !== '/k/project' || process.env.HOME !== '/k/home') throw Error('use a caixa do K0');
const channels = [['/tools/kimi', '-p', 'K0:delay', '--output-format', 'stream-json'], ['opencode', 'run', '--format', 'json', '--auto', '--', 'K0:delay'], ['/tools/kimi', 'acp'], ['opencode', 'acp'], ['opencode', 'serve', '--port', '0'], ['/tools/kimi', 'web', '--no-open', '--port', '9187']];
const child = process.argv[2];
if (child) {
  const [bin, ...args] = channels[Number(child)];
  const p = spawn(bin, args, {
    env: {
      ...process.env,
      OPENCODE_SERVER_PASSWORD: randomUUID()
    }
  });
  p.stdout.on('data', () => {});
  p.stderr.resume();
  if (args[0] === 'acp') p.stdin.write(JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: 1,
      clientCapabilities: {}
    }
  }) + '\n');
  if (args[0] === '-p' || args[0] === 'run') p.stdin.end();
  process.send(p.pid);
} else {
  const alive = pid => {
    try {
      return /^State:\s+[^Z]/m.test(readFileSync('/proc/' + pid + '/status', 'utf8'));
    } catch {
      return false;
    }
  };
  let started;
  const model = simulator(({id}) => {
    if (id === 'delay') started?.();
  });
  model.listen(9198, '127.0.0.1');
  for (const [i, [bin, channel]] of channels.entries()) {
    const reading = new Promise(resolve => started = resolve);
    const supervisor = spawn(process.execPath, [import.meta.filename, String(i)], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    });
    const pid = await new Promise(resolve => supervisor.once('message', resolve));
    if (channel === '-p' || channel === 'run') {
      const timeout = setTimeout(() => { throw Error('modelo não chamado'); },8000);
      await reading;
      clearTimeout(timeout);
    } else await wait(1800);
    if (!alive(pid)) throw Error('CLI não subiu');
    supervisor.kill('SIGKILL');
    await wait(1800);
    const survived = alive(pid);
    console.log(JSON.stringify({
      engine: bin.split('/').at(-1),
      channel,
      survived
    }));
    if (survived) process.kill(pid, 'SIGKILL');
  }
  model.closeAllConnections();
  model.close();
}
