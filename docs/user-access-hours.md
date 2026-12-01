# Access by days and hours

In **Manage users**, create or edit an account and turn on **Limited access**.
Choose the time zone, the weekdays and one or more windows. Terminal permissions
are still configured separately: being inside the allowed hours does not grant
access to additional terminals or admin privileges.

- Each window has its own days. For example: Monday to Friday, 09:00–12:00, and
  another window on the same days, 13:00–18:00.
- **Every day** selects all seven days; **All day (24 hours)** allows the full 24
  hours of the selected days.
- A 22:00–02:00 window ends on the following day. The selected days are the start
  days: Friday 22:00 includes Saturday until 02:00.
- Being inside any one window is enough. Overlaps are allowed.
- The start is inclusive and the end is exclusive: 09:00–18:00 blocks at 18:00.
- The editor defaults to `America/Sao_Paulo`, changeable per user. The server clock
  and the chosen time zone decide access, regardless of the browser's clock or time
  zone. Daylight-saving changes follow the runtime's time-zone database: repeated
  local times match both occurrences; local times that do not exist on that day
  create no extra access.
- Turning **Limited access** off removes the restriction. Existing accounts and new
  accounts without this option keep access with no time restriction.
- The restriction also applies to admin accounts that have it configured.

## While access is blocked

The user can sign in, check their hours and sign out. The interface shows an
access-blocked screen and unmounts chat, terminals, actions and terminal creation.
Access comes back automatically once the server confirms the user is inside an
allowed window. There is also a button to check again.

The block is enforced on the server: every protected HTTP route refuses access,
including through tokens and direct calls. Permission is checked when the request
is received and again before the handler, after the body is read. The chat,
terminal and action WebSockets check permission on every inbound and outbound
message; idle connections are closed within about one second. The interface checks
access at most every 30 seconds, at the next minute change for restricted accounts,
when returning to the tab and when the server refuses a request.

Tasks already accepted and running processes continue on the server. The end of
the window disconnects the clients, without sending an interrupt or killing
processes. Commands pending in the browser are discarded, and old action windows
are not relaunched automatically on unblock. Actions still running can be found
again through the running-actions interface. Scheduled automations and the internal
service token keep following their existing permissions; they do not represent a
human account's interactive access.

## API and persistence

`POST /api/auth/users` and `PATCH /api/auth/users/:id` accept `accessHours`:

```json
{
  "accessHours": {
    "timeZone": "America/Sao_Paulo",
    "windows": [
      { "days": [1, 2, 3, 4, 5], "start": "09:00", "end": "12:00" },
      { "days": [1, 2, 3, 4, 5], "start": "13:00", "end": "18:00" }
    ]
  }
}
```

Days go from 0 (Sunday) to 6 (Saturday). The list accepts 1 to 64 windows, each
with at least one day and different times in `HH:mm` format. `24:00` is accepted
only as the end; `00:00`–`24:00` means a full day. `accessHours: null` removes the
policy; omitting the field in a PATCH keeps the existing policy. An invalid
configuration returns 400 without partially applying the user change.

Login and `GET /api/auth/me` include `accessHours` and
`access: { allowed, serverNow, checkAt }`, with instants in UTC milliseconds.
A protected route outside the window returns
`403 { "error": "access_hours_restricted" }`.
Open WebSockets are closed with code 1008 and reason `access_hours`.

An additive, idempotent migration creates `users.access_hours` (nullable TEXT).
Null values keep the previous behavior. The policy is read during access checks,
so changes do not require a new login.

## Validation

Tests cover minute boundaries, days, overlapping windows, week rollover, time zones
and daylight saving; migration and persistence; rollback of invalid changes; real
HTTP calls and WebSockets with a simulated PTY; sessions already open; editing and
removal through the interface; blocking with a network failure; discarding pending
sends; and unblocking only after server authorization.
