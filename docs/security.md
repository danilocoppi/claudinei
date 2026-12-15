# Security

By default Claudinei listens on **`127.0.0.1` only** — nothing is exposed to the
network. This page covers what changes when you open it up: logins and users, LAN
exposure, HTTPS (served directly or by a reverse proxy) and how rendered HTML previews
are isolated. The related flags and variables are listed in
[Configuration](configuration.md).

## Multi-user authentication

The first time you open **http://127.0.0.1:9105** you get a **Create master account** screen — pick a username and password and you become the first admin. This setup screen only works from **localhost**; it won't render if you're already being reached over the LAN.

From then on, **every access requires login** — localhost included. The session lives in an `httpOnly` cookie that lasts **7 days**; close the tab, come back later, and you're still in.

### Exposing on the LAN

Once at least one user exists, `--host 0.0.0.0` works **without** `--insecure` — remote visitors land on the login screen instead of a bare shell:

```bash
npm start -- --host 0.0.0.0                 # auth is configured → visitors get the login screen
npm start -- --host 0.0.0.0 --insecure      # skip auth on purpose (trusted network only, at your own risk)
```

With **zero** users configured, `--host 0.0.0.0` **without** `--insecure` is refused at boot — the server won't start at all, so you can't accidentally expose an unauthenticated instance. `--insecure` still exists for that case, if you really want to skip auth.

### Administration

The **👤** menu (sidebar) gives admins:

- **Manage users** — create, edit and delete users; toggle the **admin** flag; restrict each non-admin user to specific terminals (per-terminal access). Non-admin users only see the terminals they've been granted, and don't see **+ Terminal**, **Usage** or filesystem browsing.
- **Revoke all sessions** — bumps every user's token version, sending every logged-in browser (including yours) back to the login screen.
- **Automatic lockout** — 5 failed login attempts on an account locks it for **15 minutes**.

Accounts can also be limited to certain days and hours — see
[Access by days and hours](user-access-hours.md).

### Change password

Any user can change their own password from the **👤** menu. This invalidates that user's other sessions — other browsers/devices logged in as that user are signed out right away.

### Forgot the master password?

Stop the server and clear the users table:

```bash
sqlite3 ~/.claudinei/claudinei.db "DELETE FROM users;"
```

The next access from `localhost` shows **Create master account** again.

## HTTPS served by Claudinei itself (optional)

Point it at a certificate and it speaks TLS directly — no proxy in the middle:

```bash
claudinei --tls-cert /etc/ssl/claudinei/cert.pem --tls-key /etc/ssl/claudinei/key.pem
```

In a systemd unit, the environment variables are usually handier:

```ini
Environment=CLAUDINEI_TLS_CERT=/etc/ssl/claudinei/cert.pem
Environment=CLAUDINEI_TLS_KEY=/etc/ssl/claudinei/key.pem
```

**Off by default** — running on localhost shouldn't require a certificate. Give
both files and it starts on `https://`; give neither and nothing changes. Give
only one and it **refuses to start**: silently falling back to HTTP would leave
you believing you're encrypted when you're not.

The browser side needs no change — the app already picks `wss://` for its
WebSockets when the page is HTTPS, so chat and terminals follow along.

> **This is usually the better option here, and not just for convenience.** With a
> reverse proxy, every request arrives from `127.0.0.1`, so the server can no
> longer tell you-at-the-keyboard from a stranger on the internet — which is why
> `--behind-proxy` has to switch off "open folder", VS Code, `!` commands and
> Actions *for everyone*. Serving TLS here keeps the real client IP, so those keep
> working for you locally while remote users stay locked out of them.
>
> What a proxy still does better: **renewing certificates**. Caddy handles Let's
> Encrypt on its own; Claudinei only reads the files you point it at, so plan a
> `certbot` (or similar) renewal plus a restart.

## Behind a reverse proxy — use `--behind-proxy`

If you put nginx/Caddy in front (the usual way to add HTTPS), **turn this on**:

```bash
claudinei --behind-proxy          # or: CLAUDINEI_TRUSTED_PROXY=1
```

Without it there is a real hole, and it is not subtle. Several privileged
routes — creating the **first admin**, opening a folder / VS Code / your terminal,
`!` shell commands, and running **Actions** — are allowed only for requests
coming from the server's own machine, decided by the socket's peer IP. With a
proxy in front, the peer is *the proxy*, on `127.0.0.1`. So **every request from
the internet looks local**, and those routes open up to anyone who reaches the
proxy.

With the flag on, loopback stops counting as proof of "the owner at the keyboard":
those routes are refused for everyone, the session cookie gains `Secure`, and HSTS
is sent. Chat and terminals keep working normally — they're behind login + RBAC.

The proxy must pass the browser's host along: either keep the original `Host`
(nginx: `proxy_set_header Host $host;`) or send `X-Forwarded-Host`. Claudinei only
accepts WebSockets and writes to `/api` whose `Origin` matches that host, so with
nginx's default (`Host $proxy_host`, no `X-Forwarded-Host`) every write is refused.

> **Create the first admin *before* enabling it.** With the flag on, the setup
> screen is blocked for everyone (that's the point) — so run once without it, on
> localhost, create your admin, then restart with the proxy. The server warns at
> boot if it starts with the flag and zero users.

## ⚠️ Plain HTTP by default

Unless you give it a certificate ([above](#https-served-by-claudinei-itself-optional)),
the app speaks plain HTTP — over the LAN, the password and the session cookie travel
**in cleartext**. Fine for a quick session on a trusted home network; for anything more
serious, serve HTTPS directly or put a **reverse proxy with HTTPS** (nginx, Caddy, …) in
front of Claudinei — and remember [`--behind-proxy`](#behind-a-reverse-proxy--use---behind-proxy).

For a tool that is effectively *shell as a service*, the calmest option is not a
public port at all: **Tailscale/WireGuard** gives you remote access without
exposing anything to the internet.

## Agent permissions

Claude Code can ask for approval through chat cards outside bypass mode. Kimi and
OpenCode run unattended. Codex keeps its full-access default for existing installations.
Set `CLAUDINEI_CODEX_SANDBOX=read-only` or `workspace-write` for more restrictive
shell execution. Per-folder overrides use `CLAUDINEI_CODEX_PROJECT_SANDBOX` in
[Configuration](configuration.md). They apply to new and resumed Codex processes,
including terminal mode. Read-only side conversations retain their restriction.
Treat MCP integrations and other engines separately. A shell profile alone cannot
provide isolation between operating system users.

On Unix, startup restricts the default data and upload directories to their owner
(0700) and the default database and its WAL and SHM files to 0600. New uploads use
0600. Administrators manage custom storage directories and Windows ACLs separately.

## Rendered HTML previews

Clicking an `.html` file opens the rendered **Page**, with **Source** one click
away. The page runs inside a `sandbox`ed iframe **without** `allow-same-origin`:
its scripts land on an opaque origin, so they can't read the session cookie or
storage, can't touch the app's DOM, and `connect-src 'none'` stops them from
calling anything with `fetch`/XHR. Scripts still run, which is what makes a real
page (galleries, filters) look like itself.

An opaque origin also sends no cookie — so the CSS and images that page loads
can't authenticate the usual way. The viewer mints a **capability URL** instead:
`/api/files/preview/<random token>/<real path>`, mirroring the real directory
layout so relative `src`/`href` resolve on their own. It is read-only, expires in
**10 minutes**, is confined to the project the file belongs to, is bound to the
address that requested it, and is the single route served without a session. It
grants nothing new: whoever minted it could already read those files.

Since that token rides in the URL, every subresource is pinned to the serving
origin — otherwise a single `<img src="https://elsewhere/?t=…">` would carry the
capability away. Practical consequence: **a page that pulls CSS, fonts or
scripts from a CDN renders without them.** Local assets are unaffected.
