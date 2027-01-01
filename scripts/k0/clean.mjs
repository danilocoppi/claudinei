// A caixa só contém cenários sintéticos. Extrair por lista positiva, nunca copiar logs da CLI.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const base = process.argv[2];
const read = name => readFileSync(join(base, name), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const ids = new Map();
function clean(data) {
  return JSON.stringify(data, (key, v) => {
    if (['env', 'headers', 'responseHeaders', 'time', 'timestamp', 'created_at', 'updated_at', 'request_id', 'authMethods', '_meta', 'stack'].includes(key)) return;
    if (typeof v !== 'string') return v;
    return v.replace(/\/usr\/[^ "]+\/node\b/g, 'node').replace(/(?:(?:session_|call_|question_|chatcmpl-)?[0-9a-f]{8}-[0-9a-f-]{27}|(?:ses_|msg_|per_|evt_|que_|prt_)[a-zA-Z0-9]{25,})/g, id => {
      if (!ids.has(id)) ids.set(id, (id.match(/^\w+_/)?.[0] ?? 'id_') + String(ids.size + 1).padStart(4, '0'));
      return ids.get(id);
    });
  });
}
const emit = (...args) => console.log(clean(args));
const [kimi, opencode] = readFileSync(join(base,'versions.txt'),'utf8').trim().split('\n');
emit('versions','init',null,'observation',{kimi,opencode});
for (const ch of ['kp', 'run', 'kacp', 'oacp', 'serve', 'kw']) {
  const seen = new Set();
  for (const [ms, phase, kind, v] of read(ch + '.raw')) {
    if (kind === 'err') continue;
    if (kind === 'event') {
      if (!['message.part.updated', 'message.part.delta', 'question.asked', 'permission.asked', 'session.error', 'session.compacted', 'session.status'].includes(v.type)) continue;
      if (v.type === 'session.status' && v.properties.status.type !== 'retry') continue;
      if (v.type === 'message.part.updated' && !['tool', 'step-finish', 'compaction'].includes(v.properties.part.type)) continue;
      delete v.id;
    }
    if (kind === 'rpc' && v.method === 'session/new' && phase !== 'stdio' && phase !== 'init') continue;
    if (kind === 'out') {
      if (typeof v !== 'object') continue;
      const u = v.params?.update;
      if (['available_commands_update', 'config_option_update', 'session_info_update'].includes(u?.sessionUpdate)) continue;
      if (v.result?.configOptions && phase !== 'init' && !phase.startsWith('set-') && phase !== 'fork') continue;
      if (v.method === 'terminal/create') delete v.params.env;
    }
    if (kind === 'http' && ch === 'serve') {
      if (v[0] === '/session' && phase !== 'init') continue;
      if (v[2]?.info) v[2] = {
        role: v[2].info.role,
        tokens: v[2].info.tokens,
        error: v[2].info.error
      };
      if (v[2]?.directory) v[2] = {
        id: v[2].id,
        version: v[2].version
      };
    }
    if (kind === 'model') delete v.tools;
    if (kind === 'out' && v.method === 'session/update') {
      const u = v.params.update;
      if (u.sessionUpdate === 'usage_update' && !['text', 'fork', 'many', 'big', '401', '500', 'cut', '429'].includes(phase)) continue;
    }
    if (kind === 'out' && v.params?.update?.sessionUpdate === 'usage_update') {
      const signature = JSON.stringify(v.params);
      if (seen.has(signature)) continue;
      seen.add(signature);
    }
    emit(ch, phase, ms, kind, v);
    if (ch === 'kacp' && kind === 'rpc' && v.method === 'session/prompt' && ['text', '401', '429', '500', 'cut'].includes(phase)) {
      const dir = join(base, 'home/kimi/sessions');
      const root = readdirSync(dir).find(w => readdirSync(join(dir, w)).includes(v.params.sessionId));
      const wire = read(join('home/kimi/sessions', root, v.params.sessionId, 'agents/main/wire.jsonl'));
      for (const x of wire) {
        if (x.event?.type === 'step.end' && x.event.usage) emit(ch, phase, null, 'wire', {
          usage: x.event.usage
        });
        if (x.type === 'turn.ended') {
          emit(ch, phase, null, 'wire', {
            reason: x.reason,
            error: x.error?.code
          });
          break;
        }
      }
    }
  }
}
for (const name of ['legacy', 'parent']) for (const data of read(name + '.jsonl')) emit(name, data.case ?? data.channel, null, 'observation', data);
