# Installation

How to install Claudinei from source on Linux and Windows, run it, and start it with
the system. For the single-file binary and running it as a service, see
[Deployment](deployment.md). For logins, LAN exposure and HTTPS, see
[Security](security.md).

## 🤖 The easiest way: clone it and ask an agent

This project is a cockpit for coding agents — so let one of them install it. Clone the
repo, open it with **Claude Code**, **Codex**, **Kimi**, **OpenCode** or whichever agent
you use, and ask it to do the whole thing:

```bash
git clone https://github.com/danilocoppi/claudinei.git
cd claudinei
claude          # or: codex · kimi · opencode · your agent of choice
```

Then paste something like this:

> Install this project on my machine and set it up to start with the operating system.
> Read docs/install.md and docs/deployment.md first. Detect my OS and distro, install the
> dependencies, compile the native modules with a compiler that works here, build the
> single-file binary, and register it as a service (systemd user unit on Linux, Task
> Scheduler on Windows). Show me the service file before creating it, and at the end
> confirm the app answers on http://127.0.0.1:9105.

The agent has everything it needs: this guide and [Deployment](deployment.md) document
each platform's traps, and `scripts/windows/` already carries the autostart scripts. It
will read your actual environment — compiler version, where `node` and `claude` live,
whether you're on WSL — which is exactly the part that generic instructions get wrong.

**Two things worth asking for:** that it *shows you the service file* before writing it
(it's going to run on every boot), and that it *tells you what it installed globally*.

Prefer doing it by hand? The rest of this guide is the manual path, and it's what the
agent will follow anyway.

## Prerequisites (both platforms)

| Requirement | Detail |
|---|---|
| **Node.js 22+** | developed and tested with **Node 24** |
| **npm** | the repo uses npm workspaces (a single root `node_modules`) |
| **One agent CLI** | Choose Claude Code (`claude`), Codex (`codex`), Kimi Code (`kimi`), OpenCode (`opencode`) or a [compatible ACP agent](motores-acp.md). Install and sign in as the user running Claudinei. Make sure that user's PATH includes the executable. |
| **git** | used for change tracking, undo, worktrees and Race |
| **curl + tar** | used by the optional voice-transcription setup (standard on Linux and Windows 10+) |

Start with the engine you use today. You can check versions and setup instructions
in **Engines** in the user menu. [Kimi needs ACP and OpenCode needs the 1.x API](configuration.md#kimi-and-opencode).
If building [TypeScript workflows](automacoes-typescript.md), check their additional Linux requirements.

---

## 🐧 Linux

> Tested on Zorin OS / Ubuntu. This is the reference platform — all validation smoke tests ran here.

### 1. Install

```bash
git clone https://github.com/danilocoppi/claudinei.git
cd claudinei
npm install
```

### 2. The compiler gotcha (important)

Three native C++ modules get compiled here — **`node-pty`** (embedded terminal),
**`better-sqlite3`** (database) and **`sherpa-onnx`** (voice). `node-pty` ships **no
prebuilt binary for Linux**, so it always compiles, and with **Node 22+ it requires a
C++20-capable compiler (g++ 10 or newer)**.

- **Ubuntu 22.04+ / recent distros:** the default g++ is enough; `npm install` just works.
- **Ubuntu 20.04 / Zorin 16 (g++ 9.4):** the install fails with `unrecognized command line
  option '-std=gnu++20'` — and npm then **rolls the whole thing back**, leaving you with no
  `node_modules` at all. Point the build at a newer compiler **from the root install**:

```bash
sudo apt install -y gcc-10 g++-10
CC=gcc-10 CXX=g++-10 npm install
```

> Pass the compiler on the **root** `npm install`, not by rebuilding `node_modules/node-pty`
> after the fact: the variables reach every native module in one go, and the failure isn't
> `node-pty`-specific — it's the toolchain.

Verify:

```bash
node -e "require('node-pty'); console.log('node-pty OK')"
```

> ⚠️ **Every time you recreate `node_modules`** (`rm -rf node_modules`, `npm ci`, a fresh
> clone), pass `CC`/`CXX` again — npm falls back to the default g++ and the build fails the
> same way.

### 3. Voice transcription (optional, recommended)

The chat's 🎤 runs on your server. For Brazilian Portuguese, install
[Parakeet TDT TAGARELA v2](https://huggingface.co/alefiury/parakeet-tdt-tagarela-v2-onnx)
from the repository root as the service user. On Linux, you need `uv`, `curl`
and `sha256sum`. The model uses the CPU.

```bash
npm run setup:tagarela -w server
```

This installs an isolated Python 3.12 environment and the INT8 ONNX model
(~663 MB of weights) in `~/.claudinei/speech/tagarela-v2` or
`$CLAUDINEI_SPEECH/tagarela-v2`. Setup checks the files and loads the model
before activating it. Running setup again verifies the existing installation.
The worker runs offline and releases its memory after two idle minutes.

The default Economy mode uses **TAGARELA v2 (pt-BR)** when installed. Browsers
that saved Hybrid or Balanced keep that choice. To switch, select **TAGARELA
v2 (pt-BR)** in **Settings → Voice** and save. For multilingual dictation
or automatic recovery if TAGARELA fails, install the original **Parakeet v3** too.

```bash
cd server
npm run setup:speech     # downloads the model (~630 MB) + portable libstdc++ into ~/.claudinei/speech
cd ..
```

- The download happens **once**; nothing is downloaded afterwards.
- The "portable libstdc++" exists because the sherpa-onnx runtime requires `GLIBCXX_3.4.29` (GCC 11+), which Ubuntu 20.04/Zorin 16 doesn't have — the setup solves it **without touching your system** (the lib is loaded only inside the transcription process).
- Without the setup the app works normally — the 🎤 just tells you the model isn't installed.

Open **Settings → Voice** over HTTPS or localhost. Click **Test microphone**
to grant permission and see which input the browser actually opened. Select
your microphone, test it again and save. Echo cancellation, noise suppression
and automatic gain depend on browser support. Speech detection skips live
previews during pauses. Stopping dictation still transcribes the full recording.

#### Optional Whisper Large v3 Turbo

Keep a CPU model installed for previews and recovery. For GPU transcription, use
a Linux x86_64 server with a CUDA 12 compatible NVIDIA driver, `/usr/bin/nvidia-smi`
and `uv`. Run this once from the repository root as the service user.

```bash
npm run setup:turbo -w server
```

The installer creates a dedicated Python 3.12 environment with faster-whisper
and CUDA libraries under `~/.claudinei/speech/turbo` (or `$CLAUDINEI_SPEECH/turbo`).
It downloads the pinned Turbo weights (~1.6 GB) and dependencies if missing.
Allow several GB for libraries and caches. The server only loads local files.
Browser graphics acceleration is independent of the server GPU.

In **Settings → Voice**, choose a mode and save it in the current browser.

| Mode | Live previews | After stopping |
|---|---|---|
| TAGARELA v2 (default when installed) | TAGARELA v2 on CPU | TAGARELA v2 on CPU |
| Multilingual Parakeet (Economy without TAGARELA) | Parakeet on CPU | Parakeet on CPU |
| Hybrid | Local CPU model | Whisper Turbo on GPU |
| Balanced | Whisper Turbo on GPU | Whisper Turbo on GPU |

Hybrid starts loading Turbo during the first preview. Select the spoken language
for Whisper or leave automatic detection enabled. If the GPU is busy, memory
is low, or Turbo fails or returns empty text, a CPU model processes the same
recording. CPU previews and recovery prefer TAGARELA for Portuguese or Auto
and multilingual Parakeet for English or Spanish. With only one CPU model
installed, that model handles all CPU requests. Hover over the microphone after dictation
to check the final engine. The GPU worker exits after two idle minutes.

#### Optional music control

**Lower music during dictation** is off by default. It requires an administrator
using the server locally on Linux with PipeWire and `/usr/bin/pactl`. It lowers
active streams tagged as music to a quarter of their current volume setting
and restores them when dictation stops, unless you changed the volume yourself.
Generic browser audio and calls are left alone. This option has no effect on
music playing on another device.

### 4. Broken emojis (□) in the UI?

```bash
bash scripts/install-emoji-font.sh
```

Then **close the browser completely** and reopen it.

### 5. Run

**To use the app** — one process, one port. The backend serves the built SPA too, so
there's no separate Vite port:

```bash
npm run build -w web    # build the frontend once (or whenever it changes)
npm start               # or: node bin/claudinei.mjs
```

Open **http://127.0.0.1:9105**, create a project pointing at one of your folders and start
a session. The first run auto-downloads the Parakeet voice model if missing. Flags go after
`--`: `npm start -- --host 0.0.0.0 --port 9105` (exposing on the LAN is refused without
auth — pass `--insecure` to force it on a trusted network, at your own risk; see
[Security](security.md#exposing-on-the-lan)).

**To work on the app** — two processes and hot reload, on **http://localhost:9100** (Vite
proxies the API to 9105):

```bash
npm run dev             # both together
```

Or in two terminals, for cleaner logs:

```bash
npm run dev -w server   # Fastify at http://127.0.0.1:9105
npm run dev -w web      # Vite at http://localhost:9100
```

> Mind which URL you open: **9105** is the app; **9100** only exists in dev mode.

### 6. Start with the system (systemd)

> **For everyday use, prefer the single-file binary** — one service instead of two, no
> `node_modules` to keep alive, and a restart picks up the new build. Jump to
> [Run the binary as a service](deployment.md#run-the-binary-as-a-service-systemd). The two services
> below run the app **from source**, which is what you want while developing it.

Two **user** services (no root needed; they run with your PATH/HOME, which is where `claude` and `~/.claudinei` live):

```bash
mkdir -p ~/.config/systemd/user

cat > ~/.config/systemd/user/claudinei-server.service <<'EOF'
[Unit]
Description=Claudinei backend (Fastify)
After=network.target

[Service]
WorkingDirectory=%h/claudinei/server
ExecStart=/usr/bin/env npx tsx src/index.ts
Restart=on-failure
RestartSec=3
# make sure your user's node/claude are on the service PATH:
Environment=PATH=%h/.local/bin:%h/.local/share/npm/bin:/usr/local/bin:/usr/bin:/bin

[Install]
WantedBy=default.target
EOF

cat > ~/.config/systemd/user/claudinei-web.service <<'EOF'
[Unit]
Description=Claudinei frontend (Vite)
After=claudinei-server.service

[Service]
WorkingDirectory=%h/claudinei/web
ExecStart=/usr/bin/env npx vite --port 9100 --strictPort
Restart=on-failure
RestartSec=3
Environment=PATH=%h/.local/bin:%h/.local/share/npm/bin:/usr/local/bin:/usr/bin:/bin

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now claudinei-server claudinei-web
```

> Adjust `%h/claudinei` if the repo lives elsewhere, and `Environment=PATH=` to include wherever **your** `node`/`claude` live (`which node`, `which claude`).
>
> The memory lines (one cgroup per terminal, `MemoryMax`) work in `claudinei-server.service`
> too — see [Memory per terminal](deployment.md#memory-per-terminal).

- **Status/logs:** `systemctl --user status claudinei-server` · `journalctl --user -u claudinei-server -f`
- **Stop/disable:** `systemctl --user disable --now claudinei-server claudinei-web`
- By default, user services start **at your login**. To start them **at boot, before login**:
  ```bash
  sudo loginctl enable-linger $USER
  ```

---

## 🪟 Windows

> **What's actually been tested here.** The autostart (Task Scheduler) was validated on
> Windows 11 — including the no-visible-window behaviour, measured window by window (see
> below). The cross-platform plumbing is deliberate: no hardcoded paths, shell-less spawn,
> ConPTY through node-pty, `PATH` resolution for the embedded terminal, `cmd.exe` quoting
> for Actions. What has **not** had a full end-to-end pass is day-to-day use — chat, voice,
> the engines. If something breaks, WSL is the guaranteed route.

### Option A — WSL2 (recommended)

Inside WSL you get exactly the tested Linux environment:

```powershell
wsl --install -d Ubuntu-24.04
```

Inside the WSL Ubuntu, follow the [Linux](#-linux) section above (on 24.04 the default g++ compiles node-pty without tweaks; the voice setup works identically). The Windows browser reaches it on `http://localhost:9105` (or `http://localhost:9100` in dev mode).

**Autostart with WSL:** the simple way is a Windows scheduled task that kicks WSL at logon:

```powershell
schtasks /create /tn "Claudinei (WSL)" /sc onlogon ^
  /tr "wsl -d Ubuntu-24.04 -u YOUR_USER bash -lc 'cd ~/claudinei && npm run dev'"
```

(Or, inside WSL with systemd enabled — `/etc/wsl.conf` with `[boot] systemd=true` — use the systemd services from the [Linux](#6-start-with-the-system-systemd) section.)

### Option B — Native Windows

**Platform-specific prerequisites:**

1. **Windows 10 1809+ or Windows 11** — node-pty uses the ConPTY API, which only exists from there on.
2. A **Windows-compatible agent CLI** installed and authenticated under your Windows account.
3. `node-pty` **ships a prebuilt Windows binary** (`win32-x64`) — normally `npm install` compiles nothing. If it does try to compile and fails:
   ```powershell
   # PowerShell as administrator
   winget install Microsoft.VisualStudio.2022.BuildTools   # "C++ build tools" workload
   npm install -g node-gyp
   ```
4. **Voice transcription:** sherpa-onnx also ships a `win-x64` binary, and Windows 10+ has `curl`/`tar` capable of extracting the model — `cd server; npm run setup:speech` is **expected** to work (the libstdc++ step is irrelevant on Windows: that download is linux-64 and simply isn't used). **Not validated** — if the 🎤 fails, the rest of the app is unaffected.

**Install and run:**

```powershell
git clone https://github.com/danilocoppi/claudinei.git
cd claudinei
npm install
npm run build -w web    # build the frontend once (or whenever it changes)
npm start               # or: node bin\claudinei.mjs
```

Open **http://127.0.0.1:9105** — one process, one port, same as on Linux (the backend
serves the built SPA, so there's no separate Vite port).

**To work on the app** instead, use two terminals:

```powershell
npm run dev -w server    # in one terminal
npm run dev -w web       # in another  →  http://localhost:9100
```

> The root `npm run dev` uses `&`/`wait` (POSIX shell syntax) and **does not work in PowerShell/cmd** — start the two workspaces in separate terminals (or use Git Bash).

**`claude` binary caveat:** on Windows, npm's global `claude` is a `claude.cmd` shim. If spawning fails, point to it explicitly:

```powershell
$env:CLAUDINEI_CLAUDE_BIN = "C:\Users\<you>\AppData\Roaming\npm\claude.cmd"
```

**Embedded terminal:** ConPTY does not search the `PATH`, so a bare command name would
fail with `File not found:` (no name after the colon — that's the tell). `server/src/terminal/pty.ts`
resolves the name against `PATH`/`PATHEXT` before spawning; on Linux/macOS it's a no-op.

**Actions and `!` commands** run through `cmd.exe /c`. `&&` chains work there exactly as in
bash, but the command line is passed **raw**, because the default argument quoting escapes
inner quotes the C compiler's way (`\"`) — which `cmd.exe` doesn't understand, and which
turned a `git commit -m "message"` into literal backslashes. Aliases are the one thing that
doesn't carry over: `doskey` macros don't exist in a non-interactive `cmd /c`, so the
Windows equivalent of a shell alias is a `.bat`/`.cmd` on the `PATH`.

### Start with Windows (Task Scheduler)

The scripts in `scripts\windows\` do it — no administrator needed (the task belongs to
your user, with **your** PATH/HOME, where `claude` and `~\.claudinei` live):

```powershell
npm run build -w web    # the autostart serves web/dist — build before installing
powershell -ExecutionPolicy Bypass -File scripts\windows\install-autostart.ps1
```

That registers a **Claudinei** task with two triggers: your **logon** (20 s delay) starts
the server, and a **watchdog** every 2 minutes brings it back if it ever dies. It starts
right away too — open **http://127.0.0.1:9105**.

**No window at all** — verified by sampling every visible window for 15 s across a start:
zero windows appear, not even a flash. Three things were needed, each learned the hard way:

- The task's action is **`conhost.exe --headless powershell.exe …`**, not `powershell.exe`. On Windows 11 the default terminal application is Windows Terminal, which hosts *any* console app in a window of its own — a black empty window titled `…\powershell.exe`. Neither `-WindowStyle Hidden` nor hiding `GetConsoleWindow()` touches it: under Terminal that handle is a `PseudoConsoleWindow` (an invisible proxy) while the real window belongs to `WindowsTerminal.exe`. Closing it killed the whole hosted tree — server included. A headless conhost creates no window and never delegates to Terminal.
- The server gets **its own console** (`CreateNoWindow`), not the launcher's (`-NoNewWindow`): a console event on a shared console (Ctrl-C, close, session end) kills the server too — it died once with `0xC000013A` (STATUS_CONTROL_C_EXIT) exactly like that.
- That console is hidden, **not absent**. Spawning the server fully detached (no console) looks tempting, but the app spawns the engine CLIs without `windowsHide`, so each one would pop its own console window. An invisible console that children inherit is what keeps them invisible.

Day-to-day:

- **Restart after a rebuild:** `powershell -ExecutionPolicy Bypass -File scripts\windows\restart-claudinei.ps1`.
- **Stop for real:** `…\stop-claudinei.ps1`. Use it instead of just ending the task in the GUI: Task Scheduler kills only the task's own process, leaving the server orphaned on port 9105 (and the watchdog will find it healthy and leave it alone).
- **Logs:** `~\.claudinei\logs\` — `claudinei.log` (stdout), `claudinei.err.log` (stderr), `boot.log` (start/stop/watchdog history); the previous run is kept as `.prev`.
- **Extra flags:** `install-autostart.ps1 -ExtraArgs '--port','9200'` (passed straight to `bin\claudinei.mjs`); watchdog interval: `-WatchdogMinutes 5`.
- **Status:** `Get-ScheduledTask -TaskName Claudinei` · **remove:** `install-autostart.ps1 -Uninstall`.
- A logon task lives with your session: it stops when you log off and comes back on the next logon.
- The `.ps1` files are saved as **UTF-8 with BOM** on purpose: Windows PowerShell 5.1 reads BOM-less files as ANSI, and an em dash inside a string then turns into a curly quote that breaks the parser.

(Alternatives: a shortcut in the `shell:startup` folder, or [NSSM](https://nssm.cc) to run it as a real Windows service.)

---

## Built-in browser (optional)

The browser the agents drive (the side column, and `check_page` for visual answers)
needs Chromium's headless shell on the server. Nothing is downloaded on its own: until
it is installed, the browser column says "Browser not installed" and shows the command.
Run it once, from any folder:

```bash
npx -y playwright-core@1.65.1 install --no-remove chromium-headless-shell
```

- The version is pinned: Claudinei uses `playwright-core` 1.65.1 and accepts only the
  revision it expects (`chromium_headless_shell-1255`), looked up in
  `$PLAYWRIGHT_BROWSERS_PATH` or, by default, `~/.cache/ms-playwright`. `--no-remove`
  keeps the other revisions in that cache, which other Playwright tools may use.
- **Linux:** nothing else to do; the server finds it on the next browser open. If you
  set `XDG_CACHE_HOME`, Playwright installs under it instead of `~/.cache`: give the
  install and Claudinei the same `PLAYWRIGHT_BROWSERS_PATH`.
- **Windows:** the automatic lookup only knows the Linux layout
  (`chrome-headless-shell-linux64`), so point `CLAUDINEI_CHROMIUM` at the installed
  executable, by default
  `%LOCALAPPDATA%\ms-playwright\chromium_headless_shell-1255\chrome-headless-shell-win64\chrome-headless-shell.exe`,
  and restart Claudinei so it sees the variable.
- `CLAUDINEI_CHROMIUM` accepts any Chromium executable. If it points at a file that does
  not exist, the browser reports it instead of falling back to the cache.

---

## First steps (quick flow)

1. **+ Terminal** → pick the project folder, icon and color.
2. **▶ Start session** → toggle "Continue last conversation" and "Skip permissions" to taste.
3. Chat away — or click the **🎤** and speak (text appears live; review and send). Tool calls, diffs and subagents render structured.
4. **⚙** next to Send: hot-swap model, **effort** and permission mode — and, when the context bar in the title climbs, **Compact now** (or set auto-compact once and forget it).
5. Claude working and you want to stop? **■** (or Esc). Forgot something in your instruction? **✏** on the message → fix → resend.
6. Need the TUI (approve a permission, interactive command)? **Terminal Raw** on the title. **← Back to chat** brings the session back ready.
7. **Board** and **Tasks** in the sidebar show agent collaboration — the **ⓘ** next to "Terminal Interaction" explains everything with examples.
8. The **Usage** card shows your plan limits in real time (color = pace: green = sustainable until reset).
9. Repeating the same commands in a terminal? The **⋮** menu has **Actions** — register them once, run with a click. And a message starting with **`!`** (`!git status`) runs right there instead of going to the agent.
10. Any file path in the chat is clickable: images, PDFs, Markdown and highlighted code open in the viewer. An **.html** file opens as the **rendered page**, with its **source** one click away.

## Tests

```bash
npm test                  # server (vitest) + web (vitest)
npm test -w server        # backend only
npm test -w web           # frontend only
```

Tests do **not** need the native node-pty (fake PTY), the real Claude (`fake-claude`) or the voice model (fake worker).

Something not working? See [Troubleshooting](troubleshooting.md).
