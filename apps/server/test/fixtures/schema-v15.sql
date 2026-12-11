-- The Skishes database schema at version 15, as Store created it at commit dd20a01.
-- Migration tests load it to stand in for an existing host's database.
CREATE TABLE threads (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          harness TEXT NOT NULL,
          session_id TEXT,
          status TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        , model TEXT, effort TEXT, fast INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'chat', settled_at INTEGER, task_id TEXT, running_since INTEGER, memory_snapshot TEXT, person_id TEXT NOT NULL DEFAULT 'default');
CREATE TABLE messages (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          role TEXT NOT NULL,
          text TEXT NOT NULL,
          activities TEXT NOT NULL,
          status TEXT NOT NULL,
          error TEXT,
          created_at INTEGER NOT NULL,
          completed_at INTEGER
        , harness TEXT, model TEXT, meta TEXT);
CREATE INDEX messages_by_thread ON messages(thread_id, created_at);
CREATE TABLE harness_sessions (
          harness TEXT NOT NULL,
          session_id TEXT NOT NULL,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (harness, session_id)
        );
CREATE INDEX harness_sessions_by_thread ON harness_sessions(thread_id);
CREATE TABLE preferences (
          person_id TEXT PRIMARY KEY,
          data TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
CREATE TABLE attachments (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          storage_path TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
CREATE INDEX attachments_by_message ON attachments(message_id, created_at);
CREATE INDEX attachments_by_thread ON attachments(thread_id);
CREATE TABLE scheduled_tasks (
          id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          name TEXT NOT NULL,
          prompt TEXT NOT NULL,
          schedule TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          harness TEXT,
          model TEXT,
          effort TEXT,
          fast INTEGER NOT NULL DEFAULT 0,
          next_run_at INTEGER,
          last_run_at INTEGER,
          last_run_thread_id TEXT,
          last_run_status TEXT,
          last_run_error TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        , script TEXT, person_id TEXT NOT NULL DEFAULT 'default');
CREATE INDEX scheduled_tasks_by_agent ON scheduled_tasks(agent_id, created_at);
CREATE INDEX scheduled_tasks_next_run ON scheduled_tasks(enabled, next_run_at);
CREATE VIRTUAL TABLE messages_fts USING fts5(
          text,
          content='messages',
          content_rowid='rowid',
          tokenize='unicode61 remove_diacritics 2'
        );
CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages BEGIN
          INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
        END;
CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
        END;
CREATE TRIGGER messages_fts_update AFTER UPDATE OF text ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
          INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
        END;
CREATE TABLE memories (
          id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          block TEXT NOT NULL,
          text TEXT NOT NULL,
          status TEXT NOT NULL,
          proposed_action TEXT,
          target_id TEXT,
          source TEXT NOT NULL,
          thread_id TEXT,
          message_id TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        , person_id TEXT NOT NULL DEFAULT 'default');
CREATE INDEX memories_by_agent ON memories(agent_id, status, block, created_at);
CREATE INDEX memories_by_thread ON memories(thread_id, status, created_at);
CREATE TABLE pending_requests (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          message_id TEXT,
          agent_id TEXT NOT NULL,
          tool_name TEXT NOT NULL,
          title TEXT NOT NULL,
          payload TEXT NOT NULL,
          status TEXT NOT NULL,
          resolution_note TEXT,
          created_at INTEGER NOT NULL,
          resolved_at INTEGER
        , person_id TEXT NOT NULL DEFAULT 'default');
CREATE INDEX pending_requests_by_thread ON pending_requests(thread_id, created_at);
CREATE INDEX pending_requests_by_status ON pending_requests(status, created_at);
CREATE TABLE plugin_state (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
CREATE TABLE people (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          name TEXT NOT NULL,
          role TEXT NOT NULL,
          password_hash TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
CREATE TABLE auth_sessions (
          id TEXT PRIMARY KEY,
          person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
          token_hash TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL,
          label TEXT,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );
CREATE INDEX auth_sessions_by_person ON auth_sessions(person_id);
CREATE INDEX auth_sessions_by_expiry ON auth_sessions(expires_at);
CREATE TABLE person_invites (
          id TEXT PRIMARY KEY,
          person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
          token_hash TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          used_at INTEGER
        );
CREATE INDEX person_invites_by_person ON person_invites(person_id, expires_at);
CREATE INDEX threads_by_person_updated ON threads(person_id, updated_at DESC);
CREATE INDEX threads_by_person_agent ON threads(person_id, agent_id);
CREATE INDEX scheduled_tasks_by_person_agent ON scheduled_tasks(person_id, agent_id);
CREATE INDEX memories_by_person_agent_status ON memories(person_id, agent_id, status);
CREATE INDEX pending_requests_by_person_status ON pending_requests(person_id, status);
CREATE TABLE push_subscriptions (
          id TEXT PRIMARY KEY,
          person_id TEXT NOT NULL,
          endpoint TEXT NOT NULL UNIQUE,
          p256dh TEXT NOT NULL,
          auth TEXT NOT NULL,
          label TEXT,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER
        );
CREATE INDEX push_subscriptions_by_person ON push_subscriptions(person_id, created_at DESC);
CREATE TABLE push_preferences (
          person_id TEXT PRIMARY KEY,
          scheduled INTEGER NOT NULL DEFAULT 1,
          approvals INTEGER NOT NULL DEFAULT 1,
          replies INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        );
PRAGMA user_version = 15;
