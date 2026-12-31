# Codex context and compaction

The Codex chat runs one `codex app-server` process per session. Authentication,
configuration, the Hermes MCP and history remain those of the installed CLI.
Earlier `codex exec` conversations are resumed through `thread/resume`; when the
session is opened in the terminal, the App Server process is shut down before
`codex resume`.

Messages sent while the agent is working go through `turn/steer`, in order, with
the identifier of the active turn. During startup or a compaction they stay
pending until they can be delivered. If Codex rejects the addition because the
turn has already ended, the message starts the next turn. A late acknowledgement
does not cause a resend. Interrupting or ending the session cancels the sends
still pending, with a notice in the chat; disconnections and delivery failures
are visible too.

In the Codex tab, the meter uses `thread/tokenUsage/updated`: `last.totalTokens`
feeds the numerator and `modelContextWindow` the denominator. It is the latest
measurement reported by the agent, not a running count of every character typed.
Without a reported window, the meter stays hidden; it does not assume Claude's
values. Accumulated consumption stays separate: the difference in `total` between
turns feeds the usage card, without recounting the tokens of a resumed
conversation.

The window shown is the **session's active window**, which may be smaller than
the maximum capacity published for the model in the API. The Codex tooltip makes
this difference explicit. The native `model_context_window` setting is respected;
enlarging the window requires configuring and validating Codex, not just changing
the meter's denominator. Percentage-based compaction uses the same active window.

In ⚙ → Context, **Compact now** (or `/compact` in the chat) calls
`thread/compact/start`. That string is not sent to the model. The operation
requires a conversation that has already started and a free turn.
`contextCompaction` turns on the indicator with a timer; completion, interruption
and failure turn it off. The boundary shows up in the chat and in the reloaded
history. The post-compaction measurement may arrive before or after the
completion event; both orders are accepted.

Claudinei's percentage threshold is global for the engines with this capability
(currently Claude and Codex). It is checked at the end of each normal turn, and
only re-arms once the measurement drops back below the threshold, which avoids
compaction loops. In Codex, **Off** suspends Claudinei's threshold and profile
limit. Codex can still compact during a long turn according to its own
`model_auto_compact_token_limit`. [Claude chat settings](features.md#per-session)
also control Claude Code's native compaction.

Capabilities are announced by `/api/engines`; new engines can implement
`EngineSession.compact()` and publish `context` events. The manager does not send
text commands as a substitute for an unknown native operation.

Protocol validation: Codex CLI 0.153.4, real conversation → measurement → manual
compaction → new message in the same thread. Tests with a simulated App Server
cover resuming, accumulated tokens, notification order, interruption, failures,
browser reconnection and the automatic threshold.

References: [App Server](https://learn.chatgpt.com/docs/app-server) and
[Codex configuration](https://learn.chatgpt.com/docs/config-file/config-reference).

## Models, account limits and the app-server

Codex metadata comes from the official [app-server protocol](https://learn.chatgpt.com/docs/app-server): `model/list`, `config/read`, and `account/rateLimits/read`. These read-only queries reuse the CLI's login, open no conversation, and are cached for 60 seconds. A complete live list confirms model availability for the current read even if the CLI omits the account ID. Only an identified catalog can be reused after a failed refresh, up to five minutes from the original read. This requires the same installation and either the same account or no account response. An explicit reply without an ID prevents cache reuse. Cached and built-in lists cannot confirm that a saved model is missing. A failed quota read clears the displayed limits and balance. Account-limit bars require a supported account login (API-key-only authentication does not provide ChatGPT plan quotas); missing limits are omitted. Quota percentages describe the entire account, while the token counter covers only turns observed by Claudinei. The picker refreshes every five minutes while visible and on focus after one minute.

The initial `workspaceRoutingReady` notice preserves the current account.
Other account updates discard pending results. A metadata process can retry
once within its original deadline, with fresh request IDs. Session notices
cancel the old probe and share a new one after one second or on earlier demand.

The model picker lists the installed CLI's catalog and, for each model, only the
reasoning efforts it supports (`max` and `ultra` where the model has them). Switching to
a model that cannot use the session's saved effort selects that model's default effort,
both for the next turn and in the saved session.
