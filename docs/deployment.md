# Deployment

How to build Claudinei for everyday use: the production frontend build, the
single-file binary, and the binary as a systemd user service with memory isolation
per terminal. Installing from source, the compiler requirements and the Windows
autostart (Task Scheduler) are in [Installation](install.md).

## Production build

The backend runs straight from TypeScript via `tsx` (no build step). The frontend:

```bash
npm run build -w web      # tsc + vite build → web/dist
cd web && npx vite preview --port 9100   # serves the build (same proxy to 9105)
```

For day-to-day local use, dev mode is enough and is how the app was validated. If you prefer serving the build on autostart, swap the `claudinei-web.service` `ExecStart` (see [Start with the system](install.md#6-start-with-the-system-systemd)) for `npx vite preview --port 9100 --strictPort`.

## Single-file binary (`npm run package`)

Build a **self-contained executable** with the server, the SPA and the native libs (sqlite, node-pty, voice) all inside one file — no Node/npm needed on the target machine:

```bash
npm run package          # → release/claudinei-linux-x64  (~130 MB)
./release/claudinei-linux-x64          # runs on http://127.0.0.1:9105
./release/claudinei-linux-x64 --host 0.0.0.0               # expose on the LAN — login required
./release/claudinei-linux-x64 --host 0.0.0.0 --insecure    # expose with auth deliberately skipped
```

On first launch the binary extracts its bundled native libs to a cache
(`~/.cache/claudinei/native-<version>/`, or `$XDG_CACHE_HOME`) and — the first time
you use the 🎤 — downloads the Parakeet voice model (~630 MB) to `~/.claudinei/speech`.
Later launches reuse both. The Claude Code CLI is still a prerequisite on the target
(the binary drives it), and so is the built-in browser's Chromium if you use it: the
binary carries `playwright-core` but no browser (see
[Built-in browser](install.md#built-in-browser-optional)). Everything else is in the
file.

**Caveats — read before shipping the binary:**
- **One binary per platform.** `npm run package` builds for the machine it runs on
  (the native prebuilts are platform-specific). Windows/macOS binaries must be built
  on those platforms (or a CI matrix) — there is no cross-build from a single machine.
  Building requires the native modules to be compiled first (see
  [the compiler gotcha](install.md#2-the-compiler-gotcha-important)); the packager fails
  fast if a prebuilt `.node` is missing.
- **Needs a writable cache.** If `~/.cache` (or `$XDG_CACHE_HOME`) isn't writable, set
  `XDG_CACHE_HOME` to a writable dir. A version bump extracts into a fresh
  `native-<version>` folder (the old one can be deleted by hand).
- **Antivirus / corporate policy** sometimes flags self-extracting executables. If the
  binary is blocked, fall back to `npm start` (the non-packaged single command) or dev mode.

## Run the binary as a service (systemd)

The binary serves the SPA **and** the API on one port (9105), so it's a **single** user
service — no root needed (it runs with your PATH/HOME, where `claude`/`codex`/`opencode`/`kimi`
and `~/.claudinei` live):

```bash
mkdir -p ~/.config/systemd/user

cat > ~/.config/systemd/user/claudinei.service <<'EOF'
[Unit]
Description=Claudinei
After=network.target

[Service]
ExecStart=%h/claudinei/release/claudinei-linux-x64
# expose on the LAN instead? use:
# ExecStart=%h/claudinei/release/claudinei-linux-x64 --host 0.0.0.0
# serve HTTPS yourself (see "HTTPS served by Claudinei itself" in docs/security.md):
# Environment=CLAUDINEI_TLS_CERT=/etc/ssl/claudinei/cert.pem
# Environment=CLAUDINEI_TLS_KEY=/etc/ssl/claudinei/key.pem
# or, if a reverse proxy terminates TLS in front of you:
# Environment=CLAUDINEI_TRUSTED_PROXY=1
Restart=on-failure
RestartSec=3
# claude/codex/opencode/kimi must be on the service PATH (check with `which claude`):
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
# memory: let the service create its own sub-cgroups (one per terminal):
Delegate=yes
# when the kernel OOM-kills a process, keep the service running (default: stop it):
OOMPolicy=continue
# hard ceiling for the whole service — size it to your RAM. No MemoryHigh: above it
# the kernel throttles the whole service (server and every terminal), not just the
# terminal that grew, and kills nobody:
MemoryMax=40G
# put each terminal in its own cgroup (needs Delegate=yes):
Environment=CLAUDINEI_CGROUPS=1

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now claudinei
```

> Adjust `%h/claudinei` if the repo lives elsewhere, and `Environment=PATH=`
> to include wherever **your** `node`/`claude` live.

The HTTPS and reverse-proxy options in the unit are explained in
[Security](security.md#https-served-by-claudinei-itself-optional).

### Memory per terminal

With `Delegate=yes` and `CLAUDINEI_CGROUPS=1`, each terminal
(project + engine) runs in its own cgroup inside the service, `t-<id>-<engine>`, with the
engine CLI, its MCPs and whatever its agents start (an "open in terminal" session goes
there too); project actions (`npm run dev`, builds) run in `acoes`, the server sits in
`principal`, voice transcription in `fala` and the built-in browser in `navegador`. Each
terminal (and `acoes`) has its own ceiling, `MemoryMax` − 2 GiB, so when one of them
blows up the overflow is settled inside it: the kernel kills a process there, normally
the job that grew, and the server and the other terminals keep running. Terminal and action
processes also get `oom_score_adj` 500, so the server is the last candidate. If
systemd-oomd steps in, it picks one cgroup, normally the terminal under pressure, instead
of the whole service. To see who is using memory (`systemd-cgtop` has no `--user`; give it
the service's cgroup instead):

```bash
CG=$(systemctl --user show claudinei -p ControlGroup --value)
systemd-cgtop -m "$CG"                                # live, sorted by memory
cat /sys/fs/cgroup$CG/t-<id>-<engine>/memory.current  # one terminal, in bytes
```

On a 64 GB machine, `MemoryMax=40G` leaves ~24 GB for the rest; adjust it to your RAM.
After changing `MemoryMax`, restart the service: the terminal ceiling is read at startup.
Without `CLAUDINEI_CGROUPS=1` everything stays in a single cgroup, as before. The startup
log says when the unit lacks `Delegate=yes` (or it could not be confirmed) and when it
lacks `OOMPolicy=continue`.

The same memory lines work in the from-source `claudinei-server.service`
([Start with the system](install.md#6-start-with-the-system-systemd)).

### Day-to-day

- **Status/logs:** `systemctl --user status claudinei` · `journalctl --user -u claudinei -f`
- **After a rebuild** (`npm run package`): `systemctl --user restart claudinei` picks up the new binary.
- **Stop/disable:** `systemctl --user disable --now claudinei`
- User services start **at your login**. To start at boot, before login: `sudo loginctl enable-linger $USER`.

Then open **http://127.0.0.1:9105** — the whole app is on that one port (there is no
separate Vite port; that only exists in `npm run dev`).

On Windows, the equivalent is the Task Scheduler autostart in
[Installation](install.md#start-with-windows-task-scheduler).
