// Consumo da conversa com quarenta terminais (ou poucos) na lateral, sem GPU, em rodadas alternadas de duas ou mais
// distribuições. Dados inventados e arquivos locais: nenhum servidor.
//
//   node scripts/profile-many-terminals.mjs --out=PASTA [--rounds=5] [--few] antes=DIST depois=DIST …
import { execFile } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const args = process.argv.slice(2), flag = name => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3)
if (process.env.PROFILE_CHILD) await child(); else await parent()

async function parent() {
  const out = flag('out'), rounds = Number(flag('rounds') ?? 5), list = args.filter(a => !a.startsWith('--')).map(a => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)])
  if (!out || !list.length || list.some(([tag, dist]) => !tag || !dist)) throw Error('Informe --out=PASTA e nome=DIST para cada distribuição.')
  await mkdir(out, { recursive: true })
  const rows = []
  for (let i = 0; i < rounds; i++) for (let k = 0; k < list.length; k++) {
    const [tag, dist] = list[(k + i) % list.length]
    const { stdout } = await promisify(execFile)(process.execPath, [fileURLToPath(import.meta.url), '--assets=' + dist, '--out=' + out], { env: { ...process.env, PROFILE_CHILD: args.includes('--few') ? 'few' : 'many' } })
    rows.push({ tag, ...JSON.parse(stdout.trim().split('\n').at(-1)) })
  }
  await writeFile(`${out}/${args.includes('--few') ? 'poucos' : 'quarenta'}.json`, JSON.stringify(rows, null, 1))
  const middle = v => v.sort((a, b) => a - b)[v.length >> 1]
  for (const state of Object.keys(rows[0].states)) for (const [i, what] of ['Chrome inteiro', 'só a página'].entries()) console.log(`${state}, ${what} (ms/s):`, list.map(([tag]) => { const v = rows.filter(r => r.tag === tag).map(r => r.states[state][i]); return `${tag} ${middle([...v])} (${Math.min(...v)} a ${Math.max(...v)})` }).join(' · '))
  console.log('carga da máquina:', rows.map(r => r.load).join(' '))
}

async function child() {
  const { open, browser } = await import('./daily-use-stage.mjs'), root = String(process.pid)
  // Tempo de CPU de todos os processos do Chrome, em ms.
  const cpu = () => {
    const all = {}; let sum = 0
    for (const pid of readdirSync('/proc')) if (/^\d+$/.test(pid)) try { const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'), f = stat.slice(stat.lastIndexOf(')') + 2).split(' '); all[pid] = [f[1], +f[11] + +f[12]] } catch { /* saiu */ }
    for (const pid in all) { let p = pid; while (p && p !== root && all[p]) p = all[p][0]; if (p === root && pid !== root) sum += all[pid][1] }
    return sum * 10
  }
  const view = await open({ width: 1280, height: 860, full: process.env.PROFILE_CHILD !== 'few', go: false, timers: true }), { page } = view, cdp = await view.context.newCDPSession(page), states = {}
  await cdp.send('Performance.enable')
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]))
  await page.evaluate(() => [...document.querySelectorAll('.sidebar .term-card')].find(e => /API de pagamentos/.test(e.textContent)).click()); await page.waitForTimeout(300)
  await page.locator('.engine-tab__main').filter({ hasText: 'Gestor' }).first().evaluate(e => e.click()); await page.waitForTimeout(1400)
  let n = 0
  const text = () => view.socket.push({ type: 'session_event', localId: 'gestor', event: { kind: 'stream', text: `palavra ${n++} do texto que chega. `, raw: {} } })
  for (const [where, scroll] of [['como abre', false], ['cartões no alto', true]]) {
    await page.evaluate(scroll => { const first = document.querySelector('.sidebar .term-card'); let e = first; while (e && !(e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; if (e) e.scrollTop = scroll ? first.getBoundingClientRect().top - e.getBoundingClientRect().top + e.scrollTop - 8 : 0 }, scroll)
    for (const live of [false, true]) {
      const timer = live && setInterval(text, 100); await page.waitForTimeout(live ? 600 : 1500)
      const a = await metrics(), c = cpu(); await page.waitForTimeout(4000); const used = cpu() - c, z = await metrics(), time = z.Timestamp - a.Timestamp; clearInterval(timer)
      states[where + (live ? ', recebendo texto' : ', parada')] = [Math.round(used / time), Math.round((z.TaskDuration - a.TaskDuration) / time * 1000)]
    }
  }
  console.log(JSON.stringify({ load: +loadavg()[0].toFixed(1), states })); await browser.close()
}
