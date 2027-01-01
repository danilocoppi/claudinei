import { Readable } from 'node:stream';
import { simulator } from './k0-model.mjs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import fs from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
const channel = process.argv[2],
  kimi = channel.startsWith('k'),
  bin = kimi ? '/tools/kimi' : 'opencode';
const root = '/k/',
  logfile = root + channel + '.raw',
  start = Date.now();
if (process.cwd() !== '/k/project' || process.env.HOME !== '/k/home' || !['run', 'kp', 'serve', 'oacp', 'kacp', 'kw'].includes(channel)) throw Error('use a caixa K0');
let tag = 'init',
  decision = 'allow',
  serial = 0;
fs.writeFileSync('.env', 'SYNTHETIC=K0');
fs.writeFileSync(logfile, '');
const log = (kind, data) => fs.appendFileSync(logfile, JSON.stringify([Date.now() - start, tag, kind, data]) + '\n');
const model = simulator(({
  id,
  done,
  request: r
}) => {
  log('model', {
    id,
    done,
    model: r.model,
    effort: r.reasoning_effort ?? r.reasoningEffort,
    tools: r.tools?.map(x => x.function.name),
    history: r.messages.filter(x => x.role === 'user').map(x => JSON.stringify(x.content).match(/K0:\w+|^"\/\w+/)?.[0]).filter(Boolean),
    last: r.messages.at(-1).role === 'tool' ? JSON.stringify(r.messages.at(-1).content).slice(0, 160) : undefined
  });
});
model.listen(9198, '127.0.0.1');
const cwd = process.cwd(),
  hermes = {
    command: process.execPath,
    args: ['/k/hermes.mjs']
  };
const mcp = tab => ({
  name: 'hermes',
  ...hermes,
  env: [{
    name: 'CLAUDINEI_TAB_ID',
    value: tab
  }]
});
const meta = tab => ({
  cwd,
  mcpServers: kimi ? [] : [mcp(tab)]
});
const read = f => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return '';
  }
};
const rss = p => +read('/proc/' + p.pid + '/status').match(/VmRSS:\s+(\d+)/)?.[1] || 0;
const alive = pid => /^State:\s+[^Z]/m.test(read('/proc/' + pid + '/status'));
const childPID = () => Number(read('k0-child.pid'));
const pwd = randomUUID();
function launch(args, tab = 'A', receive = () => {}) {
  const env = {
    ...process.env,
    CLAUDINEI_TAB_ID: tab,
    OPENCODE_SERVER_PASSWORD: pwd
  };
  if (channel === 'run' || channel === 'serve') env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
    mcp: {
      hermes: {
        type: 'local',
        command: [hermes.command, ...hermes.args],
        environment: {
          CLAUDINEI_TAB_ID: tab
        }
      }
    }
  });
  if (kimi) fs.writeFileSync(process.env.KIMI_CODE_HOME + '/mcp.json', JSON.stringify({
    mcpServers: {
      hermes
    }
  }));
  log('spawn', {
    args,
    tab
  });
  const p = spawn(bin, args, {
    env
  });
  let peak = 0;
  const timer = setInterval(() => {
    peak = Math.max(peak, rss(p));
  }, 30);
  p.stdin.on('error', () => {});
  p.ended = new Promise(resolve => p.on('exit', (code, signal) => {
    clearInterval(timer);
    log('exit', {
      code,
      signal,
      peak
    });
    resolve();
  }));
  createInterface({
    input: p.stdout
  }).on('line', l => {
    let obj;
    try {
      obj = JSON.parse(l);
    } catch {
      obj = l;
    }
    if (channel !== 'kw') log('out', obj);
    receive(obj);
  });
  p.stderr.resume();
  return p;
}
async function until(check, ms = 3500) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await wait(25);
  }
  return false;
}
async function stop(p) {
  if (alive(p.pid)) p.kill('SIGKILL');
  await p.ended;
}
async function timed(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise(resolve => {
      timer = setTimeout(() => resolve('timeout'), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}
function phase(name) {
  tag = name;
  log('start', name);
  console.log(channel, name, Date.now() - start);
}
async function cli(name, args = [], ms = 5200, tab = 'A') {
  let sid,
    first = false;
  const prompt = name.startsWith('/') || name.startsWith('-') ? name : 'K0:' + name;
  const p = launch(kimi ? [...args, '--output-format', 'stream-json', '-p', prompt] : ['run', '--format', 'json', '--auto', ...args, '--', prompt], tab, o => {
    sid ??= o.sessionID ?? o.session_id;
    if (!first && (o.type === 'text' || o.role === 'assistant')) {
      first = true;
      log('active', rss(p));
    }
  });
  p.stdin.end();
  if (name === 'child') {
    if (!(await until(() => childPID()))) throw Error('filho não iniciou');
  } else if ((await timed(p.ended, ms)) !== 'timeout') return sid;
  log('timeout', rss(p));
  await stop(p);
  if (name === 'child') {
    await wait(350);
    log('survivor', alive(childPID()));
  }
  return sid;
}
async function legacy() {
  phase('text');
  const sid = await cli('text');
  if (!sid) throw Error('sem id');
  fs.writeFileSync(root + channel + '.id', sid);
  const resume = [kimi ? '-r' : '-s', sid];
  phase('model');
  await cli('text', [...resume, '-m', kimi ? 'beta' : 'fake/beta', ...(kimi ? [] : ['--variant', 'high'])]);
  phase('default');
  await cli('text', resume);
  if (!kimi) {
    phase('fork');
    await cli('text', [...resume, '--fork']);
    phase('title');
    await cli('- corrige isso', ['--title', '- corrige isso']);
    phase('thinking');
    await cli('text', ['--thinking']);
    for (const cmd of ['/new', '/undo', '/share']) {
      phase(cmd);
      await cli(cmd);
    }
  }
  for (const id of ['many', 'fail', 'edit', 'ask', 'permit', 'sub', 'mcp', '401', '429', '500', 'cut', 'delay', 'slow', 'child', 'big']) {
    phase(id);
    fs.rmSync('k0-child.pid', {
      force: true
    });
    await cli(id, [], ['delay', 'slow', '429', '500', 'cut'].includes(id) ? 3100 : 5200);
  }
  phase('parallel');
  await Promise.all([cli('mcp'), wait(350).then(() => cli('mcp', [], 5200, 'B'))]);
}
async function acp() {
  // Aceitar exclusivamente os comandos fixos da simulação dentro da caixa.
  const terms = new Map();
  async function terminal({
    method,
    params: {
      terminalId,
      args
    }
  }) {
    if (method === 'terminal/create') {
      args = [...args];
      args[1] = args[1].replace("cd '/k/project' && ", "");
      if (args.length !== 2 || args[0] !== '-c' || !['echo primeira', 'echo segunda', 'echo falha >&2; exit 7', 'echo inicio; sleep 15; echo fim', 'sleep 20 & echo $! > k0-child.pid; wait'].includes(args[1])) throw Error('unexpected terminal');
      const child = spawn('/bin/bash', args);
      const term = {
        child,
        output: ''
      };
      for (const stream of [child.stdout, child.stderr]) stream.on('data', b => term.output += b);
      term.exit = new Promise(resolve => child.on('exit', (exitCode, signal) => resolve(term.exitStatus = signal ? {
        signal
      } : {
        exitCode
      })));
      terms.set(String(child.pid), term);
      return {
        terminalId: String(child.pid)
      };
    }
    const term = terms.get(terminalId);
    if (method === 'terminal/wait_for_exit') return term.exit;
    if (method === 'terminal/output') return {
      output: term.output,
      truncated: false,
      exitStatus: term.exitStatus
    };
    if (method === 'terminal/kill' || method === 'terminal/release') {
      const kids = read('/proc/' + terminalId + '/task/' + terminalId + '/children').trim().split(' ').filter(Boolean);
      for (const pid of kids) if (alive(pid)) process.kill(+pid, 'SIGKILL');
      if (alive(terminalId)) term.child.kill('SIGKILL');
    }
    return {};
  }
  const pending = new Map();
  const post = (obj, dest = p) => dest.stdin.write(JSON.stringify({
    jsonrpc: '2.0',
    ...obj
  }) + '\n');
  let p;
  async function req(method, params, ms = 5200) {
    const id = ++serial;
    log('rpc', {
      id,
      method,
      params
    });
    const reply = new Promise(resolve => pending.set(id, resolve));
    post({
      id,
      method,
      params
    });
    const output = await timed(reply, ms);
    if (output === 'timeout') log('timeout', method);
    pending.delete(id);
    return output;
  }
  async function create(tab = 'A') {
    const current = p = launch(['acp'], tab, o => {
      if (!o.method) {
        pending.get(o.id)?.(o.result ?? o.error);
        return;
      }
      if (o.id === undefined) return;
      if (o.method.startsWith('terminal/')) {
        terminal(o).then(result => post({
          id: o.id,
          result
        }, current));
        return;
      }
      let result;
      if (o.method.includes('permission')) {
        if (decision === 'wait') return;
        const optionId = o.params.options.find(x => x.kind === (decision === 'deny' ? 'reject_once' : 'allow_once'))?.optionId;
        result = {
          outcome: {
            outcome: 'selected',
            optionId
          }
        };
      } else if (o.method.includes('elicitation')) result = {
        action: 'accept',
        content: {
          q0: 'Azul'
        }
      };
      else result = {};
      log('answer', result);
      post({
        id: o.id,
        result
      }, current);
    });
    await req('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        terminal: true,
        elicitation: {
          form: {}
        }
      },
      clientInfo: {
        name: 'k0',
        version: '1'
      }
    });
  }
  await create();
  const fresh = async (tab = 'A') => (await req('session/new', meta(tab))).sessionId;
  if (kimi) {
    phase('stdio');
    await req('session/new', {
      cwd,
      mcpServers: [mcp('A')]
    });
    phase('init');
  }
  const sid = await fresh();
  if (!sid) throw Error('sem id');
  log('idle', rss(p));
  const prompt = (sessionId, name, ms) => req('session/prompt', {
    sessionId,
    prompt: [{
      type: 'text',
      text: name.startsWith('/') ? name : 'K0:' + name
    }]
  }, ms);
  const cancel = sessionId => post({
    method: 'session/cancel',
    params: {
      sessionId
    }
  });
  phase('text');
  await prompt(sid, 'text');
  phase('fork');
  await req('session/fork', {
    sessionId: sid,
    ...meta('A')
  });
  phase('old');
  const old = read(root + (kimi ? 'kp' : 'run') + '.id');
  await req('session/load', {
    sessionId: old,
    ...meta('A')
  });
  await prompt(old, 'text');
  phase('restart');
  await stop(p);
  await create();
  await req('session/load', {
    sessionId: sid,
    ...meta('A')
  });
  await prompt(sid, 'text');
  for (const [configId, value] of [['model', kimi ? 'beta' : 'fake/beta'], [kimi ? 'thinking' : 'effort', 'high'], ['model', kimi ? 'alpha' : 'fake/alpha']]) {
    phase('set-' + value);
    await req('session/set_config_option', {
      sessionId: sid,
      configId,
      value
    });
    await prompt(sid, 'text');
  }
  for (const id of ['many', 'fail', 'edit', 'ask', 'permit', 'deny', 'wait', 'sub', 'mcp', 'delay', 'child', 'slow', 'mid', '401', '429', '500', 'cut', '/compact', 'big']) {
    phase(id);
    const s = id === '/compact' ? sid : await fresh();
    fs.rmSync('k0.txt', {
      force: true
    });
    fs.rmSync('k0-child.pid', {
      force: true
    });
    fs.rmSync('k0-permit.txt', {
      force: true
    });
    decision = id;
    const run = prompt(s, ['wait', 'deny'].includes(id) ? 'permit' : id, 3000);
    if (['delay', 'child', 'slow', 'mid', 'wait'].includes(id)) {
      if (id === 'child') {
        if (!(await until(() => childPID(), 2000))) throw Error('filho não iniciou');
      } else await wait(700);
      log('active', rss(p));
      if (id === 'mid') {
        await prompt(s, 'extra', 2700);
        await run;
        continue;
      }
      cancel(s);
    }
    if ((await run) === 'timeout') cancel(s);
    await wait(180);
    if (id === 'child') log('survivor', alive(childPID()));
    if (id === 'big') await prompt(s, 'text');
  }
  phase('reset');
  await req('session/set_config_option', {
    sessionId: sid,
    configId: kimi ? 'thinking' : 'effort',
    value: 'low'
  });
  await prompt(sid, 'text');
  phase('partial');
  const fork = await req('session/fork', {
    sessionId: sid,
    ...meta('A'),
    messageID: 'absent'
  });
  if (fork.sessionId) await prompt(fork.sessionId, 'text');
  phase('parallel');
  const a = await fresh(),
    b = await fresh('B');
  await Promise.all([prompt(a, 'mcp'), prompt(b, 'mcp')]);
  phase('isolated');
  // Descartar o primeiro processo: nele já foi registrado o Hermes de B.
  await stop(p);
  await create('A');
  const cleanA = await fresh('A');
  const original = p;
  await create('B');
  const isolated = p;
  const b2 = await fresh('B');
  p = original;
  const aRun = prompt(cleanA, 'mcp');
  p = isolated;
  await Promise.all([aRun, prompt(b2, 'mcp')]);
  await stop(isolated);
  p = original;
  phase('EOF');
  p.stdin.end();
  log('eof', (await timed(p.ended, 2000)) === 'timeout' ? 'alive' : 'exit');
  await stop(p);
}
async function serve() {
  let base, p, connection;
  const auth = 'Basic ' + Buffer.from('opencode:' + pwd).toString('base64');
  async function api(path, data, ms = 4000) {
    const res = await fetch(base + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        connection: 'close',
        authorization: auth,
        'content-type': 'application/json'
      },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(ms)
    }).catch(() => null);
    if (!res) {
      log('timeout', path);
      return null;
    }
    const txt = await res.text();
    let obj;
    try {
      obj = JSON.parse(txt);
    } catch {
      obj = txt;
    }
    log('http', [path, res.status, Array.isArray(obj) && path.endsWith('/message') ? obj.map(x => [x.info.id, x.info.role, x.parts.map(p => [p.type, p.synthetic, p.text?.slice(0, 90)])]) : obj]);
    return obj;
  }
  async function create(tab = 'A') {
    base = '';
    p = launch(['serve', '--port', '0', '--hostname', '127.0.0.1'], tab, o => {
      base = String(o).match(/http:\/\/127.0.0.1:\d+/)?.[0] ?? base;
    });
    if (!(await until(() => base, 6500))) throw Error('no port');
    log('port', Number(new URL(base).port));
    log('noauth', (await fetch(base + '/session')).status);
    connection = new AbortController();
    const resp = await fetch(base + '/event', {
      headers: {
        connection: 'close',
        authorization: auth
      },
      signal: connection.signal
    });
    (async () => {
      for await (const line of createInterface({
        input: Readable.fromWeb(resp.body)
      })) {
        if (!line.startsWith('data:')) continue;
        const obj = JSON.parse(line.slice(5)),
          v = obj.properties;
        log('event', obj);
        if (obj.type === 'permission.asked' && decision !== 'wait') await api('/permission/' + v.id + '/reply', {
          reply: decision === 'deny' ? 'reject' : 'once'
        });
        if (obj.type === 'question.asked') await api('/question/' + v.id + '/reply', {
          answers: [['Azul']]
        });
      }
    })().catch(e => log('disconnected', e.name));
  }
  await create();
  const fresh = async () => (await api('/session', {})).id;
  const path = id => '/session/' + id;
  const say = (id, key, args = {}) => api(path(id) + '/message', {
    parts: [{
      type: 'text',
      text: 'K0:' + key
    }],
    ...args
  }, 3300);
  const sid = await fresh();
  log('idle', rss(p));
  phase('text');
  await say(sid, 'text');
  const old = read('/k/run.id');
  phase('old');
  await say(old, 'text');
  phase('restart');
  connection.abort();
  await stop(p);
  await create();
  await say(sid, 'text');
  const messages = await api(path(sid) + '/message');
  for (const arg of [{}, {
    messageID: messages[2].info.id
  }]) {
    phase(arg.messageID ? 'partial' : 'fork');
    const fork = await api(path(sid) + '/fork', arg);
    await api(path(fork.id) + '/message');
  }
  phase('model');
  await say(sid, 'text', {
    model: {
      providerID: 'fake',
      modelID: 'beta'
    },
    variant: 'high'
  });
  phase('default');
  await say(sid, 'text');
  phase('reset');
  await say(sid, 'text', {
    model: {
      providerID: 'fake',
      modelID: 'alpha'
    }
  });
  for (const id of ['many', 'fail', 'edit', 'ask', 'permit', 'deny', 'wait', 'sub', 'mcp', 'delay', 'child', 'slow', 'mid', '401', '429', '500', 'cut', 'compact', 'big']) {
    phase(id);
    const s = await fresh();
    fs.rmSync('k0-child.pid', {
      force: true
    });
    decision = id;
    const run = say(s, ['deny', 'wait'].includes(id) ? 'permit' : id);
    if (['delay', 'child', 'slow', 'mid', 'wait'].includes(id)) {
      if (id === 'child') {
        if (!(await until(() => childPID(), 2000))) throw Error('filho não iniciou');
      } else await wait(700);
      log('active', rss(p));
      if (id === 'mid') {
        await api(path(s) + '/prompt_async', {
          parts: [{
            type: 'text',
            text: 'K0:extra'
          }]
        });
        await api(path(s) + '/message');
        await run;
        await wait(600);
        continue;
      }
      await api(path(s) + '/abort', {});
    }
    if (!(await run)) await api(path(s) + '/abort', {});
    if (id === 'compact') await api(path(s) + '/summarize', {
      providerID: 'fake',
      modelID: 'alpha'
    });
    await wait(180);
    if (id === 'child') log('survivor', alive(childPID()));
    if (['compact', 'big'].includes(id)) await api(path(s) + '/message');
  }
  phase('parallel');
  const a = await fresh(),
    b = await fresh();
  await Promise.all([say(a, 'mcp'), say(b, 'mcp')]);
  phase('isolated');
  const first = {
    base,
    p,
    connection
  };
  await create('B');
  const isolated = await fresh();
  const secondRun = say(isolated, 'mcp');
  const second = {
    p,
    connection
  };
  ({
    base,
    p,
    connection
  } = first);
  await Promise.all([say(a, 'mcp'), secondRun]);
  second.connection.abort();
  await stop(second.p);
  phase('EOF');
  p.stdin.end();
  log('eof', (await timed(p.ended, 1300)) === 'timeout' ? 'alive' : 'exit');
  connection.abort();
  await stop(p);
}
async function web() {
  const p = launch(['web', '--no-open', '--port', '9187']);
  const token = '/k/home/kimi/server.token';
  await until(() => read(token));
  await wait(1000);
  async function api(path, data) {
    const r = await fetch('http://127.0.0.1:9187/api/v1/sessions' + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        authorization: 'Bearer ' + read(token).trim(),
        'content-type': 'application/json'
      },
      body: JSON.stringify(data)
    });
    const obj = await r.json();
    log('http', [path, r.status, obj]);
    return obj;
  }
  try {
    const s = await api('', {
      metadata: {
        cwd
      },
      agent_config: {
        model: 'alpha'
      }
    });
    const id = s.data.id;
    log('idle', rss(p));
    for (const key of ['text', 'ask']) {
      phase(key);
      await api('/' + id + '/prompts', {
        model: 'alpha',
        content: [{
          type: 'text',
          text: 'K0:' + key
        }]
      });
      await wait(1500);
      await api('/' + id + '/messages');
      await api('/' + id);
      await api('/' + id + '/questions?status=pending');
    }
  } finally {
    await stop(p);
  }
}
try {
  await {
    kp: legacy,
    run: legacy,
    kacp: acp,
    oacp: acp,
    serve,
    kw: web
  }[channel]();
} finally {
  model.close();
}
