-- 499b9db · sqlite_master de openDb em memória, sem objetos internos.
CREATE TABLE projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#7c5cff',
  icon TEXT NOT NULL DEFAULT '📁',
  favorite INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
, sort_order INTEGER, heads_up INTEGER NOT NULL DEFAULT 1, claude_model TEXT, claude_effort TEXT, subagent_model TEXT, group_id INTEGER REFERENCES project_groups(id), sector_id INTEGER REFERENCES sectors(id), engines TEXT, worktree_base TEXT, worktree_target TEXT, forked_from INTEGER REFERENCES projects(id) ON DELETE SET NULL, forked_cut_at TEXT);
CREATE TABLE sessions (
  local_id TEXT PRIMARY KEY,
  claude_session_id TEXT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  skip_permissions INTEGER NOT NULL DEFAULT 1,
  model TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, continue_latest INTEGER NOT NULL DEFAULT 0, permission_mode TEXT, effort TEXT, engine TEXT NOT NULL DEFAULT 'claude', pending_question TEXT, turn_ended_at TEXT, context_tokens INTEGER, stillborn_at TEXT, context_cap INTEGER, fork_source TEXT);
CREATE TABLE mural (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  to_project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  result TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
, from_engine TEXT, to_engine TEXT, notify TEXT, parent_task_id INTEGER, root_task_id INTEGER, depth INTEGER, kind TEXT NOT NULL DEFAULT 'task', parked INTEGER NOT NULL DEFAULT 0, wake_error TEXT, ask_level INTEGER, spent_tokens INTEGER, requested_engine TEXT, usage_json TEXT, origin_turn INTEGER, budget INTEGER, started_at TEXT);
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  token_version INTEGER NOT NULL DEFAULT 0,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
, access_hours TEXT);
CREATE TABLE user_projects (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, project_id)
);
CREATE TABLE project_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  , icon TEXT NOT NULL DEFAULT '🗂️', color TEXT NOT NULL DEFAULT '#7c5cff', sector_id INTEGER REFERENCES sectors(id));
CREATE TABLE sectors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT '🏢',
    color TEXT NOT NULL DEFAULT '#58c4dc',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
CREATE INDEX idx_tasks_root ON tasks(root_task_id);
CREATE INDEX idx_tasks_queued ON tasks(id) WHERE status='queued';
CREATE TABLE schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    task TEXT NOT NULL,
    cadence TEXT NOT NULL,
    engine TEXT,
    model TEXT,
    effort TEXT,
    expects_result INTEGER NOT NULL DEFAULT 1,
    keep_results INTEGER NOT NULL DEFAULT 10,
    enabled INTEGER NOT NULL DEFAULT 1,
    next_run_at TEXT,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    run_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
CREATE TABLE schedule_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    schedule_id INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    title TEXT,
    content_size INTEGER,
    error TEXT,
    local_id TEXT,
    late INTEGER NOT NULL DEFAULT 0
  );
CREATE INDEX idx_runs_schedule ON schedule_runs(schedule_id, seq DESC);
CREATE TABLE actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    commands TEXT NOT NULL,
    auto_close INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
CREATE INDEX idx_actions_project ON actions(project_id, sort_order, id);
CREATE TABLE icon_cache (
    token TEXT PRIMARY KEY,
    body TEXT NOT NULL,
    width INTEGER NOT NULL DEFAULT 24,
    height INTEGER NOT NULL DEFAULT 24,
    fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
CREATE TABLE user_prefs (
    user_id INTEGER PRIMARY KEY,
    appearance TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  , keybindings TEXT);
CREATE TABLE project_threads (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    engine     TEXT NOT NULL,
    thread_id  TEXT NOT NULL,
    seq        INTEGER NOT NULL,
    seen_at    TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (project_id, engine, thread_id)
  );
CREATE INDEX idx_threads_own ON project_threads(project_id, engine, seq DESC);
CREATE TABLE terminal_state (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    engine TEXT NOT NULL,
    autostart INTEGER NOT NULL DEFAULT 0,
    auto_resume INTEGER NOT NULL DEFAULT 0,
    interrupted_at TEXT, interrupted_local_id TEXT, lost_question TEXT,
    resume_count INTEGER NOT NULL DEFAULT 0, hold_reason TEXT, limit_hit_at TEXT, limit_resets_at INTEGER, limit_action TEXT NOT NULL DEFAULT 'none', limit_origin TEXT, limit_tries INTEGER NOT NULL DEFAULT 0, auto_resume_limit INTEGER NOT NULL DEFAULT 0, goal_criterion TEXT, goal_status TEXT, goal_pause_reason TEXT, goal_turns INTEGER NOT NULL DEFAULT 0, goal_evidence TEXT, goal_started_at TEXT, resume_pending TEXT, resume_id TEXT, resume_stage TEXT,
    PRIMARY KEY (project_id, engine));
CREATE TABLE user_triage (
    user_id INTEGER NOT NULL, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    pinned_at TEXT, settled_at TEXT, snoozed_until TEXT, pin_order INTEGER,
    PRIMARY KEY (user_id, project_id));
CREATE TABLE operator_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    engine TEXT NOT NULL, position INTEGER NOT NULL, text TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), via TEXT NOT NULL DEFAULT 'alt-enter');
CREATE INDEX idx_opq_terminal ON operator_queue(project_id, engine, position);
CREATE TABLE operator_queue_state (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, engine TEXT NOT NULL,
    paused INTEGER NOT NULL DEFAULT 0, pause_reason TEXT, PRIMARY KEY (project_id, engine));
CREATE TABLE undo_marks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo_key TEXT NOT NULL, n INTEGER NOT NULL, repo_top TEXT NOT NULL, ref TEXT NOT NULL,
    commit_sha TEXT NOT NULL, head_sha TEXT, branch TEXT, mode TEXT NOT NULL, kind TEXT NOT NULL,
    active TEXT NOT NULL DEFAULT '[]', big TEXT NOT NULL DEFAULT '[]', listing_hash TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE (repo_key, n));
CREATE INDEX idx_undo_marks_repo ON undo_marks(repo_key, n);
CREATE TABLE undo_listings (hash TEXT PRIMARY KEY, data BLOB NOT NULL);
CREATE TABLE undo_turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    local_id TEXT NOT NULL,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    engine TEXT NOT NULL, born_session_id TEXT, conversation_id TEXT,
    origin TEXT NOT NULL, text_key TEXT, mid_turn INTEGER NOT NULL DEFAULT 0, anchor TEXT,
    repo_key TEXT, repo_top TEXT, start_mark INTEGER, end_mark INTEGER, end_kind TEXT,
    snapshot TEXT NOT NULL, snapshot_error TEXT, limited INTEGER NOT NULL DEFAULT 0,
    declared TEXT NOT NULL DEFAULT '[]', summary TEXT, rewound_at TEXT,
    started_at TEXT DEFAULT (datetime('now')), ended_at TEXT, usage_json TEXT);
CREATE INDEX idx_tasks_origin_turn ON tasks(origin_turn) WHERE origin_turn IS NOT NULL;
CREATE TABLE delivery_reviews (
    turn INTEGER REFERENCES undo_turns(id) ON DELETE CASCADE, actor INTEGER NOT NULL,
    state TEXT NOT NULL, criterion TEXT NOT NULL, evidence TEXT NOT NULL, capture TEXT NOT NULL,
    attempts TEXT NOT NULL, version INTEGER NOT NULL, reopened INTEGER NOT NULL, PRIMARY KEY(turn,actor));
CREATE TABLE hidden_decisions (
    turn INTEGER NOT NULL, actor INTEGER NOT NULL, version INTEGER NOT NULL,
    PRIMARY KEY(turn, actor), FOREIGN KEY(turn, actor) REFERENCES delivery_reviews(turn, actor) ON DELETE CASCADE);
CREATE INDEX idx_undo_turns_terminal ON undo_turns(project_id, engine, id);
CREATE INDEX idx_undo_turns_local ON undo_turns(local_id, id);
CREATE TABLE undo_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    engine TEXT NOT NULL, kind TEXT NOT NULL, turn_ids TEXT NOT NULL, repo_key TEXT NOT NULL,
    pre_mark INTEGER, post_mark INTEGER, files TEXT NOT NULL, redo_of INTEGER, redone_at TEXT,
    created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE undo_notes (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    engine TEXT NOT NULL, files TEXT NOT NULL,
    PRIMARY KEY (project_id, engine));
CREATE TABLE operator_marks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    engine TEXT NOT NULL, engine_session_id TEXT, pos INTEGER,
    quote TEXT NOT NULL, prefix TEXT NOT NULL DEFAULT '', suffix TEXT NOT NULL DEFAULT '',
    origin TEXT NOT NULL CHECK (origin IN ('message', 'agent_waiting')),
    state TEXT NOT NULL CHECK (state IN ('open', 'done')),
    ever_open INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, done_at TEXT, decision TEXT, delegated_task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE);
CREATE INDEX idx_operator_marks_terminal ON operator_marks(project_id, engine);
CREATE UNIQUE INDEX idx_operator_marks_task ON operator_marks(delegated_task_id) WHERE delegated_task_id IS NOT NULL;
CREATE INDEX idx_projects_path ON projects(path);
CREATE TABLE conversation_links (
      child TEXT PRIMARY KEY, parent TEXT NOT NULL, kind TEXT NOT NULL,
      source_project INTEGER REFERENCES projects(id) ON DELETE CASCADE,
      destination INTEGER REFERENCES projects(id) ON DELETE CASCADE,
      turn INTEGER, at TEXT DEFAULT (datetime('now')));
CREATE TABLE side_threads (
      id TEXT PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      engine TEXT NOT NULL,
      thread_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE visual_pages (
      id TEXT PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      engine TEXT NOT NULL,
      local_id TEXT NOT NULL,
      conversation_id TEXT,
      turn_id INTEGER,
      turn_key TEXT,
      title TEXT NOT NULL,
      height INTEGER,
      bytes INTEGER NOT NULL,
      source TEXT NOT NULL,
      source_path TEXT,
      created_at TEXT DEFAULT (datetime('now')));
CREATE INDEX idx_visual_pages_conv ON visual_pages(project_id, engine, conversation_id);
