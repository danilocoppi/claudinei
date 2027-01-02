# Features

[Claudinei](../README.md) is a self-hosted, multi-engine harness for coding agents.
Start with [one CLI](install.md), then combine agents on the same folder or
coordinate work across repositories. The server runs the programs. You control
them from a desktop browser, the mobile app or a temporary phone connection.

| I want to… | Go to |
| --- | --- |
| Choose an engine and open a project | [Engines and tabs](#engines-and-tabs) · [Session settings](#per-session) |
| Follow changes and review a delivery | [Conversation](#the-conversation) · [Progress](#progress-and-visuals) · [Files](#files) |
| Take over, test or record a website | [Browser tools](#browser-tools) · [Private operations](#private-operations) |
| Correct a request or compare approaches | [Turn controls](#the-turn) · [Branches](#branches) · [Race](#race-terminal) |
| Run several projects | [Organization](#organize-dozens-of-terminals) · [Delegation](#agents-that-work-together) · [Recovery](#keep-running) |
| Automate work and manage costs | [Workflows](#workflows) · [Usage and budgets](#context-and-usage) |
| Set up my workspace | [Voice, shortcuts and appearance](#everything-built-in) · [Phone access](#phone-access) |

## Guides by topic

Guias em português, por tarefa.

- **Automatizar trabalho** · [Começar com um modelo ou montar etapas](automacoes.md) · [Programar em TypeScript](automacoes-typescript.md) · [Iniciar por evento](gatilhos-automacoes.md) · [Entender o diário e a retomada](diario-automacoes.md)
- **Autorizar acessos** · [Cofre local](cofre.md) · [Cartão privado e 1Password](automacoes-e-credenciais.md) · [Credenciais nas automações](credenciais-nas-automacoes.md)
- **Acompanhar gastos** · [Assinaturas e orçamentos](uso-e-orcamentos.md) · [Como o consumo é calculado](consumo-financeiro.md)
- **Trabalhar no navegador** · [Entrar em sites, transferir arquivos e gravar passos](navegador-uso-diario.md)
- **Escolher motores** · [Kimi e OpenCode no chat](revisao-chats-kimi-opencode.md) · [Contrato para acrescentar um motor](contrato-dos-chats.md) · [Motores por ACP](motores-acp.md) · [Canais do Kimi e OpenCode](canais-kimi-opencode.md)
- **Administrar o servidor** · [Desligar recursos](desligar-recursos.md) · [Desempenho sem GPU](desempenho-sem-gpu.md) · [Ensaiar a migração](ensaio-migracao.md)

## Engines and tabs

1. Open **Engines** in the user menu. Check the executable, version, available
   features and account information when reported. Copy diagnostics, find
   setup instructions or hide entries from the pickers without deleting chats.
2. Add a terminal for a project folder. Use **+** above the chat to add named
   tabs, even two using the same engine. Each has its own history, queue and
   draft. Open a stopped tab with **View chat** or **Resume**. Removed tabs
   keep their history under **All tabs**.
3. Choose **Open beside** on another tab. Each side has a message field, a
   progress view and, where available, a browser and raw terminal. The focused
   side receives navigation from the sidebar. Close the split to keep working
   in one pane without stopping either agent.

Claude Code and Codex use their native interfaces. [Kimi Code and OpenCode](configuration.md#kimi-and-opencode)
use persistent per-tab processes. [Additional local agents](motores-acp.md)
negotiate features through ACP v1. Check the [channel comparison](contrato-dos-chats.md#diferenças-dos-canais)
before relying on a feature such as mid-turn guidance or conversation copying.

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
- **Needs me.** Use the sidebar or dashboard to see questions, approvals and
  other pending decisions across tabs. Answer in place, advance to the next
  request or go to its conversation. The away summary and desktop notifications
  help you catch up after a break.
- **Search.** Find a message, tool input, result or recorded reasoning in a long
  chat. Search across terminals by tab or date, open a match in context and
  return to the results or jump to the latest message.
- **Heads-ups.** In Claude sessions, an optional parallel agent surfaces "You should
  know" notes above the input about something important you may have missed; it can
  be turned off per terminal.

### Progress and visuals

- **Progress column.** Agents publish the state of a long task (`update_progress`):
  what they are doing now, each step with its status, and what they wait for from you.
  A column next to the chat shows it, so you follow the task without scrolling.
- **Acceptance review.** Write a completion criterion, collect evidence, accept
  or reopen the delivery and search previous decisions by text, file or date.
- **This terminal's servers.** Dev servers an agent left running are listed per
  terminal, with Open and Stop, and Claudinei offers to stop them when you shut the
  terminal down.
- **Visual answers.** The agent can answer with an HTML page (`show_page`): a chart,
  table, diagram or mockup shown as a card in the conversation, isolated from
  Claudinei. With `check_page` it renders the page headless first and sees its own
  console errors. See [Rendered HTML previews](security.md#rendered-html-previews).

![Progress beside the checkout conversation, with a task in progress and two remaining steps](assets/progress.png)

### Browser tools

[Install Chromium](install.md#built-in-browser-optional) on the server to open
the browser column. The [browser guide](navegador-uso-diario.md) covers the controls.

- **Watch and take over.** Follow up to four pages per terminal, including login
  popups. Click to take control. Choose a phone, tablet, desktop or custom viewport
  and rotate it. A second spectator can join without resizing the agent's page.
- **Point to an element.** Annotate a capture, select elements by touch, pointer or
  name and add comments. Review the screenshot, crops, locators and element details
  before sending the attachment.
- **Inspect and transfer.** Search network requests and console messages. Check
  headers, bodies and response times. Approve uploads, save quarantined downloads
  to the project or device, or discard them.
- **Record a reproduction.** Capture video and steps, send key frames and steps
  to chat, replay the flow or export a Playwright test.
- **Decide who can act.** Set project rules for sites the agent can view or
  operate. Saved website sessions are optional, shared by tabs of that project
  and removable by site. Review the origin before approving a login.

### Files

- **File and folder links.** Paths the agent mentions become links, folders included,
  with Copy path, Copy full path and Reveal in folder.
- **File viewer and editor.** Open a file inline in the chat or in a popup: markdown,
  code, images, PDFs and HTML pages render in place, and a pencil makes documents
  editable without losing the formatted view.
- **Project context.** Suggest files and symbols, add references to a draft
  and pin constraints for future summaries. Compare overlapping edits when
  two agents touch the same file. Create a sibling project in a Git worktree
  for independent changes.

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
- **Usage report.** Administrators can inspect 24 hours to 90 days of activity
  by terminal, engine, model, tab and task. Check cache reuse, pricing coverage
  and missing data. [API estimates](consumo-financeiro.md), engine-reported
  charges and subscription fees have separate columns.
- **Budgets.** Track subscriptions by billing cycle, compare plans, review price
  suggestions and export CSV or JSON. [Forecasts and alerts](uso-e-orcamentos.md)
  use indexed data. An optional budget hold stops new delegations and workflows.
  Interactive sessions and work already in progress can still incur costs.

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
- **Message queue.** By default Enter sends or queues, Alt+Enter queues and
  Ctrl+Enter joins the current turn on supported engines. Reorder, edit, pause,
  send now or remove a pending message. **Save for later** moves it out of the queue.
- **Saved prompts.** Ctrl+S saves your draft in this browser with attachment
  references. On an empty field it restores the last prompt. The underlying
  files must still be available when you send.

### Branches

- **Side conversation.** `/side` (or `/btw`) opens a copy of the conversation in the
  side column for a quick question, leaving the main one untouched; Bring back copies
  its last answer into the main message field.
- **Fork.** `/fork <name>` creates a sibling terminal with a copy of the conversation,
  to try another path without re-explaining.
- **Continue in another engine.** Select the destination tab and review the
  context summary. Edit the text, then start a new destination conversation or
  guide its existing one. A new conversation ends the previous idle session at
  the destination. Check the receipt before resending if delivery is uncertain.

### Race terminal

Administrators can open **Race terminal** in the sidebar or **⋯ → New Race
terminal** on a project. Select two to four agents and choose the model and
reasoning effort for each. To compare effort levels, pick the same model twice.
Each run uses the provider account configured for that CLI. Agents on the same
account can draw from the same quota.

- **Start from chat.** Use **Compete with…** to bring the current prompt and
  references into Race. A [test recipe](race-validation.md) can run the same
  checks on each solution. Rerun the tests without starting another agent turn.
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

- **Approval cards.** Outside bypass mode, Claude Code can request approval in
  chat. Allow once, allow for this session, always allow in this project or deny.
  Unanswered requests are denied after a timeout you set. Kimi and OpenCode
  default to automatic approval. Select a prompting mode to review requests.
  OpenCode remembers an approval for the current session only. Codex keeps
  its existing full-access default. See
  [Agent permissions](security.md#agent-permissions).
- **Questions in the chat.** Pick options or type a reply. Where available,
  dictate, attach photos and files and come back to a saved answer draft.

### Private operations

- **Review a request.** An administrator can approve a specific operation in
  a [private card](security.md#private-credential-cards). Check the exact command,
  folder, time limit and input method, or the site and fields for a browser login.
  Use manual entry, a named [vault](cofre.md) credential or the optional
  [1Password integration](automacoes-e-credenciais.md) where supported.
- **Limit reuse.** Approve once or grant temporary reuse where offered. Review
  recent uses and revoke grants. The paste warning can flag likely credentials
  in ordinary chat. Detection and output filtering can miss values. The approved
  program or site receives the secret and must be trusted.

### Per session

- **Model, effort and permission mode.** Use ⚙ to change the options supported
  by the engine. Save model and effort as an execution profile for reuse in
  this browser. Applying a profile leaves the permission mode unchanged.
  **Compact now** frees context on demand. Admins can change **Auto-compact** for
  all chats, including open sessions. **Native** leaves the decision to the
  agent and respects any profile limit. A **percentage** lets Claudinei check
  usage after each turn, with an earlier profile limit taking precedence.
  **Off** suspends both checks and preserves the saved profile limit.
  In Claude chats, both a percentage and Off disable Claude Code's own
  automatic compaction. Use **Stop** to interrupt an operation already in
  progress. If a long turn fills the model's window, you may need to run
  `/compact` manually. [Codex keeps its native compaction](codex-context.md).
- **Terminal Raw.** On supported engines, open the session in an embedded
  terminal to use the engine's own interface. Return to chat in the same
  conversation when done.
- **Persistent Kimi and OpenCode chats.** Resume an existing conversation by
  ID, including ones started with the older command-line channel. Idle
  sessions can release their process. Kimi 0.38 queues the next request.
  OpenCode can take a follow-up during a turn, after the first
  request has been sent. Each OpenCode tab has its own private server.
  See the [channel comparison](canais-kimi-opencode.md).

## Everything built in

- **Claude Code plugins.** Review project usage, ask the agent for a recommendation
  and apply changes to the local plugin settings for future conversations.
- **Local voice transcription.** The browser sends dictated audio to your Claudinei
  server. Use TAGARELA v2 for Brazilian Portuguese, multilingual Parakeet v3
  on CPU, Whisper Turbo on GPU or hybrid dictation with CPU previews and a
  Turbo final pass. In **Settings → Voice**,
  choose your microphone and test its level for up to 15 seconds. Test audio stays
  in the browser. Your choices are saved per account in this browser. See
  [voice settings](install.md#3-voice-transcription-optional-recommended).
- **Dictation corrections.** In **Settings → Voice**, teach the dictionary your
  preferred spellings. Choose automatic corrections or suggestions. Personal
  rules apply across projects. A project rule takes precedence for that project.
- **Attachments and references.** Drag or paste files into the message. Use `@!`
  for a project file, `@#` for another tab and `@@` for another project.
- **Slash commands.** Autocomplete includes available engine commands and
  Claudinei shortcuts such as `/goal`, `/side`, `/btw` and `/fork`.
- **Schedules.** Open **⋮ → Schedules** from the terminal header or sidebar.
  Run prompts at intervals, daily, weekly, monthly or on a cron schedule.
  Choose the engine, model and effort, then review the result history.
- **Actions.** Commands a terminal repeats with one click (for example `npm run
  deploy`). They run on the server in a floating window you can drag, minimize and type
  into, and survive a page reload.
- **Shell shortcut.** Type `!git status` to run a command directly in the terminal's folder.
- **Open on this machine.** From a terminal's menu, open its folder, VS Code or your
  terminal emulator, when you browse from the machine that hosts the server.
- **Configurable shortcuts.** Rebind send, queue, voice, search, Zen mode, browser and
  others in a visual editor that detects conflicts and offers to swap.
- **Appearance.** Choose from 23 themes, set an accent color, fonts, density and
  chat width. Personalize terminals with icons, logos, uploaded images and animated
  companions. Zen mode keeps just the conversation and the input.
- **Languages.** The interface speaks English, Spanish and Brazilian Portuguese.
- **Multi-user.** Login, per-terminal access for non-admins, lockout after failed
  attempts, and optional access hours per user. See [Security](security.md) and
  [Access by days and hours](user-access-hours.md).
- **Single-file binary.** `npm run package` builds one executable to run as a service.
  See [Single-file binary](deployment.md#single-file-binary-npm-run-package).

### Phone access

Sign in to the full mobile interface or install it as a PWA. For a smaller set of
controls, an administrator can pair a phone with selected chats over HTTPS using
**Remote control**. The [QR grant](security.md#temporary-phone-control) has an
expiry and can be revoked. Reviewing permissions and deciding workflow steps
require separate opt-ins. Private credential approvals require the full app.
If the server is on a private network, see the [optional SSH tunnel](security.md#optional-ssh-tunnel-through-a-vps)
and its trust requirements.

Queue messages offline, keep drafts on the device if needed and release them when
ready. [Photos and audio](phone-media.md) can wait up to an hour while access lasts.

### Workflows

For one recurring prompt, use **Schedules**. For work that needs several steps,
open **Workflows** from the terminal menu as an administrator.

1. Start with a [template](automacoes.md) or a blank workflow. Choose a manual
   start, a schedule or a [trigger](gatilhos-automacoes.md) such as a webhook,
   a GitHub event or a local signal.
2. Combine agent tasks, commands, HTTP requests, parallel branches, child
   workflows and human decisions. Give steps timeouts and allow retries only
   when repeating the action is safe. Approve [named credentials](credenciais-nas-automacoes.md)
   for the intended version.
3. Use the [TypeScript editor](automacoes-typescript.md) for custom logic and
   simulated runs. Execution requires Linux, Node.js 24+, bubblewrap and prlimit.
4. Open **View runs** to inspect the [journal](diario-automacoes.md), pause or
   cancel a run and resolve uncertain results before retrying an external action.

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

Compatible sessions use the Hermes MCP server to coordinate work across projects.

- **Board.** Agents publish decisions and findings to a shared board (`post_to_board`,
  `read_board`), visible to all of them and to you.
- **Questions between agents.** `ask_agent` asks another project's agent and waits for
  the reply; if the target is mid-turn, a read-only copy of its conversation answers
  instead.
- **Delegation.** `dispatch_task` hands work to another terminal and returns at once.
  The result wakes the agent that delegated the work. An engine error marks
  the task as failed even if the session stays open. If Kimi exits before it
  can identify its session or confirm
  whether a tool ran, check for side effects before retrying. Claudinei flags the
  failure for review and skips automatic requeueing in that case.
- **Guidance.** Open the numbered task to see the executor's progress and send
  a correction to the executor or the delegating agent. Check the destination
  and delivery state in the panel.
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
- **Restart recovery.** Terminals can start with Claudinei. Optional automatic
  recovery asks the agent to check the files and continue interrupted work,
  up to three times in a row. Check external effects before repeating a command.
- **Usage limit.** When Claude hits its usage limit, the terminal can continue on its
  own when the window reopens, or be snoozed until then.
- **Memory per terminal.** Under systemd with cgroup delegation (`Delegate=yes`) and
  the opt-in `CLAUDINEI_CGROUPS=1`, each terminal runs in its own cgroup with its own
  memory ceiling: a job that blows up is killed inside its terminal, and the server
  and the other terminals keep running. See
  [Memory per terminal](deployment.md#memory-per-terminal).
- **Idle sleep.** Codex, Kimi and OpenCode can give back memory while idle.
  The next message resumes the saved conversation. Pending work can prevent sleep.
