<p align="center"><img src="web/public/icon-192.png" alt="Claudinei icon" width="96" height="96"></p>

<h1 align="center">Claudinei</h1>

<p align="center">
  <strong>A web harness for coding agents — see, steer and keep many projects running in parallel with Claude Code, Codex, Kimi, OpenCode and local ACP agents.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
  <a href="docs/install.md#prerequisites-both-platforms"><img src="https://img.shields.io/badge/node-%E2%89%A5%2022-339933?logo=node.js&logoColor=white" alt="Node.js 22 or newer"></a>
  <a href="docs/install.md"><img src="https://img.shields.io/badge/platform-Linux%20%C2%B7%20Windows-informational" alt="Platforms: Linux and Windows"></a>
  <a href="docs/features.md#everything-built-in"><img src="https://img.shields.io/badge/engines-Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20Kimi%20%C2%B7%20OpenCode-8a2be2" alt="Engines: Claude Code, Codex, Kimi and OpenCode"></a>
</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="Claudinei with a sidebar of terminals grouped into sectors and groups, a Claude Code chat showing a diff and a subagent running a load test, and the progress column listing the task's steps" width="900">
</p>

## What is Claudinei?

Claudinei is an open-source (MIT), self-hosted harness: it runs on your machine and
wraps the official agent CLIs instead of replacing them. Each project gets a terminal
with its own agent, and every terminal is visible and controllable from one browser
tab, on the desktop or on the phone. It is built for people who work on several
projects and several agents at the same time, and want to see what each one is doing,
step in when needed, and keep the work going without babysitting a dozen terminal
windows.

What it adds over an agent in a plain terminal comes down to four things:
[see more](#see-more), [stay in control](#stay-in-control),
[everything built in](#everything-built-in) and
[many projects, continuously](#many-projects-continuously).

## See more

Know what each agent is doing without reading the whole transcript.

- **Rich chat.** Markdown, collapsible tool calls, a diff for each edit and
  token-by-token streaming. Running subagents and background shell tasks show up above
  the input, each with its own Stop.
- **Status at a glance.** Every terminal shows its state (working, waiting for you,
  asking permission, awaiting your answer), and desktop notifications fire when an agent
  finishes, dies or needs you.
- **Progress column.** Agents publish the state of a long task (`update_progress`): what
  they are doing now, each step with its status, and what they need from you.
- **Built-in browser.** One browser per terminal and engine that the agent drives
  through tools while you watch it live. Click in to take over, or annotate a capture
  and send it to the message field. Needs a one-time
  [Chromium install](docs/install.md#built-in-browser-optional) on the server.
- **Visual answers.** The agent can reply with an HTML page (`show_page`): a chart,
  table, diagram or mockup rendered as a card in the conversation.
- **Context and usage.** A context meter per engine tab, and account-limit bars for
  Claude, Codex and Kimi with reset times and pace coloring.

<p align="center">
  <img src="docs/assets/see-more.png" alt="A data-pipeline terminal where the agent answers with a bar chart of nightly ETL durations over 14 days, showing the jump on the day a table switched to full refresh" width="720">
  <br><sub>A visual answer: the agent charts 14 days of job runs instead of describing them.</sub>
</p>

All of it: [See more](docs/features.md#see-more).

## Stay in control

Stop, rewind, branch and approve from the browser.

- **Stop, edit, queue.** Stop the turn (or press Esc), fix one of your latest messages and
  resend it, and line up messages in an editable queue while the agent works.
- **Undo a turn.** In a git folder, each turn snapshots the files in hidden git refs.
  See what a turn really changed, shell commands included, and undo or redo it, with
  or without rewinding the conversation (Claude and Codex).
- **Approval cards (Claude Code).** Outside bypass mode, permission requests appear in
  the chat: Allow once, Allow for this session, Always in this project, or Deny.
  Unanswered requests are denied after a timeout you set. Codex, Kimi and OpenCode run
  with their own approvals off; see [Security](docs/security.md#agent-permissions).
- **Branch the conversation.** `/side` for a quick question that leaves the main thread
  untouched, `/fork` for a sibling terminal, or continue in another engine with the
  context carried over.
- **Per-session settings.** Model, effort and (Claude Code) permission mode from ⚙,
  plus Compact now and a global auto-compact threshold for Claude and Codex.
- **The real TUI.** Open the session in an embedded terminal (node-pty and xterm.js) for
  anything the chat does not cover, then go back to the chat with the conversation intact.

<p align="center">
  <img src="docs/assets/control.png" alt="A permission card in the chat asking to run a database migration, with Deny, Always in this project, Allow for this session and Allow once, and an auto-deny timer" width="720">
  <br><sub>The agent asks before running a migration; the request auto-denies if nobody answers.</sub>
</p>

All of it: [Stay in control](docs/features.md#stay-in-control).

## Everything built in

The pieces you would otherwise script around the CLI, in one place.

- **Engines chosen per terminal.** Use Claude Code, Codex, Kimi and OpenCode alongside
  [local ACP agents](docs/motores-acp.md) such as GitHub Copilot, Kiro and Gemini CLI.
  Each terminal shows tabs only for the engines it uses.
- **Local voice transcription.** The microphone transcribes on your own server with
  TAGARELA v2 for Brazilian Portuguese, multilingual Parakeet v3 or Whisper Turbo.
- **Schedules.** Recurring tasks per terminal (every N minutes or hours, daily, weekly,
  monthly or cron), each with its own engine, model and effort, and a result history.
- **Actions and `!` commands.** One-click commands (`npm run deploy`) that run on the
  server in a floating window and survive a page reload; a message starting with `!`
  runs in the terminal's folder instead of going to the agent.
- **Multi-user and phone-ready.** Login, per-terminal access, optional access hours, a
  mobile layout and an installable PWA. The interface speaks English, Spanish and
  Brazilian Portuguese.
- **Single-file binary.** `npm run package` builds one executable to run as a service.

<p align="center">
  <img src="docs/assets/built-in.png" alt="A docs-site terminal with Claude Code, Codex and OpenCode tabs, and a Preview docs action running in a floating window with build output" width="720">
  <br><sub>Three engines on one terminal, and an action running in its floating window.</sub>
</p>

All of it: [Everything built in](docs/features.md#everything-built-in).

## Many projects, continuously

Dozens of terminals working in parallel, coordinating with each other and surviving
restarts.

- **Sectors, groups and terminals.** A three-level tree, plus triage: pin daily
  terminals, running ones rise to a Working section, snooze or settle the rest.
- **Agents that work together.** Every terminal gets the hermes MCP server: a shared
  board (`post_to_board`), questions to another project's agent (`ask_agent`) and
  delegation (`dispatch_task`), whose result wakes the agent that delegated.
- **Brakes on task chains.** A dispatch is refused when it would loop, go deeper than
  four levels, exceed 20 tasks in one chain, or follow three recent failures.
- **Goals.** `/goal <criterion>` keeps the agent going turn after turn until it declares
  the goal met with concrete evidence, up to a turn cap.
- **Restart without loss.** Terminals can start with Claudinei, and a turn interrupted
  by a service restart resumes on its own; a terminal that hit the Claude usage limit
  can continue when the window reopens.
- **Memory per terminal.** Under systemd with `Delegate=yes` and the opt-in
  `CLAUDINEI_CGROUPS=1`, each terminal gets its own memory ceiling: a job that blows up
  is killed inside its terminal, and the rest keeps running; see
  [Memory per terminal](docs/deployment.md#memory-per-terminal).

<p align="center">
  <img src="docs/assets/many-projects.png" alt="The sidebar with a Working section and the Product sector with its Storefront group, next to a grid of twelve project cards showing working, waiting-for-you and not-started states" width="720">
  <br><sub>Twelve projects at once: the sector tree in the sidebar, active terminals on top.</sub>
</p>

All of it: [Many projects, continuously](docs/features.md#many-projects-continuously).

## Quick start

You need Node.js 22+ (tested on 24), npm, git, and the Claude Code CLI on `PATH` and
logged in; Codex, Kimi and OpenCode are optional and used when their CLIs are installed.

```bash
git clone https://github.com/danilocoppi/claudinei.git
cd claudinei
npm install            # Linux with g++ older than 10: see the compiler note below
npm run build -w web   # build the frontend
npm start
```

On Linux with g++ older than 10 (Ubuntu 20.04), install `gcc-10 g++-10` and run
`CC=gcc-10 CXX=g++-10 npm install`; see
[the compiler gotcha](docs/install.md#2-the-compiler-gotcha-important). The first
`npm start` downloads the local voice model once (~630 MB; if it fails, the app starts
without voice). Open **http://127.0.0.1:9105**: the first visit, from localhost, asks you
to create the master account. Then add a terminal pointing at one of your project
folders and start a session. The same commands work in PowerShell on Windows 10 1809+
or under WSL2. Autostart and the platform details are in [Installation](docs/install.md).

**Or ask an agent to install it.** Claudinei is a cockpit for coding agents, so let one
of them do it: clone the repo, open it with `claude`, `codex`, `kimi` or `opencode`, and
ask it to install the project and set it up to start with the system after reading
`docs/install.md` and `docs/deployment.md`. The suggested prompt is in
[The easiest way: clone it and ask an agent](docs/install.md#-the-easiest-way-clone-it-and-ask-an-agent).

## How it works

```
browser (desktop or phone)
   │  REST + WebSocket
   ▼
server/   Fastify 5 · SQLite · node-pty · sherpa-onnx    → http://127.0.0.1:9105
   │  starts the official CLIs and reads their structured output
   ▼
claude · codex · kimi · opencode
   └─ hermes MCP: board, ask_agent, dispatch_task, update_progress, browser, show_page
```

The server also serves the frontend (`web/`: React 18, Vite 6, zustand, xterm.js), so
the app is one process on one port; `scripts/` includes the packager, the Linux emoji-font
fix and the Windows autostart. Data lives in `~/.claudinei/` (SQLite, uploads, voice
model). Everything stays on `127.0.0.1` unless you expose it, and exposing it on the
LAN is refused without login unless you force it; see
[Security](docs/security.md#exposing-on-the-lan).

## Documentation

- [Guides by topic](docs/features.md#guides-by-topic) (Português) · [Novidades](docs/novidades-2026-12.md)

- [Features](docs/features.md): the complete list, by pillar.
- [Installation](docs/install.md): Linux and Windows, compiler notes, voice, autostart.
- [Deployment](docs/deployment.md): production build, single-file binary, systemd service
  and memory per terminal, Task Scheduler.
- [Configuration](docs/configuration.md): environment variables and where data lives.
- [Security](docs/security.md): multi-user login, LAN exposure, HTTPS, reverse proxy.
- [Troubleshooting](docs/troubleshooting.md): common symptoms and fixes.
- [Codex context and compaction](docs/codex-context.md).
- [Access by days and hours](docs/user-access-hours.md).

## Contributing

Issues and pull requests are welcome. Before opening a PR, run the test suite:

```bash
npm test                  # server and web (vitest)
```

The tests run against a fake PTY, a fake agent CLI and a fake voice worker, so no
logged-in agent is needed; see [Tests](docs/install.md#tests).

## License

[MIT](LICENSE) © 2026 Danilo Coppi
