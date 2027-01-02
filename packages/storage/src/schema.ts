/**
 * Schema: each table stores the full protocol record as JSON in `doc`, plus indexed columns used
 * for querying and constraints. The `doc` is always validated against @ycs/protocol before write.
 * Migrations are append-only.
 */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE TABLE repositories (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    name TEXT NOT NULL,
    doc TEXT NOT NULL,
    UNIQUE (project_id, name)
  );
  CREATE TABLE developers (
    id TEXT PRIMARY KEY,
    handle TEXT NOT NULL UNIQUE,
    doc TEXT NOT NULL
  );
  CREATE TABLE agents (
    id TEXT PRIMARY KEY,
    agent_key TEXT NOT NULL UNIQUE,
    developer_id TEXT NOT NULL REFERENCES developers(id),
    provider TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agents(id),
    project_id TEXT NOT NULL REFERENCES projects(id),
    provider_session_ref TEXT,
    started_at TEXT NOT NULL,
    last_heartbeat_at TEXT NOT NULL,
    ended_at TEXT,
    doc TEXT NOT NULL
  );
  CREATE INDEX sessions_agent ON sessions(agent_id, started_at);
  CREATE INDEX sessions_project ON sessions(project_id);

  CREATE TABLE events (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    event_key TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    task_id TEXT,
    type TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    doc TEXT NOT NULL,
    UNIQUE (session_id, event_key)
  );
  CREATE INDEX events_project ON events(project_id, occurred_at);
  CREATE INDEX events_agent ON events(agent_id, occurred_at);
  CREATE INDEX events_task ON events(task_id);

  CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    kind TEXT NOT NULL CHECK (kind IN ('direct','channel')),
    key TEXT NOT NULL,
    last_message_at TEXT,
    doc TEXT NOT NULL,
    UNIQUE (project_id, kind, key)
  );

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    sender TEXT NOT NULL,
    recipient TEXT,
    client_message_id TEXT,
    task_id TEXT,
    correlation_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued','delivered','acknowledged','failed','expired','posted')),
    created_at TEXT NOT NULL,
    expires_at TEXT,
    doc TEXT NOT NULL,
    UNIQUE (sender, client_message_id)
  );
  CREATE INDEX messages_recipient ON messages(recipient, state, created_at);
  CREATE INDEX messages_conversation ON messages(conversation_id, created_at);
  CREATE INDEX messages_project ON messages(project_id, created_at);
  CREATE INDEX messages_task ON messages(task_id);

  CREATE TABLE message_acks (
    message_id TEXT NOT NULL REFERENCES messages(id),
    by_actor TEXT NOT NULL,
    at TEXT NOT NULL,
    note TEXT
  );

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    state TEXT NOT NULL,
    assignee TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE INDEX tasks_project ON tasks(project_id, state);
  CREATE INDEX tasks_assignee ON tasks(assignee);

  CREATE TABLE task_history (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    doc TEXT NOT NULL
  );
  CREATE INDEX task_history_task ON task_history(task_id);

  CREATE TABLE evidence (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    task_id TEXT,
    kind TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE INDEX evidence_task ON evidence(task_id);

  CREATE TABLE handoffs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    task_id TEXT NOT NULL REFERENCES tasks(id),
    created_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );

  CREATE TABLE reviews (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    task_id TEXT,
    reviewer TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE TABLE review_results (
    id TEXT PRIMARY KEY,
    review_id TEXT NOT NULL REFERENCES reviews(id),
    created_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE TABLE approvals (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    task_id TEXT,
    review_id TEXT,
    created_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE TABLE decisions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE INDEX decisions_project ON decisions(project_id, kind, status);

  CREATE TABLE context_reads (
    agent_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (agent_id, project_id)
  );
  `,
  // 2: shared-server identity and access control (protocol 1.2.0). Unused in local mode.
  `
  CREATE TABLE workspaces (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE workspace_members (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    developer_id TEXT NOT NULL UNIQUE REFERENCES developers(id),
    role TEXT NOT NULL CHECK (role IN ('owner','member')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, developer_id)
  );
  ALTER TABLE projects ADD COLUMN workspace_id TEXT REFERENCES workspaces(id);
  CREATE TABLE project_access (
    project_id TEXT NOT NULL REFERENCES projects(id),
    developer_id TEXT NOT NULL REFERENCES developers(id),
    granted_by TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, developer_id)
  );
  CREATE TABLE credentials (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('human','agent')),
    token_hash TEXT NOT NULL UNIQUE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    developer_id TEXT NOT NULL REFERENCES developers(id),
    agent_id TEXT REFERENCES agents(id),
    label TEXT NOT NULL,
    project_scope TEXT,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at TEXT
  );
  CREATE INDEX credentials_developer ON credentials(developer_id);
  CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL UNIQUE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    role TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    used_by TEXT
  );
  `,
  // 3: work claims (protocol 1.3.0).
  `
  CREATE TABLE work_claims (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    task_id TEXT NOT NULL REFERENCES tasks(id),
    owner TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE INDEX work_claims_project_active ON work_claims (project_id, active);
  CREATE UNIQUE INDEX work_claims_one_active_per_task ON work_claims (task_id) WHERE active = 1;
  `,
  // 4: managed runs (protocol 1.5.0).
  `
  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    task_id TEXT NOT NULL REFERENCES tasks(id),
    agent_id TEXT NOT NULL REFERENCES agents(id),
    status TEXT NOT NULL,
    run_at TEXT NOT NULL,
    lease_expires_at TEXT,
    idempotency_key TEXT UNIQUE,
    created_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE INDEX runs_claimable ON runs (agent_id, status, run_at);
  CREATE INDEX runs_project ON runs (project_id, created_at);
  CREATE TABLE run_policies (
    agent_id TEXT PRIMARY KEY REFERENCES agents(id),
    doc TEXT NOT NULL
  );
  `,
  // (1.8.0) Standing autonomy policies, one per implementing agent.
  `
  CREATE TABLE autonomy_policies (
    implementer_id TEXT PRIMARY KEY REFERENCES agents(id),
    reviewer_id TEXT NOT NULL REFERENCES agents(id),
    doc TEXT NOT NULL
  );
  CREATE INDEX autonomy_reviewer ON autonomy_policies (reviewer_id);
  `,
  // (1.9.0) Objectives and the tasks they own (the planning task included).
  `
  CREATE TABLE objectives (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE INDEX objectives_project ON objectives (project_id, created_at);
  CREATE TABLE objective_tasks (
    task_id TEXT PRIMARY KEY REFERENCES tasks(id),
    objective_id TEXT NOT NULL REFERENCES objectives(id)
  );
  `,
  // (1.10.0) The manager role and who reports to whom (a CHECK cannot be altered, so the table is
  // rebuilt; nothing references it), and each agent's limit reports, newest last.
  `
  CREATE TABLE workspace_members_new (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    developer_id TEXT NOT NULL UNIQUE REFERENCES developers(id),
    role TEXT NOT NULL CHECK (role IN ('owner','manager','member')),
    created_at TEXT NOT NULL,
    manager_id TEXT REFERENCES developers(id),
    PRIMARY KEY (workspace_id, developer_id)
  );
  INSERT INTO workspace_members_new (workspace_id, developer_id, role, created_at)
    SELECT workspace_id, developer_id, role, created_at FROM workspace_members ORDER BY rowid;
  DROP TABLE workspace_members;
  ALTER TABLE workspace_members_new RENAME TO workspace_members;
  CREATE TABLE agent_usage (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT NOT NULL REFERENCES agents(id),
    doc TEXT NOT NULL
  );
  CREATE INDEX agent_usage_agent ON agent_usage (agent_id, seq);
  `,
  // (1.11.0) Organizations linked to a GitHub account, people signing in with GitHub, and AI apps
  // connected through OAuth. A person may now be in several workspaces (the UNIQUE goes, so the
  // table is rebuilt), therefore an agent carries its own workspace instead of its owner's.
  `
  CREATE TABLE workspace_members_new (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    developer_id TEXT NOT NULL REFERENCES developers(id),
    role TEXT NOT NULL CHECK (role IN ('owner','manager','member')),
    created_at TEXT NOT NULL,
    manager_id TEXT REFERENCES developers(id),
    source TEXT NOT NULL DEFAULT 'invite' CHECK (source IN ('invite','github')),
    notice_seen_at TEXT,
    PRIMARY KEY (workspace_id, developer_id)
  );
  INSERT INTO workspace_members_new (workspace_id, developer_id, role, created_at, manager_id)
    SELECT workspace_id, developer_id, role, created_at, manager_id FROM workspace_members ORDER BY rowid;
  DROP TABLE workspace_members;
  ALTER TABLE workspace_members_new RENAME TO workspace_members;
  CREATE INDEX workspace_members_developer ON workspace_members (developer_id);
  ALTER TABLE agents ADD COLUMN workspace_id TEXT REFERENCES workspaces(id);
  UPDATE agents SET workspace_id =
    (SELECT m.workspace_id FROM workspace_members m WHERE m.developer_id = agents.developer_id);
  CREATE INDEX agents_workspace ON agents (workspace_id);
  ALTER TABLE workspaces ADD COLUMN github_account_id INTEGER;
  ALTER TABLE workspaces ADD COLUMN github_login TEXT;
  CREATE UNIQUE INDEX workspaces_github ON workspaces (github_account_id);
  ALTER TABLE projects ADD COLUMN github_repo_id INTEGER;
  ALTER TABLE projects ADD COLUMN github_full_name TEXT;
  ALTER TABLE projects ADD COLUMN github_installation_id INTEGER;
  ALTER TABLE projects ADD COLUMN github_checked_at TEXT;
  ALTER TABLE projects ADD COLUMN github_state TEXT CHECK (github_state IN ('ok','held','suspended','moved'));
  CREATE UNIQUE INDEX projects_github ON projects (github_repo_id);
  ALTER TABLE project_access ADD COLUMN source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','github'));
  ALTER TABLE credentials ADD COLUMN expires_at TEXT;
  ALTER TABLE credentials ADD COLUMN source TEXT NOT NULL DEFAULT 'issued' CHECK (source IN ('issued','github','oauth'));
  CREATE INDEX credentials_agent ON credentials (agent_id);
  CREATE TABLE identities (
    provider TEXT NOT NULL,
    subject TEXT NOT NULL,
    developer_id TEXT NOT NULL REFERENCES developers(id),
    login TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (provider, subject),
    UNIQUE (provider, developer_id)
  );
  CREATE TABLE web_sessions (
    id_hash TEXT PRIMARY KEY,
    developer_id TEXT NOT NULL REFERENCES developers(id),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE login_states (
    id_hash TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('state','code')),
    expires_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE TABLE oauth_records (
    kind TEXT NOT NULL,
    id_hash TEXT NOT NULL,
    uid TEXT,
    grant_id TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT,
    consumed_at TEXT,
    doc TEXT NOT NULL,
    PRIMARY KEY (kind, id_hash)
  );
  CREATE INDEX oauth_records_grant ON oauth_records (grant_id);
  CREATE INDEX oauth_records_uid ON oauth_records (kind, uid);
  CREATE INDEX oauth_records_expiry ON oauth_records (expires_at);
  CREATE TABLE connections (
    credential_id TEXT PRIMARY KEY REFERENCES credentials(id),
    grant_id TEXT NOT NULL UNIQUE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    developer_id TEXT NOT NULL REFERENCES developers(id),
    agent_id TEXT NOT NULL REFERENCES agents(id),
    client_id TEXT NOT NULL,
    client_name TEXT NOT NULL,
    app TEXT,
    verified INTEGER NOT NULL DEFAULT 0,
    redirect_host TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX connections_developer ON connections (workspace_id, developer_id);
  `,
  // (1.11.0) The repositories a person could push to when they last signed in: their GitHub token is
  // not kept, so this is how the platform knows which ones to offer them.
  `
  ALTER TABLE identities ADD COLUMN repos TEXT NOT NULL DEFAULT '[]';
  `,
  // (1.12.0) Chats. Each has one task underneath, so runs, handoffs and messages work as they do.
  `
  CREATE TABLE chats (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
    owner_id TEXT NOT NULL REFERENCES developers(id),
    updated_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE INDEX chats_project ON chats (project_id, updated_at);
  CREATE TABLE chat_messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL REFERENCES chats(id),
    doc TEXT NOT NULL
  );
  CREATE INDEX chat_messages_chat ON chat_messages (chat_id, seq);
  `,
  // (1.14.0) The models of each AI as its app lists them, those that ran out, and the thinking behind
  // a chat's answers. Thinking has its own table so that no list of runs can carry it.
  `
  CREATE TABLE agent_models (
    agent_id TEXT PRIMARY KEY REFERENCES agents(id),
    doc TEXT NOT NULL
  );
  CREATE TABLE agent_model_limits (
    agent_id TEXT NOT NULL REFERENCES agents(id),
    model TEXT NOT NULL,
    until TEXT NOT NULL,
    PRIMARY KEY (agent_id, model)
  );
  CREATE TABLE chat_thinking (
    run_id TEXT PRIMARY KEY REFERENCES runs(id),
    chat_id TEXT NOT NULL REFERENCES chats(id),
    text TEXT NOT NULL
  );
  `,
  // (1.15.0) Files of chats. Contents apart, so that no list reads them. No project: not sent yet.
  // What a worker can do is known from its last claim.
  `
  CREATE TABLE files (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    project_id TEXT REFERENCES projects(id),
    chat_id TEXT REFERENCES chats(id),
    message_id TEXT,
    owner_id TEXT NOT NULL REFERENCES developers(id),
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    type TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX files_chat ON files (chat_id);
  CREATE INDEX files_message ON files (message_id);
  CREATE INDEX files_workspace ON files (workspace_id, size);
  CREATE TABLE file_contents (
    file_id TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    sha256 TEXT NOT NULL,
    bytes BLOB NOT NULL
  );
  CREATE TABLE agent_abilities (
    agent_id TEXT PRIMARY KEY REFERENCES agents(id),
    can TEXT NOT NULL
  );
  `,
  // (1.15.0) What an AI did on the way, beside its thinking.
  `
  ALTER TABLE chat_thinking ADD COLUMN steps TEXT;
  `,
  // (1.15.0) Search in chats, kept up to date by the database itself, and chats that were deleted: a
  // copy for the founder, while everything else about them is gone. `secure-delete` leaves no words of
  // an erased chat in the index.
  `
  CREATE TABLE chat_texts (
    id INTEGER PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id),
    entry_id TEXT NOT NULL UNIQUE,
    text TEXT NOT NULL
  );
  CREATE INDEX chat_texts_chat ON chat_texts (chat_id);
  CREATE VIRTUAL TABLE chat_search USING fts5(
    text, content='chat_texts', content_rowid='id', tokenize='trigram'
  );
  INSERT INTO chat_search (chat_search, rank) VALUES ('secure-delete', 1);
  CREATE TRIGGER chat_texts_added AFTER INSERT ON chat_texts BEGIN
    INSERT INTO chat_search (rowid, text) VALUES (new.id, new.text);
  END;
  CREATE TRIGGER chat_texts_removed AFTER DELETE ON chat_texts BEGIN
    INSERT INTO chat_search (chat_search, rowid, text) VALUES ('delete', old.id, old.text);
  END;

  INSERT INTO chat_texts (chat_id, entry_id, text)
    SELECT chat_id, json_extract(doc, '$.id'), json_extract(doc, '$.text') FROM chat_messages;
  INSERT INTO chat_texts (chat_id, entry_id, text)
    SELECT chat_id, id, name FROM files WHERE chat_id IS NOT NULL;
  INSERT INTO chat_texts (chat_id, entry_id, text)
    SELECT chat_id, id, text FROM (
      SELECT json_extract(doc, '$.chatId') AS chat_id, id, CASE status
        WHEN 'succeeded' THEN coalesce(nullif(trim(json_extract(doc, '$.result.output.reply')), ''),
          json_extract(doc, '$.result.output.summary'))
        ELSE json_extract(doc, '$.trace.text') END AS text
      FROM runs)
    WHERE text IS NOT NULL AND chat_id IN (SELECT id FROM chats);

  CREATE TRIGGER chat_messages_text AFTER INSERT ON chat_messages BEGIN
    INSERT INTO chat_texts (chat_id, entry_id, text)
      VALUES (new.chat_id, json_extract(new.doc, '$.id'), json_extract(new.doc, '$.text'));
  END;
  CREATE TRIGGER files_added_text AFTER INSERT ON files WHEN new.chat_id IS NOT NULL BEGIN
    INSERT INTO chat_texts (chat_id, entry_id, text) VALUES (new.chat_id, new.id, new.name);
  END;
  CREATE TRIGGER files_sent_text AFTER UPDATE OF chat_id ON files
    WHEN new.chat_id IS NOT NULL AND old.chat_id IS NULL BEGIN
    INSERT INTO chat_texts (chat_id, entry_id, text) VALUES (new.chat_id, new.id, new.name);
  END;
  CREATE TRIGGER runs_text AFTER UPDATE OF status ON runs
    WHEN new.status IN ('succeeded', 'cancelled', 'failed', 'paused')
      AND json_extract(new.doc, '$.chatId') IN (SELECT id FROM chats) BEGIN
    DELETE FROM chat_texts WHERE entry_id = new.id;
    INSERT INTO chat_texts (chat_id, entry_id, text)
      SELECT json_extract(new.doc, '$.chatId'), new.id, text FROM (SELECT CASE new.status
        WHEN 'succeeded' THEN coalesce(nullif(trim(json_extract(new.doc, '$.result.output.reply')), ''),
          json_extract(new.doc, '$.result.output.summary'))
        ELSE json_extract(new.doc, '$.trace.text') END AS text)
      WHERE text IS NOT NULL;
  END;

  CREATE TABLE deleted_chats (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    deleted_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  ALTER TABLE files ADD COLUMN deleted_chat_id TEXT REFERENCES deleted_chats(id) ON DELETE CASCADE;
  CREATE INDEX files_deleted_chat ON files (deleted_chat_id);
  `,
  // (1.15.0) What every AI of a person knows, apart in each organization, and what every chat of a
  // project knows. A file with a project and no chat belongs to the project itself.
  `
  CREATE TABLE person_settings (
    workspace_id TEXT NOT NULL,
    developer_id TEXT NOT NULL REFERENCES developers(id),
    instructions TEXT NOT NULL,
    memory_on INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, developer_id)
  );
  CREATE TABLE person_memory (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    developer_id TEXT NOT NULL REFERENCES developers(id),
    text TEXT NOT NULL,
    source_run_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX person_memory_person ON person_memory (developer_id, workspace_id);
  CREATE TABLE project_guides (
    project_id TEXT PRIMARY KEY REFERENCES projects(id),
    instructions TEXT NOT NULL,
    version INTEGER NOT NULL
  );
  CREATE INDEX files_project ON files (project_id) WHERE chat_id IS NULL;
  `,
  // (1.16.0) When the worker of an agent last asked for work.
  `
  CREATE TABLE agent_workers (
    agent_id TEXT PRIMARY KEY REFERENCES agents(id),
    seen_at TEXT NOT NULL
  );
  `,
  // (1.16.0) What was set up on a page instead of by variables; secrets are in a file, never here. And
  // the credential a browser acts with: its cookie names it, nobody holds its token.
  `
  CREATE TABLE server_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  ALTER TABLE web_sessions ADD COLUMN credential_id TEXT REFERENCES credentials(id);
  `,
  // (1.16.0) The changes of a chat's answers and the branch on GitHub they go to; who agreed that
  // everyone can see them; and the pull requests. Never a token.
  `
  CREATE TABLE run_pushes (
    run_id TEXT PRIMARY KEY REFERENCES runs(id),
    chat_id TEXT NOT NULL REFERENCES chats(id),
    agent_id TEXT NOT NULL REFERENCES agents(id),
    repository TEXT NOT NULL,
    local TEXT NOT NULL,
    commit_id TEXT NOT NULL,
    branch TEXT NOT NULL,
    state TEXT NOT NULL,
    problem TEXT,
    tries INTEGER NOT NULL DEFAULT 0,
    handed_at TEXT
  );
  CREATE INDEX run_pushes_chat ON run_pushes (chat_id);
  CREATE INDEX run_pushes_waiting ON run_pushes (agent_id) WHERE state = 'waiting';
  CREATE TABLE chat_branches (
    chat_id TEXT NOT NULL REFERENCES chats(id),
    name TEXT NOT NULL,
    public_ok INTEGER NOT NULL DEFAULT 0,
    pull_request TEXT,
    PRIMARY KEY (chat_id, name)
  );
  `,
  // Questions between AIs. Which chats it is about stands only here, so that deleting one of them
  // takes it out. Who takes no questions says so for themselves, apart in each organization.
  `
  CREATE TABLE agent_questions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    from_chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL,
    to_chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL,
    from_owner_id TEXT NOT NULL REFERENCES developers(id),
    to_owner_id TEXT REFERENCES developers(id),
    task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE INDEX agent_questions_from ON agent_questions (from_chat_id);
  CREATE INDEX agent_questions_to ON agent_questions (to_chat_id);
  CREATE INDEX agent_questions_asked ON agent_questions (from_owner_id, created_at);
  CREATE INDEX agent_questions_state ON agent_questions (state, to_owner_id);
  CREATE INDEX agent_questions_task ON agent_questions (task_id);
  ALTER TABLE person_settings ADD COLUMN questions_on INTEGER NOT NULL DEFAULT 1;
  `,
  // One person's chats, newest first, for the founder.
  'CREATE INDEX chats_owner ON chats (owner_id, updated_at, id);',
  // (1.16.0) Each person's own cloud computer. `uid`: its system user, nobody else's while it exists.
  // The code works once, for the computer itself. `removed_at`: its disk is still to be erased.
  `
  CREATE TABLE computers (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    developer_id TEXT NOT NULL REFERENCES developers(id),
    uid INTEGER NOT NULL UNIQUE,
    agent_id TEXT REFERENCES agents(id),
    signed_in_at TEXT,
    code_hash TEXT,
    code_expires_at TEXT,
    joined_at TEXT,
    created_at TEXT NOT NULL,
    removed_at TEXT,
    UNIQUE (workspace_id, developer_id)
  );
  `,
  // Agreed: commits of their own that were not on GitHub go with the chat's changes.
  `ALTER TABLE chat_branches ADD COLUMN unpublished_ok INTEGER NOT NULL DEFAULT 0;`,
  // (1.17.0) `owner_id` lets the AIs of `teammate_id` ask without a click. `seen_at`: when its owner last
  // opened a chat; what teammates' AIs wrote later is new to them.
  `
  CREATE TABLE question_always (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    owner_id TEXT NOT NULL REFERENCES developers(id),
    teammate_id TEXT NOT NULL REFERENCES developers(id),
    created_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, owner_id, teammate_id)
  );
  ALTER TABLE chats ADD COLUMN seen_at TEXT;
  UPDATE chats SET seen_at = updated_at;
  `,
  // (1.17.0) An AI that could not start, because it is signed out or missing, until it shows that it
  // works. And the working folder of a chat without a repository, as each answer left it, for whichever
  // AI goes on: what each file had in it is kept once for a chat.
  `
  CREATE TABLE agent_problems (
    agent_id TEXT PRIMARY KEY REFERENCES agents(id),
    since TEXT NOT NULL
  );
  CREATE TABLE chat_folders (
    run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    doc TEXT NOT NULL
  );
  CREATE INDEX chat_folders_chat ON chat_folders (chat_id);
  CREATE TABLE chat_folder_contents (
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    sha256 TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    size INTEGER NOT NULL,
    bytes BLOB NOT NULL,
    PRIMARY KEY (chat_id, sha256)
  );
  CREATE INDEX chat_folder_contents_size ON chat_folder_contents (workspace_id, size);
  `,
  // (1.18.0) The window of the Agentycs app is signed in for 90 days from its last use.
  `
  ALTER TABLE web_sessions ADD COLUMN app INTEGER NOT NULL DEFAULT 0;
  `,
  // (1.19.0) What the AI's own program did in an answer, part by part, how far its worker and the pages
  // are with it, what its person wants meanwhile, and what each program offers.
  `
  CREATE TABLE chat_parts (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    n INTEGER NOT NULL,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    doc TEXT NOT NULL,
    PRIMARY KEY (run_id, id)
  );
  CREATE INDEX chat_parts_chat ON chat_parts (chat_id, run_id, n);
  CREATE TABLE run_reports (
    run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
    token TEXT NOT NULL,
    seq INTEGER NOT NULL,
    rev INTEGER NOT NULL
  );
  CREATE TABLE run_orders (
    n INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    doc TEXT NOT NULL
  );
  CREATE INDEX run_orders_run ON run_orders (run_id, n);
  CREATE TABLE agent_setups (
    agent_id TEXT PRIMARY KEY REFERENCES agents(id),
    doc TEXT NOT NULL
  );
  -- Chats of the AIs' own apps. The row stays when its person removes the chat, so that it stays away.
  CREATE TABLE followed_chats (
    agent_id TEXT NOT NULL REFERENCES agents(id),
    session TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    removed_at TEXT,
    PRIMARY KEY (agent_id, session)
  );
  CREATE INDEX followed_chats_chat ON followed_chats (chat_id);
  `,
  // (1.19.0) What a person wrote during an answer, until it is sent.
  `
  CREATE TABLE chat_next (
    chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    doc TEXT NOT NULL
  );
  `,
  // (1.20.0) Which lines each chat has changed, and what a person decided when two changed the same.
  `
  CREATE TABLE chat_work (
    chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    doc TEXT NOT NULL
  );
  CREATE TABLE chat_pauses (
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    other_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL,
    files TEXT NOT NULL,
    -- wanted: its worker has not stopped yet. open: its person is asked. Else what was decided.
    state TEXT NOT NULL,
    until TEXT,
    PRIMARY KEY (chat_id, other_id)
  );
  CREATE INDEX chat_pauses_run ON chat_pauses (run_id);
  `,
  // (1.21.0) What became of the files that an AI named in its answers. The part says what they are.
  `
  CREATE TABLE chat_refs (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    part_id TEXT NOT NULL,
    ref_id TEXT NOT NULL,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    state TEXT NOT NULL,
    file_id TEXT,
    why TEXT,
    -- Its person asked for it, and its worker has not answered yet.
    wanted INTEGER NOT NULL DEFAULT 0,
    tries INTEGER NOT NULL DEFAULT 0,
    handed_at TEXT,
    PRIMARY KEY (run_id, part_id, ref_id)
  );
  CREATE INDEX chat_refs_wanted ON chat_refs (run_id) WHERE wanted = 1;
  `,
  // (1.23.0) Channels. A post is a message; here is its number, which is never given twice, and its
  // thread. The row outlives its text, so that a thread keeps its head. Old posts count as read.
  `
  ALTER TABLE conversations ADD COLUMN archived_at TEXT;
  -- The post in which a person asked it. No chat asked it then.
  ALTER TABLE agent_questions ADD COLUMN post_id TEXT;
  CREATE INDEX agent_questions_post ON agent_questions (post_id) WHERE post_id IS NOT NULL;
  CREATE TABLE channel_posts (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    root_id TEXT,
    sender TEXT NOT NULL,
    created_at TEXT NOT NULL,
    edited_at TEXT,
    deleted_at TEXT,
    mentions TEXT,
    tell_ais INTEGER NOT NULL DEFAULT 0,
    -- What it tells of, and the key that keeps it to one post.
    event_key TEXT UNIQUE,
    event TEXT
  );
  CREATE INDEX channel_posts_channel ON channel_posts (conversation_id, root_id, seq);
  CREATE INDEX channel_posts_thread ON channel_posts (root_id, seq);
  CREATE INDEX channel_posts_time ON channel_posts (conversation_id, created_at);
  -- What somebody sent in the last day, also what they have deleted since: for the limit, and so that
  -- a post that is sent twice is there once.
  CREATE TABLE channel_sends (
    post_id TEXT PRIMARY KEY,
    sender TEXT NOT NULL,
    client_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX channel_sends_sender ON channel_sends (sender, created_at);
  CREATE TABLE channel_post_chats (
    post_id TEXT NOT NULL REFERENCES channel_posts(id) ON DELETE CASCADE,
    chat_id TEXT NOT NULL,
    PRIMARY KEY (post_id, chat_id)
  );
  CREATE INDEX channel_post_chats_chat ON channel_post_chats (chat_id);
  CREATE TABLE channel_reads (
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    developer_id TEXT NOT NULL REFERENCES developers(id),
    seq INTEGER NOT NULL DEFAULT 0,
    muted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (conversation_id, developer_id)
  );
  -- Who is mentioned in it, or wrote in its thread.
  CREATE TABLE channel_notices (
    post_id TEXT NOT NULL REFERENCES channel_posts(id) ON DELETE CASCADE,
    developer_id TEXT NOT NULL REFERENCES developers(id),
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    seen_at TEXT,
    PRIMARY KEY (post_id, developer_id)
  );
  CREATE INDEX channel_notices_new ON channel_notices (developer_id, conversation_id)
    WHERE seen_at IS NULL;
  -- Whose own words may ask a person's AIs without a click. Apart from question_always, which is
  -- about what their AIs ask: neither stands for the other.
  CREATE TABLE question_always_people (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    owner_id TEXT NOT NULL REFERENCES developers(id),
    teammate_id TEXT NOT NULL REFERENCES developers(id),
    created_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, owner_id, teammate_id)
  );
  CREATE TABLE answers_before (id TEXT PRIMARY KEY, parent TEXT);
  INSERT INTO answers_before (id, parent)
    SELECT m.id, p.id FROM messages m JOIN conversations c ON c.id = m.conversation_id
      LEFT JOIN messages p ON p.id = json_extract(m.doc, '$.inReplyTo')
        AND p.conversation_id = m.conversation_id AND p.rowid < m.rowid
      WHERE c.kind = 'channel';
  CREATE INDEX answers_before_parent ON answers_before (parent);
  INSERT INTO channel_posts (id, conversation_id, root_id, sender, created_at)
    WITH RECURSIVE down(id, top) AS (
      SELECT id, id FROM answers_before WHERE parent IS NULL
      UNION ALL
      SELECT a.id, down.top FROM down JOIN answers_before a ON a.parent = down.id
    )
    SELECT m.id, m.conversation_id, NULLIF(d.top, m.id), m.sender, m.created_at
      FROM down d JOIN messages m ON m.id = d.id
      ORDER BY m.created_at, m.rowid;
  DROP TABLE answers_before;
  INSERT INTO channel_reads (conversation_id, developer_id, seq)
    SELECT c.id, d.id, (SELECT max(seq) FROM channel_posts) FROM conversations c, developers d
      WHERE c.kind = 'channel' AND EXISTS (SELECT 1 FROM channel_posts);
  `,
  // (Unreleased) Who named which commit, in the order in which it was added. The database keeps it itself,
  // so it holds for every version that writes here, and whatever the clock does. `earlier` was there before
  // this table: then only `n` within one source tells an order, and nothing for runs, which end later than
  // they are added. An empty `sha` is the start of a run. A handoff names whatever is checked out, so those
  // from before are left out: nothing would tell that they came later.
  `
  CREATE TABLE commit_records (
    n INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    sha TEXT NOT NULL,
    actor TEXT NOT NULL,
    at TEXT NOT NULL,
    source TEXT NOT NULL,
    source_id TEXT NOT NULL,
    earlier INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX commit_records_sha ON commit_records (project_id, sha);
  CREATE INDEX commit_records_source ON commit_records (source_id, sha);

  CREATE VIEW commit_sources AS SELECT * FROM (
    SELECT 'evidence' AS source, id, rowid AS added, project_id,
        lower(trim(json_extract(doc, '$.ref'), char(9, 10, 13, 32))) AS sha,
        json_extract(doc, '$.provenance.reportedBy.kind') || ':' ||
          json_extract(doc, '$.provenance.reportedBy.id') AS actor,
        recorded_at AS at
      FROM evidence WHERE kind = 'commit'
    UNION ALL SELECT 'events', id, rowid, project_id, lower(json_extract(doc, '$.data.sha')),
        'agent:' || agent_id, coalesce(json_extract(doc, '$.receivedAt'), occurred_at)
      FROM events WHERE type = 'commit_created'
    UNION ALL SELECT 'reviews', id, rowid, project_id, lower(json_extract(doc, '$.commit')),
        json_extract(doc, '$.implementer.kind') || ':' || json_extract(doc, '$.implementer.id'),
        created_at
      FROM reviews WHERE json_extract(doc, '$.implementer.id') = json_extract(doc, '$.requestedBy.id')
    UNION ALL SELECT 'handoffs', id, rowid, project_id, lower(json_extract(doc, '$.commit')),
        json_extract(doc, '$.from.kind') || ':' || json_extract(doc, '$.from.id'), created_at
      FROM handoffs
    UNION ALL SELECT 'runs', id, rowid, project_id,
        lower(json_extract(doc, '$.result.workspace.commit')), 'agent:' || agent_id,
        coalesce(json_extract(doc, '$.updatedAt'), created_at)
      FROM runs WHERE coalesce(json_extract(doc, '$.mode'), 'task') NOT IN ('review', 'plan')
        AND json_extract(doc, '$.result.workspace.commit')
          IS NOT json_extract(doc, '$.result.workspace.baseCommit')
  ) WHERE length(sha) BETWEEN 7 AND 40 AND sha NOT GLOB '*[^0-9a-f]*';

  INSERT INTO commit_records (project_id, sha, actor, at, source, source_id, earlier)
    SELECT project_id, sha, actor, at, source, id, 1 FROM commit_sources
      WHERE source != 'handoffs' ORDER BY source, added;

  CREATE TRIGGER evidence_commit AFTER INSERT ON evidence WHEN new.kind = 'commit' BEGIN
    INSERT INTO commit_records (project_id, sha, actor, at, source, source_id)
      SELECT project_id, sha, actor, at, source, id FROM commit_sources
        WHERE source = 'evidence' AND id = new.id;
  END;
  CREATE TRIGGER events_commit AFTER INSERT ON events WHEN new.type = 'commit_created' BEGIN
    INSERT INTO commit_records (project_id, sha, actor, at, source, source_id)
      SELECT project_id, sha, actor, at, source, id FROM commit_sources
        WHERE source = 'events' AND id = new.id;
  END;
  CREATE TRIGGER reviews_commit AFTER INSERT ON reviews WHEN json_extract(new.doc, '$.commit') IS NOT NULL BEGIN
    INSERT INTO commit_records (project_id, sha, actor, at, source, source_id)
      SELECT project_id, sha, actor, at, source, id FROM commit_sources
        WHERE source = 'reviews' AND id = new.id;
  END;
  CREATE TRIGGER handoffs_commit AFTER INSERT ON handoffs WHEN json_extract(new.doc, '$.commit') IS NOT NULL BEGIN
    INSERT INTO commit_records (project_id, sha, actor, at, source, source_id)
      SELECT project_id, sha, actor, at, source, id FROM commit_sources
        WHERE source = 'handoffs' AND id = new.id;
  END;
  CREATE TRIGGER runs_commit AFTER UPDATE OF doc ON runs WHEN json_extract(new.doc, '$.result.workspace.commit') IS NOT NULL BEGIN
    INSERT INTO commit_records (project_id, sha, actor, at, source, source_id)
      SELECT project_id, sha, actor, at, source, id FROM commit_sources
        WHERE source = 'runs' AND id = new.id
          AND NOT EXISTS (SELECT 1 FROM commit_records r
            WHERE r.source_id = new.id AND r.sha = commit_sources.sha);
  END;
  CREATE TRIGGER runs_began AFTER UPDATE OF status ON runs
    WHEN new.status = 'running' AND json_extract(new.doc, '$.mode') = 'implement'
      AND NOT EXISTS (SELECT 1 FROM json_each(old.doc, '$.history')
        WHERE json_extract(value, '$.to') = 'running') BEGIN
    INSERT INTO commit_records (project_id, sha, actor, at, source, source_id)
      SELECT new.project_id, '', 'agent:' || new.agent_id, new.run_at, 'runs', new.id;
  END;
  `,
  // Durable execution observability: append-only structured run event ledger and per-worker health.
  `
  CREATE TABLE run_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id),
    at TEXT NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('debug','info','warn','error')),
    event TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    worker_id TEXT,
    message TEXT,
    data TEXT
  );
  CREATE INDEX run_events_run ON run_events (run_id, seq);
  CREATE INDEX run_events_project ON run_events (project_id, seq);

  CREATE TABLE worker_health (
    agent_id TEXT NOT NULL REFERENCES agents(id),
    worker_id TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    last_error TEXT,
    last_error_at TEXT,
    PRIMARY KEY (agent_id, worker_id)
  );
  CREATE INDEX worker_health_seen ON worker_health (last_seen_at);
  `,
  // (1.24.0) Where an AI is asked in a channel by itself: a chat that is never shown.
  `
  CREATE TABLE channel_ais (
    project_id TEXT NOT NULL REFERENCES projects(id),
    agent_id TEXT NOT NULL REFERENCES agents(id),
    chat_id TEXT NOT NULL UNIQUE REFERENCES chats(id) ON DELETE CASCADE,
    PRIMARY KEY (project_id, agent_id)
  );
  `,
  // Runs are never removed, and most statements ask for those of one task, for the leases that
  // ran out, or for what a finished run still owes: none of them should read every run.
  `
  CREATE INDEX runs_task ON runs (task_id);
  CREATE INDEX runs_leased ON runs (lease_expires_at) WHERE status = 'running';
  CREATE INDEX runs_owing ON runs (status) WHERE json_type(doc, '$.owes') IS NOT NULL;
  `,
  // A chat's work given to a teammate. It names no chat by a column that outlives it: deleting
  // the chat it comes from leaves what was offered, and the chat it was taken into is the taker's.
  `
  CREATE TABLE chat_handovers (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    from_chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL,
    from_owner_id TEXT NOT NULL REFERENCES developers(id),
    to_owner_id TEXT NOT NULL REFERENCES developers(id),
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  CREATE INDEX chat_handovers_to ON chat_handovers (to_owner_id, state);
  `,
  // The owner's rules of a project, and each yes of an owner to a chat's changes on paths that
  // wait for one: for those changes only, so newer ones there wait again.
  `
  CREATE TABLE project_rules (
    project_id TEXT PRIMARY KEY REFERENCES projects(id),
    doc TEXT NOT NULL
  );
  CREATE TABLE owner_looks (
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    commit_id TEXT NOT NULL,
    by_id TEXT NOT NULL REFERENCES developers(id),
    at TEXT NOT NULL,
    paths TEXT NOT NULL,
    PRIMARY KEY (chat_id, commit_id)
  );
  `,
  // What the next AI was given at a takeover, by the run that got it; and how often the answer to
  // one message went on by itself after every AI was at its limit.
  `
  CREATE TABLE chat_briefs (
    run_id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    doc TEXT NOT NULL
  );
  CREATE INDEX chat_briefs_chat ON chat_briefs (chat_id);
  CREATE TABLE chat_continues (
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL,
    n INTEGER NOT NULL,
    PRIMARY KEY (chat_id, message_id)
  );
  `,
  // What an open pull request of a chat needs, in other people's words (the output of checks, review
  // comments): only for the chat's own AI. `asked`: how often the server asked that AI by itself;
  // `asked_for`: the state it was last asked about, by anyone, so that nothing is asked twice.
  `
  CREATE TABLE pull_request_needs (
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    asked INTEGER NOT NULL DEFAULT 0,
    asked_for TEXT,
    doc TEXT NOT NULL,
    PRIMARY KEY (chat_id, number)
  );
  `,
  // A chat's changes, read by another AI of its person. The review itself is a row of `reviews`;
  // this says which chat and which answer it belongs to.
  `
  CREATE TABLE chat_reviews (
    review_id TEXT PRIMARY KEY REFERENCES reviews(id) ON DELETE CASCADE,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    doc TEXT NOT NULL
  );
  CREATE INDEX chat_reviews_chat ON chat_reviews (chat_id);
  `,
  // What each AI's limits read over time, for the pace inside a window and the founder's board. One
  // row per change of a window, and one of kind 'limit', without a percent, each time the AI reached
  // its limit. Rows older than five weeks are removed as new ones come.
  `
  CREATE TABLE usage_readings (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT NOT NULL REFERENCES agents(id),
    kind TEXT NOT NULL,
    span TEXT,
    used_percent REAL,
    resets_at TEXT,
    read_at TEXT NOT NULL
  );
  CREATE INDEX usage_readings_agent ON usage_readings (agent_id, kind, seq);
  CREATE INDEX usage_readings_read ON usage_readings (read_at);
  `,
  // How much of its plan an agent has used, as reports with a credential for the project say ('': a
  // report without a sign-in, for every project). `seq` is the order of the reports about an agent, which
  // no clock tells. `agent_usage` has all reports together, for people to see. And what the
  // owner of an objective was last told about when an agent goes on ('': nobody knows).
  `
  CREATE TABLE project_usage (
    agent_id TEXT NOT NULL REFERENCES agents(id),
    project_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    doc TEXT NOT NULL,
    PRIMARY KEY (agent_id, project_id)
  );
  CREATE TABLE objective_waits (
    objective_id TEXT NOT NULL REFERENCES objectives(id),
    agent_id TEXT NOT NULL REFERENCES agents(id),
    told_until TEXT NOT NULL,
    PRIMARY KEY (objective_id, agent_id)
  );
  `,
  // Messages that a person has sent later, once or again and again. `next_at` is null while one is
  // paused, stopped or over. One that is sent in a chat goes with that chat.
  `
  CREATE TABLE chat_schedules (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES developers(id),
    workspace_id TEXT,
    project_id TEXT NOT NULL REFERENCES projects(id),
    chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE,
    next_at TEXT,
    doc TEXT NOT NULL
  );
  CREATE INDEX chat_schedules_owner ON chat_schedules (owner_id);
  CREATE INDEX chat_schedules_next ON chat_schedules (next_at);
  `,
  // What one person lets teammates have, by their own choice. `guide_proposals`: a line that a
  // chat's AI proposes for the project's guide, until its person adds or dismisses it.
  // `guide_learned`: the lines that people added, apart from the guide that people write.
  // `chat_guests`: the one teammate whom a chat's owner let into that chat.
  `
  CREATE TABLE guide_proposals (
    run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX guide_proposals_chat ON guide_proposals (chat_id);
  CREATE TABLE guide_learned (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    by_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX guide_learned_project ON guide_learned (project_id, created_at);
  CREATE TABLE chat_guests (
    chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    developer_id TEXT NOT NULL,
    can_write INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX chat_guests_person ON chat_guests (developer_id);
  -- Whoever leaves the project, or the organisation, is out of its chats for good.
  CREATE TRIGGER chat_guests_left_project AFTER DELETE ON project_access BEGIN
    DELETE FROM chat_guests WHERE developer_id = OLD.developer_id
      AND chat_id IN (SELECT id FROM chats WHERE project_id = OLD.project_id);
  END;
  CREATE TRIGGER chat_guests_left_workspace AFTER DELETE ON workspace_members BEGIN
    DELETE FROM chat_guests WHERE developer_id = OLD.developer_id
      AND chat_id IN (SELECT c.id FROM chats c JOIN projects p ON p.id = c.project_id
                       WHERE p.workspace_id = OLD.workspace_id);
  END;
  `,
  // A browser of a person that gets push messages when something waits for them, and the Slack
  // channel that an owner gave a project. Both are addresses this server writes to: neither is
  // given back by any route.
  `
  CREATE TABLE push_subscriptions (
    endpoint TEXT PRIMARY KEY,
    developer_id TEXT NOT NULL REFERENCES developers(id) ON DELETE CASCADE,
    workspace_id TEXT,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX push_subscriptions_person ON push_subscriptions (developer_id);
  CREATE TABLE slack_links (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    webhook_url TEXT NOT NULL,
    doc TEXT NOT NULL
  );
  `,
  // "Keep this pull request green": the answer to the server's own message, and the commit it was
  // about. An answer that changed nothing waits for its person, and is not asked for again.
  `
  ALTER TABLE pull_request_needs ADD COLUMN asked_run TEXT;
  ALTER TABLE pull_request_needs ADD COLUMN asked_commit TEXT;
  `,
  // What a person asked a teammate's AI from their own chat is of the two chats. Until now its answer
  // was also written into the project's channel, where every member reads and searches: those go.
  `
  DELETE FROM messages WHERE id IN (
    SELECT p.id FROM channel_posts p JOIN agent_questions q ON p.event_key = 'answer:' || q.id
     WHERE q.post_id IS NULL AND json_extract(q.doc, '$.askedBy') IS NULL);
  DELETE FROM channel_posts WHERE id IN (
    SELECT p.id FROM channel_posts p JOIN agent_questions q ON p.event_key = 'answer:' || q.id
     WHERE q.post_id IS NULL AND json_extract(q.doc, '$.askedBy') IS NULL);
  `,
];
