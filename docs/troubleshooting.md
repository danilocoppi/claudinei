# Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `EADDRINUSE 127.0.0.1:9105` on startup | a backend is already running (another terminal, systemd, background) | `pkill -f "tsx.*src/index.ts"` (or `systemctl --user stop claudinei-server`) and start again |
| Embedded terminal errors on open | node-pty without a compiled binary (Linux, old g++) | **Linux → [the compiler gotcha](install.md#2-the-compiler-gotcha-important)** section |
| 🎤 says "transcription model not installed" | voice setup never ran | `cd server && npm run setup:speech` — see [Voice transcription](install.md#3-voice-transcription-optional-recommended) |
| 🎤 Hybrid and Balanced are disabled | optional Turbo backend missing | Follow [Turbo setup](install.md#optional-whisper-large-v3-turbo) on the server and reopen Settings. |
| 🎤 Hybrid finishes with Parakeet or TAGARELA v2 | busy GPU or Turbo failed | Check `nvidia-smi` on the server. Turbo needs 2560 MiB free to start, 512 MiB once loaded and utilization below 90%. After a worker failure it retries on the next request after one minute. |
| 🎤 warns about low signal | low input gain or wrong device | Check the input meter in **Settings → Voice** and speak closer to the selected microphone. |
| 🎤 picks up music or another voice | loudspeakers, a monitor input or automatic gain | Select a physical microphone, try headphones and test with automatic gain off. Speech detection cannot separate two voices. |
| 🎤 saved microphone unavailable | device disconnected or browser changed its ID | Reconnect it or select **System default** in **Settings → Voice** and save. |
| Browser column says "Browser not installed" | Chromium's headless shell was never installed (nothing is downloaded on its own), or on Windows `CLAUDINEI_CHROMIUM` is not set | `npx -y playwright-core@1.65.1 install --no-remove chromium-headless-shell` — see [Built-in browser](install.md#built-in-browser-optional) |
| Usage card doesn't show | no `~/.claude/.credentials.json` (Claude Code not logged in) | run `claude` and log in |
| Embedded terminal: "disconnected" banner | backend crashed/restarted | click **Reconnect** — the session comes back with `--resume` |
| Emojis as □ | old emoji font (Linux) | `scripts/install-emoji-font.sh` + fully restart the browser |
| Session stuck "in terminal" after a crash | process killed without cleanup | restart the backend — boot normalizes it to `stopped` |
| Port 9105/9100 taken | another instance | `CLAUDINEI_PORT=…` and adjust the proxy in `web/vite.config.ts` |

See also: [Installation](install.md) · [Deployment](deployment.md) ·
[Configuration](configuration.md).
