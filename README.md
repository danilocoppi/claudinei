<p align="center">
  <img src="web/public/icon-192.png" alt="" width="80" height="80">
</p>

<h1 align="center">Claudinei</h1>

<p align="center">
  <strong>A self-hosted, multi-engine harness for coding agents.</strong><br>
  Run Claude Code, Codex, Kimi Code, OpenCode and local ACP agents side by side.<br>
  Delegate across projects, compare patches and approve the next step from your phone.
</p>

<p align="center">
  <a href="#quick-start"><strong>Start</strong></a> ·
  <a href="#engines">Engines</a> ·
  <a href="docs/features.md">Features</a> ·
  <a href="#performance">Benchmarks</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/agents-dark.png">
    <img src="docs/assets/agents-light.png" alt="Payments project with a Codex patch on the left, a Claude Code review on the right and a test tab waiting for approval">
  </picture>
  <br>
  <sub>Codex fixes a checkout retry bug. Claude Code checks the boundary cases. The Tests tab needs your approval.</sub>
</p>

## One repo, several agents

Claudinei runs the command-line agents you already use on your workstation or server.
Open a project folder as a **terminal** and give each job a named **tab**. Each tab keeps
its own engine, conversation, draft and queue. You can close the browser while work continues.

| When you want to… | Try this |
| --- | --- |
| **Get a second opinion** | Choose **Open beside**. Ask one agent to implement a fix and another to review the diff. Both see the same files. |
| **Compare independent solutions** | Start a [Race](docs/features.md#race-terminal). Give 2–4 agents the same prompt and Git commit in separate worktrees. Compare tests, diffs, time and reported cost before applying a winner. |
| **Switch engines** | Choose [Continue in another engine](docs/features.md#branches). Review the summary, edit it and send it to a new or existing conversation. Each engine keeps its own history. |
| **Coordinate repositories** | [Delegate](docs/features.md#agents-that-work-together) the API change to the backend agent. Its result goes back to the agent building the UI. Follow both in **Tasks**. |

## Quick start

You need **one** installed and authenticated agent CLI, Git, npm and Node.js 22+ (24 recommended).
Run these commands on the machine that holds your projects.

```bash
git clone https://github.com/danilocoppi/claudinei.git
cd claudinei
npm install
npm run build -w web
npm start
```

Open **[127.0.0.1:9105](http://127.0.0.1:9105)** locally, create the first administrator
account and add a terminal pointing at a project folder. Select your engine, then use
**+** to open another tab when you need one.

The first start tries to download a local voice model (~630 MB). Chat works without it.
See [Linux and Windows setup](docs/install.md) for native build tools, WSL2 and the optional
[Chromium browser](docs/install.md#built-in-browser-optional).

## Engines

Open **Engines** in the user menu to check versions, see supported actions and hide
engines you don't use. Each CLI uses its own account, models and provider limits.

| Engine | How it works |
| --- | --- |
| **Claude Code** | Follow the streaming CLI, add guidance and answer permission requests in prompting modes. |
| **Codex** | Steer a running turn through the app server and see its delivery receipt. |
| **Kimi Code** | Each tab uses its own ACP session. Follow-ups queue unless the agent advertises live input. |
| **OpenCode** | Each tab runs a private 1.x server. Send follow-ups and answer questions and permission requests. |
| **Other ACP agents** | [Agent Client Protocol v1](docs/motores-acp.md) lets each agent declare its support for models, tool approvals, live input and resume. |

The ACP catalog includes GitHub Copilot, Kiro, Cursor, Gemini CLI, Cline, Goose and more.
You can register your own local adapter. Pi is disabled pending permission support.
Kimi and OpenCode were exercised with real CLIs and a simulated model. Real-account
testing is still pending for those two, the additional ACP agents and optional 1Password integration.

## From a prompt to a reviewed change

- **Follow the work.** Read streaming replies, inspect tool output and diffs, track subagents and
  open [step-by-step progress](docs/features.md#progress-and-visuals). **Needs me** collects
  pending decisions across projects and opens the right tab.
- **Intervene.** Interrupt a turn, reorder the queue, save a prompt with attachments or ask a
  side question with `/side`. Search old chats, branch with `/fork` and [undo a turn](docs/features.md#the-turn)
  including file edits made by shell commands.
- **Test in the [built-in browser](docs/features.md#browser-tools).** Watch the agent, take control,
  point to a broken element and send it back with a comment. Inspect network traffic, record a
  walkthrough, replay it or export a Playwright test.
- **[Automate a routine](docs/features.md#workflows).** Start with a template or write TypeScript.
  Trigger a review on a schedule or a GitHub event, run checks in parallel and wait for a human
  decision before deployment.
- **[Track spend](docs/features.md#context-and-usage).** Break down tokens and cache use by project,
  tab and model. Compare subscription fees with API estimates, set budgets and export CSV or JSON.

![The checkout page beside the patch, with the Pay button selected for a comment](docs/assets/browser-pick.png)

*The API now enforces the wait, but the checkout still accepts clicks. Select **Pay** and send
“Disable this until Retry-After expires” with the screenshot and element details.*

<details>
<summary><strong>See the agent’s plan and live progress</strong></summary>

![Checkout progress beside the code change and test results](docs/assets/progress.png)

[Delegation, goals and the shared board](docs/features.md#agents-that-work-together)

</details>

<details>
<summary><strong>See a workflow waiting for approval</strong></summary>

![Workflow runs with a deployment waiting for a human decision](docs/assets/workflows.png)

[Build your first workflow](docs/automacoes.md) · [TypeScript API](docs/automacoes-typescript.md) · [Triggers](docs/gatilhos-automacoes.md)

</details>

<details>
<summary><strong>See the usage report and daily spending</strong></summary>

![Usage dashboard with account limits, API estimates, cache coverage and daily spending](docs/assets/usage.png)

[Budgets and forecasts](docs/uso-e-orcamentos.md) · [How usage is calculated](docs/consumo-financeiro.md)

</details>

## Away from your desk

Use the full app as an installable **PWA**, or pair a phone over HTTPS with a
[temporary QR code](docs/security.md#temporary-phone-control). Pick the conversations,
set an expiry and revoke access at any time. Review queued messages when you reconnect.

<p align="center">
  <img src="docs/assets/mobile-chat.png" width="245" alt="Full mobile app showing the checkout diff, tests and message composer">
  <img src="docs/assets/remote-phone.png" width="245" alt="Paired phone showing a checkout follow-up, connection expiry and the message queue">
  <br>
  <sub>Full app and temporary remote control. All screenshots use fictional projects and conversations.</sub>
</p>

Dictate locally on the server, teach it [your vocabulary](docs/features.md#everything-built-in)
and attach photos or audio. The interface is available in **English, Brazilian Portuguese and Spanish**.

## Performance

How responsive is the composer while a long answer streams in? We tested a production build
in Chrome **without GPU acceleration**, with 40 simulated terminals, 20 pending requests
and one streaming reply. All 720 test keystrokes reached the field.

| Reply size | Normal | 4× slower |
| --- | ---: | ---: |
| ~1,000 chars | 15.6 ms | 28.0 ms |
| 100,000+ chars | 14.7 ms | 19.8 ms |

We measured the time from keydown to the next animation callback, before screen paint.
The table shows the median of three runs’ 95th percentiles at normal speed and with simulated
CPU slowdown. With the long reply and 4× slowdown, the 95th percentile for the gap between
frames reached 50.1 ms. Model latency and live agent capacity are outside this test.

On the server, a **90-day usage report** over 427,244 synthetic messages took **644 ms**
to compute without a report cache (median of three warm runs).
[Test conditions and ranges](docs/desempenho-sem-gpu.md)

The interface loads heavy tools on demand. Animated indicators run at about 20 fps and pause offscreen.
Supported engines can release idle processes and resume by conversation ID.
Linux deployments can set [memory limits per terminal](docs/deployment.md#memory-per-terminal).

## What runs where

One Fastify server serves the React app and streams session events over WebSockets. It runs
your CLIs, stores app data in SQLite and connects compatible agents to the **Hermes MCP**
tools for tasks, progress, the shared board and the browser. CLIs still contact their configured providers.

**Review [agent permissions](docs/security.md#agent-permissions) before opening a project.**
Commands run with the host account's privileges. Use [private approval cards](docs/security.md#private-credential-cards)
and the [local vault](docs/cofre.md) to authorize a specific command or website login without
pasting secrets into chat. Only approve commands and sites you trust.

## Documentation

- **Explore** · [All features](docs/features.md) · [Guides in Portuguese](docs/features.md#guides-by-topic) · [What's new](docs/novidades-2026-12.md)
- **Run** · [Install](docs/install.md) · [Configuration](docs/configuration.md) · [Binary and services](docs/deployment.md) · [Troubleshooting](docs/troubleshooting.md)
- **Share** · [Users, HTTPS and remote access](docs/security.md) · [Access hours](docs/user-access-hours.md) · [Phone media](docs/phone-media.md)
- **Extend** · [ACP agents](docs/motores-acp.md) · [Chat adapter contract](docs/contrato-dos-chats.md) · [Frontend profiling](docs/frontend-performance.md)

## Contributing

Issues and pull requests are welcome. Run `npm test` for the server and web suites
and `npm run test:startup` for the initial JavaScript budgets. [Testing guide](docs/install.md#tests)

[MIT](LICENSE) © 2026 Danilo Coppi
