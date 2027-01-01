# Configuration

Claudinei needs no configuration file. Defaults work out of the box; environment
variables override them, and a few have a command-line flag too (`--host`, `--port`,
`--tls-cert`, `--tls-key`, `--behind-proxy`, `--insecure` — pass them after `--` with
`npm start`).

## Where data lives

Data lives in `~/.claudinei/` (SQLite, uploads, voice model). Upgrading from an older
install? The legacy `~/.termaster/` folder is migrated automatically on first boot.

The frontend talks to the backend via REST + WebSocket (`/ws` for session events;
`/ws/terminal/:id` for the embedded terminal's binary channel), on the backend port
(`9105` by default; in dev mode Vite serves the UI on `9100` and proxies to it).

## Kimi and OpenCode

Use a Kimi CLI with ACP support and an OpenCode CLI with the 1.x HTTP API.
The tested beta and exact scenarios are in the [channel matrix](canais-kimi-opencode.md).
Prefer the native executable for `CLAUDINEI_OPENCODE_BIN`. On Linux, the
server uses `/usr/bin/setpriv` to tie that executable to its parent. A wrapper
that starts a separate background process can break this guarantee.

Claudinei reads `OPENCODE_CONFIG_CONTENT` as JSON with comments and trailing
commas, preserving other MCP entries and quoted environment placeholders.
It sets the Hermes entry for the current tab in the child environment. It
does not edit the user's configuration. No shared server address or password
is needed. The server chooses its own loopback endpoint and credentials.

## Environment variables

| Variable | Default | What it does |
|---|---|---|
| `CLAUDINEI_PORT` | `9105` | backend/app port |
| `CLAUDINEI_REMOTE_ORIGIN` | current HTTPS origin | Trusted HTTPS address for [phone pairing](security.md#temporary-phone-control), without a path. Does not change listeners or create a tunnel. |
| `CLAUDINEI_REMOTE_SSH`, `CLAUDINEI_REMOTE_KEY` | unset | Dedicated SSH user@host and absolute private key path for the [manual VPS tunnel](security.md#optional-ssh-tunnel-through-a-vps). |
| `CLAUDINEI_REMOTE_OWNER_ID` | `1` | Numeric admin ID allowed to use the service-managed SSH tunnel. Other admins can [set up their own VPS](security.md#set-up-your-own-vps) locally. |
| `CLAUDINEI_REMOTE_SSH_PORT`, `CLAUDINEI_REMOTE_VPS_PORT` | 22, 19105 | VPS SSH port and loopback-only reverse forwarding port. |
| `CLAUDINEI_TLS_CERT` | — | certificate (PEM) to serve HTTPS directly; needs `CLAUDINEI_TLS_KEY` too — see [HTTPS served by Claudinei itself](security.md#https-served-by-claudinei-itself-optional) |
| `CLAUDINEI_TLS_KEY` | — | private key (PEM) that goes with the certificate |
| `CLAUDINEI_TRUSTED_PROXY` | — | `1` when a reverse proxy sits in front — see [Behind a reverse proxy](security.md#behind-a-reverse-proxy--use---behind-proxy) |
| `CLAUDINEI_HOST` | `127.0.0.1` | bind address (`0.0.0.0` to expose on the LAN — requires at least one user configured, or `--insecure`; see [Multi-user authentication](security.md#multi-user-authentication)) |
| `CLAUDINEI_PRIVATE_CARDS` | enabled | Set to `0` to disable private cards and their vault API. |
| `CLAUDINEI_OP_DISABLED` | unset | Set to `1` to disable only 1Password. Manual input remains available. |
| `CLAUDINEI_OP_BIN` | `op` on the service PATH | Absolute CLI path. Only absolute PATH entries are searched. Project directories and links into them are excluded. A bad override does not fall back to PATH. |
| `OP_ACCOUNT`, `OP_CONFIG_DIR` | CLI defaults | Account for desktop integration and CLI configuration directory. |
| `OP_SERVICE_ACCOUNT_TOKEN` | unset | Service account for [CLI 2.18+](https://www.1password.dev/service-accounts/use-with-1password-cli). |
| `OP_CONNECT_HOST`, `OP_CONNECT_TOKEN` | unset | [Connect](https://www.1password.dev/connect/cli) takes priority over the service account. Set both or remove both. An incomplete pair fails closed. |
| `CLAUDINEI_DB` | `~/.claudinei/claudinei.db` | SQLite path |
| `CLAUDINEI_CLAUDE_BIN` | `claude` | Claude Code binary (useful on Windows/out-of-PATH installs) |
| `CLAUDINEI_CODEX_BIN` | `codex` | Codex CLI binary |
| `CLAUDINEI_CODEX_SANDBOX` | `danger-full-access` | Codex shell profile. Also accepts `workspace-write` or `read-only`. |
| `CLAUDINEI_CODEX_PROJECT_SANDBOX` | `{}` | JSON object mapping exact absolute project paths to Codex shell profiles, e.g. `{"/srv/docs":"read-only"}`. |
| `CLAUDINEI_CHAIN_TOKEN_BUDGET` | `0` | Integer token threshold for new Hermes delegations in a chain. Zero disables the check. Running and queued tasks continue. |
| `CLAUDINEI_OPENCODE_BIN` | `opencode` | OpenCode CLI binary |
| `CLAUDINEI_KIMI_BIN` | `kimi` | Kimi Code CLI binary |
| `CLAUDINEI_GH_BIN` | `gh` on the service PATH | GitHub CLI executable for workflow triggers. Use an absolute path if the service cannot find it. |
| `CLAUDINEI_KIMI_HOMES` | `~/.claudinei/kimi-homes` | per-project Kimi data folders |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | where Claude Code keeps transcripts (history) and credentials (usage card) |
| `CLAUDINEI_SPEECH` | `~/.claudinei/speech` | voice model folder (Parakeet) |
| `CLAUDINEI_UPLOADS` | `~/.claudinei/uploads` | chat uploads (automatic rotation) |
| `CLAUDINEI_SCHEDULES` | `~/.claudinei/schedules` | scheduled-task results on disk |
| `CLAUDINEI_PROGRESS` | `~/.claudinei/acompanhamento` | task progress published by the agents |
| `CLAUDINEI_PAGES` | `pages/` next to the database | visual answers (pages) published by the agents |
| `CLAUDINEI_SCRATCH` | `~/.claudinei/scratch` | base folder for temporary terminals |
| `CLAUDINEI_CHROMIUM` | Playwright's headless shell (revision 1255) in `$PLAYWRIGHT_BROWSERS_PATH`, or `~/.cache/ms-playwright` if unset | Chromium executable for the built-in browser; required on Windows — see [Built-in browser](install.md#built-in-browser-optional) |
| `CLAUDINEI_CGROUPS` | — | `1` puts each terminal in its own cgroup (needs `Delegate=yes`) — see [Memory per terminal](deployment.md#memory-per-terminal) |
| `CLAUDINEI_API` | `http://127.0.0.1:<port>` | URL the hermes MCP uses to talk to the backend |
| `CLAUDINEI_HERMES_SCRIPT` | `server/hermes/hermes-mcp.mjs` | hermes MCP server path |
| `CLAUDINEI_HERMES_COMMAND` | the running `node` | interpreter that starts the hermes MCP |
| `CLAUDINEI_HERMES_ARGS` | — | extra args for it, as a JSON array |
| `CLAUDINEI_KEEP_SESSIONS` | `5` | finished sessions kept per project (startup prune) |
