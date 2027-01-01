# Features

Claudinei is a local web harness for coding agents: Claude Code, Codex, Kimi and
OpenCode. It wraps the official CLIs instead of replacing them. Each project gets a
terminal with its agent, and every terminal is visible and controllable from one
browser tab, on the desktop or on the phone. This page lists what it does, grouped by
the four things it adds over an agent in a plain terminal:

- [See more](#see-more): what each agent is doing, without reading the whole chat.
- [Stay in control](#stay-in-control): stop, rewind, branch and approve from the browser.
- [Everything built in](#everything-built-in): engines, voice, schedules, actions and
  the rest, in one place.
- [Many projects, continuously](#many-projects-continuously): dozens of terminals
  working in parallel, and surviving restarts.

To install it, see [Installation](install.md).

## Guides by topic

Guias em português, por tarefa.

- **Automatizar trabalho** · [Começar com um modelo ou montar etapas](automacoes.md) · [Programar em TypeScript](automacoes-typescript.md) · [Iniciar por evento](gatilhos-automacoes.md) · [Entender o diário e a retomada](diario-automacoes.md)
- **Autorizar acessos** · [Cofre local](cofre.md) · [Cartão privado e 1Password](automacoes-e-credenciais.md) · [Credenciais nas automações](credenciais-nas-automacoes.md)
- **Acompanhar gastos** · [Assinaturas e orçamentos](uso-e-orcamentos.md) · [Como o consumo é calculado](consumo-financeiro.md)
- **Trabalhar no navegador** · [Entrar em sites, transferir arquivos e gravar passos](navegador-uso-diario.md)
- **Escolher motores** · [Kimi e OpenCode no chat](revisao-chats-kimi-opencode.md) · [Contrato para acrescentar um motor](contrato-dos-chats.md) · [Motores por ACP](motores-acp.md) · [Canais do Kimi e OpenCode](canais-kimi-opencode.md)
- **Administrar o servidor** · [Desligar recursos](desligar-recursos.md) · [Desempenho sem GPU](desempenho-sem-gpu.md) · [Ensaiar a migração](ensaio-migracao.md)

## See more

### The conversation

- **Rich chat.** Markdown, collapsible tool calls, diffs of each edit and token-by-token
  streaming, rendered from each engine's structured output, so you read the work
  instead of raw JSON.
- **Times in the chat.** Every message shows its time, with the full date on hover or
  tap, a line marks each change of day, and the last answer of a turn shows how long the
  turn took. It works for old conversations too.
- **Subagents and background tasks.** Running subagents and background shell tasks show
  up above the input. Select an agent to see its latest update, declared steps,
  and recent actions. Step counts use the agent's own plan when available.
  Without a plan, the panel shows observed activity. Expand the instructions
  separately to read the original prompt. Claude background tasks have individual
  Stop buttons. Codex shows linked child threads while the engine reports them.
  When only background tasks remain, the sidebar keeps the
  terminal in the Working strip and shows a clock with the task count on collapsed
  cards. Questions and permission requests still take priority. A shell process
  keeps the background indicator until it exits, even if it is a long-lived server.
- **Status at a glance.** Every terminal shows a face and a state (working, waiting for
  you, asking permission, awaiting your answer, compacting), and a Working strip lists
  every session in activity. Desktop notifications fire when an agent finishes, dies,
  asks a question or needs permission.
- **Heads-ups.** In Claude sessions, an optional parallel agent surfaces "You should
  know" notes above the input about something important you may have missed; it can
  be turned off per terminal.

### Progress and visuals

- **Progress column.** Agents publish the state of a long task (`update_progress`):
  what they are doing now, each step with its status, and what they wait for from you.
  A column next to the chat shows it, so you follow the task without scrolling.
- **Built-in browser.** One browser per terminal and engine, in the side column, that
  the agent of any of the four engines drives through tools (`browser_open`,
  `browser_snapshot`, `browser_act`, `browser_screenshot`…) while you watch it live.
  Click to take control. Annotate the screen or pick elements by touch, mouse or name.
  Review the marked image, crops, comments and element details in your draft.
  The size menu and `browser_resize` set the viewport for everyone watching the tab.
  Nothing is downloaded on its own. Install its
  Chromium once on the server, see
  [Built-in browser](install.md#built-in-browser-optional).
- **This terminal's servers.** Dev servers an agent left running are listed per
  terminal, with Open and Stop, and Claudinei offers to stop them when you shut the
  terminal down.
- **Visual answers.** The agent can answer with an HTML page (`show_page`): a chart,
  table, diagram or mockup shown as a card in the conversation, isolated from
  Claudinei. With `check_page` it renders the page headless first and sees its own
  console errors. See [Rendered HTML previews](security.md#rendered-html-previews).

### Files

- **File and folder links.** Paths the agent mentions become links, folders included,
  with Copy path, Copy full path and Reveal in folder.
- **File viewer and editor.** Open a file inline in the chat or in a popup: markdown,
  code, images, PDFs and HTML pages render in place, and a pencil makes documents
  editable without losing the formatted view.

### Context and usage

- **Context meter.** Each engine tab shows the conversation's context usage against
  the active model's window, so you compact before the agent starts forgetting. Claude
  reports usage with each reply of the main conversation (subagents do not count) and
  the window at the end of the turn; Codex reports usage and the session's active window
  through its native protocol ([details](codex-context.md)).
- **Usage card.** Account-limit bars for Claude, Codex and Kimi, with reset times and
  pace coloring: green if your consumption reaches the reset without maxing out, red
  if you are burning too fast. Codex shows the account's quota windows (typically 5
  hours and 7 days), alongside the tokens of its sessions in Claudinei.

## Stay in control

### The turn

- **Stop the turn.** The stop button (or Esc) interrupts the agent mid-work.
- **Edit and resend.** Fix one of your latest messages and send it again; ↑ in an
  empty field walks back through your message history.
- **Undo a turn.** In a folder that is a git working tree, Claudinei takes a snapshot
  at each turn, in hidden git refs (`refs/claudinei/…`). View the real changes of a
  turn, including those made by shell commands, and undo or redo them. In Claude and
  Codex sessions, edit an earlier message to rewind the conversation alone or together
  with the files.
- **Message queue.** While the agent works, what you send waits in an editable queue:
  reorder, edit, remove, send now, or pause it. Additions can also join the current
  turn.
- **Saved prompts.** Keep an idea that is not ready to send, with its attachments, and
  bring it back later.

### Branches

- **Side conversation.** `/side` (or `/btw`) opens a copy of the conversation in the
  side column for a quick question, leaving the main one untouched; Bring back copies
  its last answer into the main message field.
- **Fork.** `/fork <name>` creates a sibling terminal with a copy of the conversation,
  to try another path without re-explaining.
- **Continue in another engine.** Hand the conversation to another engine (Claude hit
  its limit, Codex is better at this): the new session starts with the context of the
  old one.

### Race terminal

Administrators can open **Race terminal** in the sidebar or **⋯ → New Race
terminal** on a project. Select two to four agents and choose the model and
reasoning effort for each. To compare effort levels, pick the same model twice.
Each run uses the provider account configured for that CLI. Agents on the same
account can draw from the same quota.

- **Start together.** Choose a Git repository root with at least one commit.
  Each participant gets the same prompt in a fresh session and a separate detached
  worktree alongside the project. All start from the displayed commit. Local
  edits, untracked files and ignored dependencies stay behind. Each CLI retains
  its own access to services, credentials and shared Git references. Worktrees
  isolate the checked-out files only.
- **Compare.** Watch replies, answer questions and stop individual agents or
  the whole race. Compare elapsed time, changed lines and the tokens and cost
  reported by each engine. Token counts exclude cached input. Review the diff
  and run any checks you need in the working copy before deciding. The preview
  shows up to 256 KiB. Patches above 8 MiB need manual review in the copy.
- **Subscription usage.** Race compares account readings before and after each
  provider runs. Keep the account idle elsewhere. The 5-hour and weekly numbers
  show changes in percentage points, subject to rounding and reporting delays.
  Participants using the same provider share one measurement. Their individual
  estimates are proportional to uncached token counts when all runs complete
  with usage data. Missing readings, expired windows and overlapping races can
  prevent attribution.
- **Decide.** Confirm one solution to apply its changes to the source folder
  without staging or committing. A changed source branch or commit, conflicting
  local edits or a modified solution can block application. The copies remain
  available if this happens. Choosing a winner or discarding the race removes
  **all** its working copies, including ignored files. Save anything else you
  want to keep first.
- **Return later.** Closing the tab leaves the race running. A server restart
  interrupts active participants without rerunning them. Check the source manually
  if application was interrupted. Resolve the open race before starting another
  on the same project.
- **Analyze past races.** Use **History** and **Load earlier races** to find
  older results. **View history** shows a participant’s saved replies and diff.
  **Export JSON** downloads the race with its source commit, prompt, models,
  effort levels, timing, reported usage, account readings, replies, diffs and
  decision. The local database keeps the records without automatic expiration,
  including after cleanup. Diffs can contain sensitive code. Archives exclude
  ignored files, raw tool logs and permission prompts. A patch above 8 MiB or
  an interrupted run can leave an incomplete record.

### Permissions and questions

- **Approval cards (Claude Code).** Outside bypass mode, the agent asks permission in
  the chat: Allow once, Allow for this session, Always in this project, or deny.
  Unanswered requests are denied after a timeout you set. Kimi and OpenCode
  default to automatic approval. Select a prompting mode to review requests.
  OpenCode remembers an approval for the current session only. Codex keeps
  its existing full-access default. See
  [Agent permissions](security.md#agent-permissions).
- **Questions in the chat.** When the agent needs decisions (`AskUserQuestion`), they
  appear as a panel with options and free text, instead of prose you answer in prose.

### Per session

- **Model, effort and permission mode.** Change them per session from ⚙, with the
  efforts each model supports; the permission mode exists only in Claude Code.
  **Compact now** frees context on demand. Admins can change **Auto-compact** for
  all chats, including open sessions. **Native** leaves the decision to the
  agent and respects any profile limit. A **percentage** lets Claudinei check
  usage after each turn, with an earlier profile limit taking precedence.
  **Off** suspends both checks and preserves the saved profile limit.
  In Claude chats, both a percentage and Off disable Claude Code's own
  automatic compaction. Use **Stop** to interrupt an operation already in
  progress. If a long turn fills the model's window, you may need to run
  `/compact` manually. [Codex keeps its native compaction](codex-context.md).
- **The real TUI.** Open the session in an embedded terminal (node-pty and xterm.js) to
  use the engine's own interface for anything the chat does not cover, then go back to
  the chat with the conversation intact.

- **Persistent Kimi and OpenCode chats.** Resume an existing conversation by
  ID, including ones started with the older command-line channel. Idle
  sessions can release their process. Kimi 0.38 queues the next request.
  OpenCode can take a follow-up during a turn, after the first
  request has been sent. Each OpenCode tab has its own private server.
  See the [channel comparison](canais-kimi-opencode.md).

## Everything built in

- **Four engines, chosen per terminal.** Claude Code, Codex, Kimi and OpenCode. Each
  terminal checks the engines it uses, and only those get a tab, so the header is not
  crowded with engines you never open there.
- **Local voice transcription.** The browser sends dictated audio to your Claudinei
  server. Use TAGARELA v2 for Brazilian Portuguese, multilingual Parakeet v3
  on CPU, Whisper Turbo on GPU or hybrid dictation with CPU previews and a
  Turbo final pass. In **Settings → Voice**,
  choose your microphone and test its level for up to 15 seconds. Test audio stays
  in the browser. Your choices are saved per account in this browser. See
  [voice settings](install.md#3-voice-transcription-optional-recommended).
- **Attachments and references.** Drag or paste files into the message; pick a project
  file to reference it; type `@@` to name another terminal for the agent to talk to.
- **Slash commands.** Autocomplete for each engine's commands, plus Claudinei's own:
  `/goal`, `/side`, `/btw`, `/fork`.
- **Schedules.** Open **⋮ → Schedules** from the terminal header or sidebar. Recurring tasks per terminal (every N minutes or hours, daily, weekly,
  monthly or cron), each with its own engine, model and effort, and a history of
  results you can read later.
- **Actions.** Commands a terminal repeats with one click (for example `npm run
  deploy`). They run on the server in a floating window you can drag, minimize and type
  into, and survive a page reload.
- **Shell shortcut.** A message starting with `!` runs in the terminal's folder instead
  of going to the agent: `!ls`, `!git status`.
- **Open on this machine.** From a terminal's menu, open its folder, VS Code or your
  terminal emulator, when you browse from the machine that hosts the server.
- **Configurable shortcuts.** Rebind send, queue, voice, search, Zen mode, browser and
  others in a visual editor that detects conflicts and offers to swap.
- **Appearance.** Eleven themes (dark, light, high contrast and others), accent color,
  fonts, density, chat width, and a Zen mode with just the conversation and the input.
- **Languages.** The interface speaks English, Spanish and Brazilian Portuguese.
- **Multi-user.** Login, per-terminal access for non-admins, lockout after failed
  attempts, and optional access hours per user. See [Security](security.md) and
  [Access by days and hours](user-access-hours.md).
- **Phone-ready.** A mobile layout and an installable app (PWA), so you follow and
  answer agents away from the desk.
- **Single-file binary.** `npm run package` builds one executable to run as a service.
  See [Single-file binary](deployment.md#single-file-binary-npm-run-package).

## Many projects, continuously

### Organize dozens of terminals

- **Sectors, groups and terminals.** A three-level tree for when a dozen projects stop
  fitting in a flat list. Collapse the sidebar into a rail and the depth still reads.
- **List triage.** Pin the terminals you work on daily; running ones rise to a Working
  section; snooze a terminal until later or settle it when it is done for now, without
  touching your organization. Undo a triage change with Ctrl/Cmd+Z by default (the
  shortcut is editable); filter by active or pinned, or search by name.
- **Scratch terminal.** One click creates and opens a terminal in a fresh folder under
  `~/.claudinei/scratch`, for throwaway work.
- **Two terminals on one folder.** Several terminals can point at the same folder, each
  with its own conversation and context.

### Agents that work together

Every terminal is born with the hermes MCP server, a toolset that lets agents
coordinate without you copy-pasting between them.

- **Board.** Agents publish decisions and findings to a shared board (`post_to_board`,
  `read_board`), visible to all of them and to you.
- **Questions between agents.** `ask_agent` asks another project's agent and waits for
  the reply; if the target is mid-turn, a read-only copy of its conversation answers
  instead.
- **Delegation.** `dispatch_task` hands work to another terminal and returns at once.
  Tasks queue per project, have no time limit, and the result wakes the agent that
  delegated, so nobody polls. An engine error marks the task as failed even if the
  session stays open. If Kimi exits before it can identify its session or confirm
  whether a tool ran, check for side effects before retrying. Claudinei flags the
  failure for review and skips automatic requeueing in that case.
- **Waking an offline terminal.** A task or question for a terminal that is off is
  saved, and the asking terminal shows you a card with the target's last engine. You
  choose: wake it and send, with that engine or another one, leave the request queued,
  or cancel it. The card also lists what else that terminal will receive with the chosen
  engine: your queued messages, task results, other requests and the next turn of an
  active `/goal`. No agent can wake a terminal on its own, and the answer reaches the
  asking agent by itself. However a terminal is turned on, it receives what was waiting
  for it, including the next turn of an active `/goal`. Only users with access to
  both projects can see target details and decide. If the card changes in another
  tab, review the updated requests before acting again.
- **Brakes on task chains.** A dispatch is refused when it would loop, go deeper than
  four levels, exceed 20 tasks in one chain, or follow three recent failures, so two
  agents cannot ping-pong forever.
- **Goals.** `/goal <criterion>` keeps the agent going turn after turn until it declares
  the goal met with concrete evidence (`goal_done`), up to a turn cap. When it pauses
  (a limit, an interruption, the cap), resume or end it from the notice.
- **Wrong-terminal check.** When you send a message that belongs to another project,
  the agent asks before acting and can forward it there with `dispatch_task`.

### Keep running

- **Resume conversations.** A new session can pick up the folder's latest conversation
  (Claude's `--continue`), and a session that stopped comes back in the same
  conversation (`--resume`).
- **Restart without loss.** Terminals can start with Claudinei, and a turn interrupted
  by a service restart resumes on its own (up to three times in a row), instead of
  leaving every session dead.
- **Usage limit.** When Claude hits its usage limit, the terminal can continue on its
  own when the window reopens, or be snoozed until then.
- **Memory per terminal.** Under systemd with cgroup delegation (`Delegate=yes`) and
  the opt-in `CLAUDINEI_CGROUPS=1`, each terminal runs in its own cgroup with its own
  memory ceiling: a job that blows up is killed inside its terminal, and the server
  and the other terminals keep running. See
  [Memory per terminal](deployment.md#memory-per-terminal).
- **Usage page.** Where the tokens go (admins): spend per terminal and per model, over
  24 h to 90 days, read from the Claude and Codex histories on disk, including sessions
  outside Claudinei.
- **Conversation search.** Search the whole conversation, reasoning and tool inputs
  and outputs included, back to its start, even in long sessions the chat only keeps
  partly on the page.
