// THE SCHEMA, as numbered migrations. Each is applied once, in order, and remembered with the SHA-256 of its text
// (orbit.schema_migrations, migrate.ts): a migration already applied is never applied again, and one whose
// text changed after it was applied is refused at start -- a database is never quietly moved onto a schema nobody
// wrote down. A change of schema is a NEW migration at the end, never an edit of one that shipped -- save once in a
// release that starts from an empty database (its owner's decision; nothing of an earlier release is migrated): 0.8.2,
// whose initial migration no longer makes the deliveries table, which it makes beside its destinations (v15); and 0.9.0,
// whose initial migration says so in its first line, so that no database of 0.8.x is taken for one of its own. A
// database made before 0.9.0 is refused at start, unchanged, saying how to start afresh (migrate.ts). 0.9.1 upgrades a
// database of 0.9.0's: nothing 0.9.0 shipped (V090) is ever edited again, its first line included.
//
// Three schemas, one per domain, each reached by its unqualified names (the connection's search path):
//
//   app         accounts (the OrbitId of every record) and their users, setup codes, sign-in throttling, browser
//               sessions, settings (the deployment's are the system account's), the AI connections of each account, and
//               the chats (Claude Code workspaces) with their messages, event journal, runs, shares and images
//   research    research workspaces, their sources (immutable revisions, chunks indexed for full-text search), sessions,
//               runs, citations, notes and findings
//   governance  each account's policy (revisions, overrides), run bindings, approvals, the audit record (one hash
//               chain per account), findings' resolutions, reports, isolation checks
//
// THE ACCOUNT IS THE BOUNDARY. Every root record carries the account that owns it, and every child carries it too, held
// to its parent's by a composite foreign key: a message, a chunk or a citation cannot belong to a chat, a revision or a
// workspace of another account, whatever the code above it does. The audit record is never cascaded from anything:
// deleting a chat or a research workspace leaves its governance records where they are.
//
// pgvector is enabled (the `vector` type, cosine distance) and checked at every start; nothing stores a vector yet.
//
//   workforce   the virtual office: departments, employees and their Personal Sandboxes, missions, assignments and
//               reservations, runs, resources, handoffs and artifacts, decisions, the outbox, schedules
//
// Later releases add a schema per domain (executive, security, enterprise, automation, email, delivery, records, today,
// autonomy), each in the migration that introduces it.

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

const INITIAL = String.raw`
-- Orbit Web 0.9.0 starts from an empty database: one that 0.8.x or an earlier build of 0.9.0 made (before it had 31 migrations) is refused by this very line, never upgraded.
CREATE SCHEMA app;
CREATE SCHEMA research;
CREATE SCHEMA governance;
CREATE SCHEMA workforce;

-- A row's owner never changes: a record moves to another account by nobody's write.
CREATE FUNCTION app.account_never_moves() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.account_id IS DISTINCT FROM OLD.account_id THEN
    RAISE EXCEPTION 'a record never moves to another account' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

-- ===================================================================================================================
-- ACCOUNTS AND USERS: Orbit's own sign-in. An account (its id is the OrbitId) is made by a one-time setup code or by the
-- trial seed, never by an AI CLI's sign-in; a user signs in to it with a username and a password.
-- ===================================================================================================================

CREATE TABLE app.accounts (
  id uuid PRIMARY KEY,
  -- 'system': the reserved account of what is the deployment's own (its settings, capacity, isolation checks, audit
  -- chain); it never signs in. 'customer': an Orbit account (a tenant).
  kind text NOT NULL DEFAULT 'customer' CHECK (kind IN ('customer', 'system')),
  display_name text NOT NULL DEFAULT '',
  company_name text NOT NULL DEFAULT '',
  contact_email text,
  timezone text NOT NULL DEFAULT 'UTC',
  locale text NOT NULL DEFAULT 'en',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX one_system_account ON app.accounts (kind) WHERE kind = 'system';
INSERT INTO app.accounts (id, kind, display_name, created_at, updated_at) VALUES ('00000000-0000-4000-8000-000000000001', 'system', 'Orbit Web (deployment)', now(), now());

-- A person who signs in to Orbit: a username and a password Orbit keeps as a slow hash (scrypt), in ONE account. Only
-- a verified email takes part in sharing; a user without one is shared with by username.
CREATE TABLE app.users (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  username text NOT NULL UNIQUE CHECK (username = lower(username) AND username ~ '^[a-z][a-z0-9._-]{1,31}$'),
  full_name text NOT NULL,
  email text CHECK (email IS NULL OR email = lower(email)),
  email_verified_at timestamptz,
  role text NOT NULL CHECK (role IN ('owner')),
  password_hash text NOT NULL,
  password_changed_at timestamptz NOT NULL,
  must_change_password boolean NOT NULL DEFAULT false,
  -- The trial seed's password skips the password rules; changing it ends that.
  trial_waiver boolean NOT NULL DEFAULT false,
  last_login_at timestamptz,
  failed_attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  disabled_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id)
);
CREATE TRIGGER users_account_fixed BEFORE UPDATE ON app.users FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
-- A verified email names ONE user: a share by email reaches exactly one person.
CREATE UNIQUE INDEX one_user_per_verified_email ON app.users (email) WHERE email_verified_at IS NOT NULL;

-- One-time codes an operator prints in a terminal of the server: the first administrator, a new account, or a password
-- reset. Kept as a hash; consumed by one conditional update, so of two browsers only one succeeds. A code that makes
-- an account belongs to the system account until it is used; a reset's is the account of the user it resets.
-- consumed_by: the user the code made (or reset).
CREATE TABLE app.setup_codes (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  purpose text NOT NULL CHECK (purpose IN ('first_admin', 'new_account', 'reset_password')),
  user_id uuid,
  code_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  consumed_by uuid,
  CHECK ((purpose = 'reset_password') = (user_id IS NOT NULL)),
  FOREIGN KEY (account_id, user_id) REFERENCES app.users (account_id, id)
);

-- Failed sign-ins counted per key (a username, or a hashed client address) in a window: what slows a guesser down.
CREATE TABLE app.login_throttle (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  key text NOT NULL,
  failures integer NOT NULL,
  window_start timestamptz NOT NULL,
  blocked_until timestamptz,
  PRIMARY KEY (account_id, key)
);

-- A browser's session, issued when a USER signed in. Only the SHA-256 of its token is kept.
CREATE TABLE app.account_sessions (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text,
  user_agent text,
  FOREIGN KEY (account_id, user_id) REFERENCES app.users (account_id, id)
);
CREATE INDEX account_sessions_open ON app.account_sessions (account_id) WHERE revoked_at IS NULL;
CREATE INDEX account_sessions_of_user ON app.account_sessions (user_id) WHERE revoked_at IS NULL;

-- What an account set for itself: its preferences, its privileged switches, its connector choices.
CREATE TABLE app.account_settings (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  key text NOT NULL,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, key)
);

-- ===================================================================================================================
-- CHATS (Claude Code workspaces)
-- ===================================================================================================================

CREATE TABLE app.sessions (
  id text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  owner_email text NOT NULL,
  title text NOT NULL,
  source text,
  repository text,
  repository_id text,
  branch text,
  work_branch text,
  base_commit text,
  model text NOT NULL,
  effort text NOT NULL,
  mode text NOT NULL,
  workspace_path text NOT NULL,
  -- The CLI the chat runs on and the account's connection it names (null: the default Claude Code connection).
  runtime text NOT NULL DEFAULT 'claude' CHECK (runtime IN ('claude', 'codex')),
  connection_id uuid,
  -- The CLI's own session: Claude Code's session id, or OpenAI Codex's thread id once its first run named it.
  claude_session_id text NOT NULL,
  turns integer NOT NULL DEFAULT 0,
  status text NOT NULL,
  status_reason text,
  last_seq bigint NOT NULL DEFAULT 0,
  pending_prompt text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (account_id, id)
);
CREATE INDEX sessions_by_account ON app.sessions (account_id, updated_at DESC);
CREATE INDEX sessions_by_status ON app.sessions (status);
CREATE TRIGGER sessions_account_fixed BEFORE UPDATE ON app.sessions FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- Who an owner shared a chat with, by their share address (a verified email, or <username>@users.orbit.local).
CREATE TABLE app.session_access (
  account_id uuid NOT NULL,
  session_id text NOT NULL,
  email text NOT NULL,
  granted_by text NOT NULL,
  granted_at timestamptz NOT NULL,
  PRIMARY KEY (session_id, email),
  FOREIGN KEY (account_id, session_id) REFERENCES app.sessions (account_id, id) ON DELETE CASCADE
);
CREATE INDEX session_access_by_email ON app.session_access (email);

CREATE TABLE app.messages (
  seq bigint GENERATED ALWAYS AS IDENTITY,
  id text PRIMARY KEY,
  account_id uuid NOT NULL,
  session_id text NOT NULL,
  run_id text,
  role text NOT NULL,
  text text NOT NULL,
  created_at timestamptz NOT NULL,
  FOREIGN KEY (account_id, session_id) REFERENCES app.sessions (account_id, id) ON DELETE CASCADE
);
CREATE INDEX messages_by_session ON app.messages (session_id, seq);

-- The journal of a chat's durable events, numbered per chat by the chat's own counter (sessions.last_seq).
CREATE TABLE app.events (
  account_id uuid NOT NULL,
  session_id text NOT NULL,
  seq bigint NOT NULL,
  run_id text,
  type text NOT NULL,
  data jsonb NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (session_id, seq),
  FOREIGN KEY (account_id, session_id) REFERENCES app.sessions (account_id, id) ON DELETE CASCADE
);

CREATE TABLE app.runs (
  id text PRIMARY KEY,
  account_id uuid NOT NULL,
  session_id text NOT NULL,
  status text NOT NULL,
  model text NOT NULL,
  effort text,
  mode text,
  resumed boolean NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  exit_code integer,
  signal text,
  cost_usd double precision,
  FOREIGN KEY (account_id, session_id) REFERENCES app.sessions (account_id, id) ON DELETE CASCADE
);
CREATE INDEX runs_by_session ON app.runs (session_id);
CREATE INDEX runs_running ON app.runs (status) WHERE status = 'running';

CREATE TABLE app.project_inventories (
  session_id text PRIMARY KEY,
  account_id uuid NOT NULL,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL,
  FOREIGN KEY (account_id, session_id) REFERENCES app.sessions (account_id, id) ON DELETE CASCADE
);

CREATE TABLE app.shares (
  session_id text PRIMARY KEY,
  account_id uuid NOT NULL,
  token text NOT NULL UNIQUE,
  include_tools boolean NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  FOREIGN KEY (account_id, session_id) REFERENCES app.sessions (account_id, id) ON DELETE CASCADE
);

-- A chat message's images: uploaded by an account, then claimed by one chat (and then that chat's account's).
CREATE TABLE app.images (
  seq bigint GENERATED ALWAYS AS IDENTITY,
  id text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  media_type text NOT NULL,
  byte_size integer NOT NULL,
  width integer,
  height integer,
  sha256 text NOT NULL,
  session_id text,
  message_id text,
  position integer,
  created_at timestamptz NOT NULL,
  FOREIGN KEY (account_id, session_id) REFERENCES app.sessions (account_id, id) ON DELETE CASCADE
);
CREATE INDEX images_by_session ON app.images (session_id, message_id, position);
CREATE INDEX images_unclaimed ON app.images (created_at) WHERE session_id IS NULL;

-- ===================================================================================================================
-- RESEARCH
-- ===================================================================================================================

-- Full-text search over research passages: diacritics are folded by Orbit Web before the text reaches the index (so
-- "ro ri" finds "rò rỉ"), English words are stemmed, and NO word is dropped as a stop word -- a folded Vietnamese word
-- ("so", "me") must never vanish because it spells an English one.
CREATE TEXT SEARCH DICTIONARY research.english_stem_all (TEMPLATE = snowball, Language = english);
CREATE TEXT SEARCH CONFIGURATION research.orbit_search (COPY = pg_catalog.simple);
ALTER TEXT SEARCH CONFIGURATION research.orbit_search
  ALTER MAPPING FOR asciiword, asciihword, hword_asciipart, word, hword, hword_part WITH research.english_stem_all;

CREATE TABLE research.research_workspaces (
  id text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  owner_email text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  next_finding integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (account_id, id)
);
CREATE INDEX research_workspaces_by_account ON research.research_workspaces (account_id, updated_at DESC);
CREATE TRIGGER research_workspaces_account_fixed BEFORE UPDATE ON research.research_workspaces FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE research.research_workspace_access (
  account_id uuid NOT NULL,
  workspace_id text NOT NULL,
  email text NOT NULL,
  granted_by text NOT NULL,
  granted_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, email),
  FOREIGN KEY (account_id, workspace_id) REFERENCES research.research_workspaces (account_id, id) ON DELETE CASCADE
);
CREATE INDEX research_workspace_access_by_email ON research.research_workspace_access (email);

CREATE TABLE research.research_sources (
  id text PRIMARY KEY,
  account_id uuid NOT NULL,
  workspace_id text NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  origin text,
  state text NOT NULL,
  state_reason text,
  current_revision_id text,
  -- The number the next revision of this source gets: handed out by an UPDATE of this row, never by MAX()+1.
  next_revision integer NOT NULL DEFAULT 1,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  UNIQUE (account_id, workspace_id, id),
  FOREIGN KEY (account_id, workspace_id) REFERENCES research.research_workspaces (account_id, id) ON DELETE CASCADE
);
CREATE INDEX research_sources_by_workspace ON research.research_sources (workspace_id, created_at);

CREATE TABLE research.research_source_revisions (
  id text PRIMARY KEY,
  account_id uuid NOT NULL,
  workspace_id text NOT NULL,
  source_id text NOT NULL,
  number integer NOT NULL,
  content_hash text NOT NULL,
  byte_size bigint NOT NULL,
  media_type text NOT NULL,
  file_name text,
  url text,
  final_url text,
  fetched_at timestamptz,
  status text NOT NULL,
  error text,
  page_count integer,
  char_count integer NOT NULL DEFAULT 0,
  chunk_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  indexed_at timestamptz,
  UNIQUE (source_id, number),
  UNIQUE (account_id, id),
  UNIQUE (account_id, workspace_id, id),
  FOREIGN KEY (account_id, workspace_id, source_id) REFERENCES research.research_sources (account_id, workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX research_revisions_by_hash ON research.research_source_revisions (workspace_id, content_hash);
CREATE INDEX research_revisions_pending ON research.research_source_revisions (status) WHERE status = 'pending';

CREATE TABLE research.research_chunks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL,
  workspace_id text NOT NULL,
  source_id text NOT NULL,
  revision_id text NOT NULL,
  ordinal integer NOT NULL,
  page integer,
  section text,
  char_start integer NOT NULL,
  char_end integer NOT NULL,
  text text NOT NULL,
  -- The text and the section with their diacritics folded, as Orbit Web folds a question's words: what is indexed.
  folded text NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('research.orbit_search'::regconfig, folded)) STORED,
  UNIQUE (revision_id, ordinal),
  FOREIGN KEY (account_id, workspace_id, revision_id) REFERENCES research.research_source_revisions (account_id, workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX research_chunks_search ON research.research_chunks USING gin (tsv);
CREATE INDEX research_chunks_scope ON research.research_chunks (account_id, workspace_id, revision_id, ordinal);

CREATE TABLE research.research_sessions (
  id text PRIMARY KEY,
  account_id uuid NOT NULL,
  workspace_id text NOT NULL,
  title text NOT NULL,
  model text NOT NULL,
  effort text NOT NULL,
  status text NOT NULL,
  status_reason text,
  last_seq bigint NOT NULL DEFAULT 0,
  draft_question text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, workspace_id) REFERENCES research.research_workspaces (account_id, id) ON DELETE CASCADE
);
CREATE INDEX research_sessions_by_workspace ON research.research_sessions (workspace_id);

CREATE TABLE research.research_session_sources (
  account_id uuid NOT NULL,
  session_id text NOT NULL,
  source_id text NOT NULL,
  PRIMARY KEY (session_id, source_id),
  FOREIGN KEY (account_id, session_id) REFERENCES research.research_sessions (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, source_id) REFERENCES research.research_sources (account_id, id) ON DELETE CASCADE
);

CREATE TABLE research.research_messages (
  seq bigint GENERATED ALWAYS AS IDENTITY,
  id text PRIMARY KEY,
  account_id uuid NOT NULL,
  session_id text NOT NULL,
  run_id text,
  role text NOT NULL,
  text text NOT NULL,
  partial boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  FOREIGN KEY (account_id, session_id) REFERENCES research.research_sessions (account_id, id) ON DELETE CASCADE
);
CREATE INDEX research_messages_by_session ON research.research_messages (session_id, seq);

CREATE TABLE research.research_runs (
  seq bigint GENERATED ALWAYS AS IDENTITY,
  id text PRIMARY KEY,
  account_id uuid NOT NULL,
  session_id text NOT NULL,
  workspace_id text NOT NULL,
  status text NOT NULL,
  model text NOT NULL,
  effort text NOT NULL,
  question_id text,
  answer_id text,
  passages integer NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  exit_code integer,
  signal text,
  cost_usd double precision,
  input_tokens integer,
  output_tokens integer,
  error text,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, session_id) REFERENCES research.research_sessions (account_id, id) ON DELETE CASCADE
);
CREATE INDEX research_runs_by_session ON research.research_runs (session_id, started_at);
CREATE INDEX research_runs_running ON research.research_runs (status) WHERE status = 'running';

-- The revisions a run's evidence is frozen to, and the passages it was given.
CREATE TABLE research.research_run_revisions (
  account_id uuid NOT NULL,
  run_id text NOT NULL,
  source_id text NOT NULL,
  revision_id text NOT NULL,
  title text NOT NULL,
  PRIMARY KEY (run_id, revision_id),
  FOREIGN KEY (account_id, run_id) REFERENCES research.research_runs (account_id, id) ON DELETE CASCADE
);

CREATE TABLE research.research_run_passages (
  account_id uuid NOT NULL,
  run_id text NOT NULL,
  label text NOT NULL,
  chunk_id bigint,
  source_id text NOT NULL,
  revision_id text NOT NULL,
  rank integer NOT NULL,
  score double precision,
  match text NOT NULL,
  PRIMARY KEY (run_id, label),
  FOREIGN KEY (account_id, run_id) REFERENCES research.research_runs (account_id, id) ON DELETE CASCADE
);

CREATE TABLE research.research_citations (
  id text PRIMARY KEY,
  account_id uuid NOT NULL,
  workspace_id text NOT NULL,
  session_id text,
  run_id text,
  message_id text,
  label text NOT NULL,
  source_id text NOT NULL,
  revision_id text NOT NULL,
  revision_number integer,
  chunk_ordinal integer NOT NULL,
  page integer,
  section text,
  char_start integer NOT NULL,
  char_end integer NOT NULL,
  source_title text NOT NULL,
  quote text NOT NULL,
  match text NOT NULL,
  rank integer NOT NULL,
  score double precision,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, workspace_id) REFERENCES research.research_workspaces (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, session_id) REFERENCES research.research_sessions (account_id, id) ON DELETE SET NULL (session_id)
);
CREATE INDEX research_citations_by_session ON research.research_citations (session_id);
CREATE INDEX research_citations_by_message ON research.research_citations (message_id);

CREATE TABLE research.research_notes (
  id text PRIMARY KEY,
  account_id uuid NOT NULL,
  workspace_id text NOT NULL,
  session_id text,
  title text NOT NULL,
  body text NOT NULL,
  source_id text,
  citation_id text,
  created_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  FOREIGN KEY (account_id, workspace_id) REFERENCES research.research_workspaces (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, session_id) REFERENCES research.research_sessions (account_id, id) ON DELETE SET NULL (session_id),
  FOREIGN KEY (account_id, citation_id) REFERENCES research.research_citations (account_id, id) ON DELETE SET NULL (citation_id)
);
CREATE INDEX research_notes_by_workspace ON research.research_notes (workspace_id);

CREATE TABLE research.research_findings (
  id text PRIMARY KEY,
  account_id uuid NOT NULL,
  workspace_id text NOT NULL,
  session_id text,
  number integer NOT NULL,
  title text NOT NULL,
  statement text NOT NULL,
  status text NOT NULL,
  reviewed_by text,
  reviewed_at timestamptz,
  created_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (workspace_id, number),
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, workspace_id) REFERENCES research.research_workspaces (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, session_id) REFERENCES research.research_sessions (account_id, id) ON DELETE SET NULL (session_id)
);

CREATE TABLE research.research_finding_citations (
  account_id uuid NOT NULL,
  finding_id text NOT NULL,
  citation_id text NOT NULL,
  position integer NOT NULL,
  PRIMARY KEY (finding_id, citation_id),
  FOREIGN KEY (account_id, finding_id) REFERENCES research.research_findings (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, citation_id) REFERENCES research.research_citations (account_id, id) ON DELETE CASCADE
);

CREATE TABLE research.research_events (
  account_id uuid NOT NULL,
  session_id text NOT NULL,
  seq bigint NOT NULL,
  run_id text,
  type text NOT NULL,
  data jsonb NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (session_id, seq),
  FOREIGN KEY (account_id, session_id) REFERENCES research.research_sessions (account_id, id) ON DELETE CASCADE
);

-- ===================================================================================================================
-- GOVERNANCE
-- ===================================================================================================================

-- What an account's governance may point at: its chats and its research workspaces. A row outlives the record it names
-- (deleted_at): the policy, the approvals and the audit that concerned it keep a target.
CREATE TABLE governance.account_resources (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  kind text NOT NULL CHECK (kind IN ('workspace', 'research_workspace', 'employee')),
  id text NOT NULL,
  title text NOT NULL,
  created_at timestamptz NOT NULL,
  deleted_at timestamptz,
  PRIMARY KEY (account_id, kind, id),
  UNIQUE (kind, id)
);

CREATE TABLE governance.policy_heads (
  account_id uuid PRIMARY KEY REFERENCES app.accounts (id),
  last_revision integer NOT NULL DEFAULT 0
);

CREATE TABLE governance.policy_revisions (
  id text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  revision integer,
  state text NOT NULL CHECK (state IN ('DRAFT', 'VALIDATED', 'PUBLISHED', 'SUPERSEDED', 'DISCARDED')),
  document text NOT NULL,
  digest text NOT NULL,
  name text NOT NULL,
  risk text,
  source text NOT NULL,
  based_on text,
  authors jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  created_by text NOT NULL,
  updated_at timestamptz NOT NULL,
  confirmed_digest text,
  confirmed_base text,
  confirmed_risk text,
  confirmed_by text,
  confirmed_at timestamptz,
  published_at timestamptz,
  published_by text,
  superseded_at timestamptz,
  UNIQUE (account_id, id),
  UNIQUE (account_id, revision)
);
CREATE UNIQUE INDEX one_policy_in_effect ON governance.policy_revisions (account_id) WHERE state = 'PUBLISHED';
CREATE TRIGGER policy_revisions_account_fixed BEFORE UPDATE ON governance.policy_revisions FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE FUNCTION governance.published_never_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.state IN ('PUBLISHED', 'SUPERSEDED') THEN RAISE EXCEPTION 'a published revision is never removed' USING ERRCODE = 'P0001'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.state IN ('PUBLISHED', 'SUPERSEDED') AND (
       NEW.document IS DISTINCT FROM OLD.document OR NEW.digest IS DISTINCT FROM OLD.digest OR NEW.revision IS DISTINCT FROM OLD.revision
    OR NEW.confirmed_digest IS DISTINCT FROM OLD.confirmed_digest OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by
    OR NEW.published_at IS DISTINCT FROM OLD.published_at OR NEW.published_by IS DISTINCT FROM OLD.published_by
    OR NEW.authors IS DISTINCT FROM OLD.authors
    OR (NEW.state IS DISTINCT FROM OLD.state AND NOT (OLD.state = 'PUBLISHED' AND NEW.state = 'SUPERSEDED'))) THEN
    RAISE EXCEPTION 'a published revision never changes' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER policy_revisions_published BEFORE UPDATE OR DELETE ON governance.policy_revisions FOR EACH ROW EXECUTE FUNCTION governance.published_never_changes();

-- What narrows the account's policy for one chat or one research workspace. Never another account's resource.
CREATE TABLE governance.policy_overrides (
  account_id uuid NOT NULL,
  kind text NOT NULL,
  resource_id text NOT NULL,
  document text NOT NULL,
  digest text NOT NULL,
  set_at timestamptz NOT NULL,
  set_by text NOT NULL,
  PRIMARY KEY (account_id, kind, resource_id),
  FOREIGN KEY (account_id, kind, resource_id) REFERENCES governance.account_resources (account_id, kind, id)
);

-- A run of an agent, bound when it starts: its token (as its SHA-256), the account, the resource it works in and the
-- revision of the account's policy in effect then.
CREATE TABLE governance.run_bindings (
  run_id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  kind text NOT NULL CHECK (kind IN ('chat', 'research', 'assignment', 'executive')),
  resource_kind text NOT NULL,
  resource_id text NOT NULL,
  research_session_id text,
  agent_id text NOT NULL,
  policy_revision text NOT NULL,
  started_by text NOT NULL,
  work_branch text,
  -- An employee's attempt: the work it does and the department it was dispatched in, with that department's policy
  -- revision then (the department's CURRENT one decides each later operation; this one explains the past).
  assignment_id uuid,
  mission_id uuid,
  department_id uuid,
  department_revision text,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  UNIQUE (account_id, run_id),
  CONSTRAINT run_binding_assignment CHECK ((kind = 'assignment') = (assignment_id IS NOT NULL)),
  CHECK ((kind = 'chat') = (resource_kind = 'workspace')),
  CHECK ((kind IN ('assignment', 'executive')) = (resource_kind = 'employee')),
  CHECK ((kind = 'research') = (research_session_id IS NOT NULL)),
  FOREIGN KEY (account_id, resource_kind, resource_id) REFERENCES governance.account_resources (account_id, kind, id),
  FOREIGN KEY (account_id, policy_revision) REFERENCES governance.policy_revisions (account_id, id)
);
CREATE TRIGGER run_bindings_account_fixed BEFORE UPDATE ON governance.run_bindings FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE governance.approvals (
  id text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  action text NOT NULL,
  environment text NOT NULL,
  fingerprint text NOT NULL,
  params jsonb NOT NULL,
  summary text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending', 'granted', 'rejected', 'expired', 'consumed')),
  requested_at timestamptz NOT NULL,
  requested_by text NOT NULL,
  requested_by_type text NOT NULL,
  agent_id text,
  workspace_id text,
  run_id text,
  decision_id text,
  expires_at timestamptz NOT NULL,
  decided_by text,
  -- Only a person decides an approval: never an agent, never a service, never the run that asked.
  decided_by_type text CHECK (decided_by_type IS NULL OR decided_by_type = 'human'),
  decided_at timestamptz,
  consumed_at timestamptz,
  outcome text,
  change jsonb,
  FOREIGN KEY (account_id, run_id) REFERENCES governance.run_bindings (account_id, run_id)
);
CREATE INDEX approvals_by_fingerprint ON governance.approvals (account_id, fingerprint);
CREATE INDEX approvals_by_account ON governance.approvals (account_id, requested_at DESC);
CREATE TRIGGER approvals_account_fixed BEFORE UPDATE ON governance.approvals FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE FUNCTION governance.approval_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.fingerprint IS DISTINCT FROM OLD.fingerprint OR NEW.params IS DISTINCT FROM OLD.params OR NEW.action IS DISTINCT FROM OLD.action THEN
    RAISE EXCEPTION 'an approval''s action is fixed' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.state IN ('consumed', 'rejected', 'expired') AND NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'a settled approval stays settled' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approvals_rules BEFORE UPDATE ON governance.approvals FOR EACH ROW EXECUTE FUNCTION governance.approval_rules();

CREATE TABLE governance.finding_resolutions (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  finding_id text NOT NULL,
  resolution text NOT NULL,
  note text,
  resolved_by text NOT NULL,
  resolved_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, finding_id)
);

CREATE TABLE governance.reports (
  id text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  day text NOT NULL,
  generated_at timestamptz NOT NULL,
  generated_by text NOT NULL,
  head text,
  content text NOT NULL,
  markdown text NOT NULL
);
CREATE INDEX reports_by_day ON governance.reports (account_id, day);

CREATE TABLE governance.isolation_checks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- The deployment's checks are the system account's.
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  checked_at timestamptz NOT NULL,
  state text NOT NULL,
  checks jsonb NOT NULL,
  detail text NOT NULL
);

-- THE AUDIT RECORD: one hash chain per account -- the deployment's own records are the SYSTEM account's chain. A chain's
-- head row is locked to append, so records of one chain are numbered and linked one after another whatever writes
-- them concurrently; chains of two accounts never wait for each other.
CREATE TABLE governance.audit_chains (
  id text PRIMARY KEY,
  account_id uuid NOT NULL UNIQUE REFERENCES app.accounts (id),
  head_seq bigint NOT NULL DEFAULT 0,
  head_hash text,
  CHECK (id = 'account:' || account_id::text)
);
INSERT INTO governance.audit_chains (id, account_id, head_seq, head_hash) VALUES ('account:00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 0, NULL);

CREATE TABLE governance.audit_events (
  chain_id text NOT NULL REFERENCES governance.audit_chains (id),
  seq bigint NOT NULL,
  event_id text NOT NULL UNIQUE,
  schema_version integer NOT NULL,
  event_type text NOT NULL,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  principal_id text NOT NULL,
  principal_type text NOT NULL,
  agent_id text,
  workspace_id text,
  run_id text,
  correlation_id text NOT NULL,
  causation_id text,
  policy_revision text,
  decision_id text,
  outcome text NOT NULL,
  reason_codes jsonb NOT NULL,
  evidence_refs jsonb NOT NULL,
  data jsonb NOT NULL,
  previous_hash text,
  hash text NOT NULL,
  PRIMARY KEY (chain_id, seq)
);
CREATE INDEX audit_by_type ON governance.audit_events (chain_id, event_type, seq);
CREATE INDEX audit_by_workspace ON governance.audit_events (chain_id, workspace_id, seq);
CREATE INDEX audit_by_time ON governance.audit_events (chain_id, occurred_at);
CREATE INDEX audit_by_decision ON governance.audit_events (decision_id);

CREATE FUNCTION governance.audit_never_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'an audit record is never changed' USING ERRCODE = 'P0001'; END IF;
  RAISE EXCEPTION 'an audit record is never removed' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER audit_never_updated BEFORE UPDATE OR DELETE ON governance.audit_events FOR EACH ROW EXECUTE FUNCTION governance.audit_never_changes();
CREATE TRIGGER audit_never_truncated BEFORE TRUNCATE ON governance.audit_events FOR EACH STATEMENT EXECUTE FUNCTION governance.audit_never_changes();
`;


const WORKFORCE = String.raw`
-- ===================================================================================================================
-- AI CONNECTIONS: what an account connected of Claude Code, Codex and Antigravity. Each connection has a config home of
-- its own (the CLI's login lives there); nothing here is a credential -- an API key is kept by the server's credential
-- store and named here by reference.
-- ===================================================================================================================

-- What is installed is the deployment's (the system account's).
CREATE TABLE app.runtime_installations (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  runtime text NOT NULL CHECK (runtime IN ('claude', 'codex', 'agy')),
  state text NOT NULL CHECK (state IN ('installed', 'not_installed', 'error')),
  version text,
  detail text,
  checked_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, runtime)
);

CREATE TABLE app.ai_connections (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  runtime text NOT NULL CHECK (runtime IN ('claude', 'codex', 'agy')),
  label text NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  method text NOT NULL CHECK (method IN ('subscription', 'api_key', 'cloud')),
  -- The config home, relative to the connections room: <account>/<connection>.
  home text NOT NULL UNIQUE,
  credential_ref text,
  cloud jsonb,
  auth_state text NOT NULL CHECK (auth_state IN ('connected', 'disconnected', 'auth_required', 'error')),
  reason text,
  reason_code text,
  identity text,
  -- What tells two provider identities apart (lower-cased, never shown): one identity, one account.
  identity_key text,
  catalog jsonb NOT NULL,
  capabilities jsonb NOT NULL,
  checked_at timestamptz,
  plugin_revision integer NOT NULL DEFAULT 0,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  removed_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id)
);
CREATE UNIQUE INDEX one_account_per_identity ON app.ai_connections (runtime, identity_key) WHERE identity_key IS NOT NULL AND removed_at IS NULL;
CREATE UNIQUE INDEX one_default_connection ON app.ai_connections (account_id, runtime) WHERE is_default AND removed_at IS NULL;
CREATE TRIGGER ai_connections_account_fixed BEFORE UPDATE ON app.ai_connections FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- The account owner's consent to load the Orbit plugin, per connection, use case and plugin digest.
CREATE TABLE app.plugin_grants (
  account_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  use_case text NOT NULL CHECK (use_case IN ('chat', 'employee')),
  digest text NOT NULL,
  approved boolean NOT NULL,
  decided_by text NOT NULL,
  decided_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, connection_id, use_case),
  FOREIGN KEY (account_id, connection_id) REFERENCES app.ai_connections (account_id, id) ON DELETE CASCADE
);

-- ===================================================================================================================
-- THE VIRTUAL OFFICE (workforce): offices, departments, employees and their Personal Sandboxes; missions, assignments,
-- the reservation that makes "one employee, one held assignment" a fact of the database; runs (attempts) with their
-- lease and fence; handoffs and artifacts; resources (capacity, budgets, compute reservations); the outbox journal and
-- consumers' inbox; idempotency keys; decisions (Needs me); schedules and occurrences (their deliveries: delivery.*).
-- Every row carries its account, and every child is held to its parent's account by a composite foreign key.
-- ===================================================================================================================

-- The account's office version: moved by every command that changes what the office shows (the pages' resourceVersion).
CREATE TABLE workforce.office_versions (
  account_id uuid PRIMARY KEY REFERENCES app.accounts (id),
  version bigint NOT NULL DEFAULT 0
);

-- The company of an account (its office): activated once, empty. defaults: what an employee of a runtime runs on when
-- its profile and its department leave a field to the company (execution precedence). ceo_revision: the counter its
-- CEO appointments are numbered by (the slot's own row, taken FOR UPDATE by a command that appoints).
CREATE TABLE workforce.offices (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL UNIQUE REFERENCES app.accounts (id),
  name text NOT NULL,
  defaults jsonb NOT NULL DEFAULT '{}' CONSTRAINT office_defaults_object CHECK (jsonb_typeof(defaults) = 'object'),
  ceo_revision integer NOT NULL DEFAULT 0,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT office_account_id UNIQUE (account_id, id)
);

-- defaults: its execution defaults (above the company's); manager_revision: the counter its manager appointments are
-- numbered by; responsibilities: what the department is for, in a person's words (what the CEO routes work by);
-- system_kind: server-owned stable identity for built-in departments (NULL for ordinary business departments).
CREATE TABLE workforce.departments (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  name text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  responsibilities text NOT NULL DEFAULT '' CHECK (length(responsibilities) <= 2000),
  system_kind text CHECK (system_kind IN ('SOFTWARE_FACTORY')),
  defaults jsonb NOT NULL DEFAULT '{}' CONSTRAINT department_defaults_object CHECK (jsonb_typeof(defaults) = 'object'),
  manager_revision integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  CONSTRAINT system_department_never_archived CHECK (system_kind IS NULL OR archived_at IS NULL)
);
CREATE UNIQUE INDEX department_names ON workforce.departments (account_id, lower(name)) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX one_system_department_per_kind ON workforce.departments (account_id, system_kind) WHERE system_kind IS NOT NULL;
CREATE FUNCTION workforce.system_department_protected() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.system_kind IS NOT NULL THEN
      RAISE EXCEPTION 'built-in department % (%) cannot be deleted', OLD.id, OLD.system_kind USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.system_kind IS DISTINCT FROM OLD.system_kind THEN
    RAISE EXCEPTION 'department % system_kind is immutable', OLD.id USING ERRCODE = 'P0001';
  END IF;
  IF OLD.system_kind IS NOT NULL AND NEW.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'built-in department % (%) cannot be archived', OLD.id, OLD.system_kind USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER system_department_protected BEFORE UPDATE OR DELETE ON workforce.departments FOR EACH ROW EXECUTE FUNCTION workforce.system_department_protected();

CREATE TABLE workforce.employees (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('permanent', 'assistant')),
  department_id uuid,
  manager_id uuid,
  employment text NOT NULL CHECK (employment IN ('candidate', 'probation', 'active', 'suspended', 'archived', 'deleted')),
  employment_reason text,
  profile_revision integer NOT NULL,
  resource_revision integer NOT NULL,
  connection_id uuid,
  -- A temporary assistant: when its engagement ends, the mission it serves, and the lead who engaged it (its quota).
  expires_at timestamptz,
  mission_scope uuid,
  engaged_by uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id),
  FOREIGN KEY (account_id, manager_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, connection_id) REFERENCES app.ai_connections (account_id, id),
  CONSTRAINT assistant_engaged_by FOREIGN KEY (account_id, engaged_by) REFERENCES workforce.employees (account_id, id),
  CHECK (manager_id IS NULL OR manager_id <> id),
  CHECK ((kind = 'assistant') = (expires_at IS NOT NULL)),
  CONSTRAINT assistant_engagement CHECK ((kind = 'assistant') = (engaged_by IS NOT NULL) AND (kind = 'assistant') = (mission_scope IS NOT NULL) AND engaged_by IS DISTINCT FROM id)
);
-- A lead's live assistants (its quota), and an engagement's mission (released when it ends).
CREATE INDEX assistants_by_lead ON workforce.employees (account_id, engaged_by) WHERE kind = 'assistant' AND employment NOT IN ('archived', 'deleted');
CREATE INDEX assistants_by_mission ON workforce.employees (account_id, mission_scope) WHERE kind = 'assistant' AND employment NOT IN ('archived', 'deleted');
CREATE INDEX employees_by_department ON workforce.employees (account_id, department_id) WHERE employment NOT IN ('archived', 'deleted');
CREATE TRIGGER employees_account_fixed BEFORE UPDATE ON workforce.employees FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- APPOINTMENTS: the company's authority -- its CEO, a department's manager -- held by an existing employee; never a
-- title, instructions or a profile switch. One row per appointment, kept as history: at most one INCUMBENT (active or
-- suspended) per slot and per employee, a manager a member of its own department (checked at commit), and each slot's
-- appointments numbered by a counter on the slot's own row (offices.ceo_revision, departments.manager_revision), which
-- a command takes FOR UPDATE -- two appointments of one slot take turns. An appointment never changes who, where or
-- when, and one that ended stays ended.
CREATE TABLE workforce.appointments (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  role text NOT NULL CONSTRAINT appointment_role CHECK (role IN ('ceo', 'manager')),
  department_id uuid,
  employee_id uuid NOT NULL,
  state text NOT NULL CONSTRAINT appointment_state CHECK (state IN ('active', 'suspended', 'revoked', 'replaced')),
  slot_revision integer NOT NULL CONSTRAINT appointment_slot_revision CHECK (slot_revision >= 1),
  replaces uuid,
  reason text NOT NULL DEFAULT '',
  appointed_by text NOT NULL,
  appointed_at timestamptz NOT NULL,
  ended_by text,
  ended_at timestamptz,
  end_reason text,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT appointment_account_id UNIQUE (account_id, id),
  CONSTRAINT appointment_department FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id),
  CONSTRAINT appointment_employee FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  CONSTRAINT appointment_replaces FOREIGN KEY (account_id, replaces) REFERENCES workforce.appointments (account_id, id),
  CONSTRAINT appointment_slot CHECK ((role = 'ceo') = (department_id IS NULL)),
  CONSTRAINT appointment_ended CHECK ((state IN ('revoked', 'replaced')) = (ended_at IS NOT NULL))
);
CREATE UNIQUE INDEX one_incumbent_ceo ON workforce.appointments (account_id) WHERE role = 'ceo' AND state IN ('active', 'suspended');
CREATE UNIQUE INDEX one_incumbent_manager ON workforce.appointments (account_id, department_id) WHERE role = 'manager' AND state IN ('active', 'suspended');
CREATE UNIQUE INDEX one_appointment_per_employee ON workforce.appointments (account_id, employee_id) WHERE state IN ('active', 'suspended');
CREATE UNIQUE INDEX appointment_slot_revisions ON workforce.appointments (account_id, role, department_id, slot_revision) NULLS NOT DISTINCT;
CREATE TRIGGER appointments_account_fixed BEFORE UPDATE ON workforce.appointments FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE FUNCTION workforce.appointment_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'appointment % is history: it is never deleted', OLD.id USING ERRCODE = 'P0001';
  END IF;
  IF NEW.role <> OLD.role OR NEW.department_id IS DISTINCT FROM OLD.department_id OR NEW.employee_id <> OLD.employee_id OR NEW.slot_revision <> OLD.slot_revision
     OR NEW.replaces IS DISTINCT FROM OLD.replaces OR NEW.appointed_by <> OLD.appointed_by OR NEW.appointed_at <> OLD.appointed_at THEN
    RAISE EXCEPTION 'appointment % never changes who, where or when', OLD.id USING ERRCODE = 'P0001';
  END IF;
  IF OLD.state IN ('revoked', 'replaced') THEN
    RAISE EXCEPTION 'appointment % has ended', OLD.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER appointment_fixed BEFORE UPDATE OR DELETE ON workforce.appointments FOR EACH ROW EXECUTE FUNCTION workforce.appointment_fixed();

-- DELEGATION GRANTS: what lets an employee who holds no appointment give work to colleagues -- named employees or a
-- department's members -- given by a person, revoked by its state (the row stays as history).
CREATE TABLE workforce.delegation_grants (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  employee_id uuid NOT NULL,
  target_kind text NOT NULL CONSTRAINT delegation_target_kind CHECK (target_kind IN ('employee', 'department')),
  target_employee_id uuid,
  target_department_id uuid,
  state text NOT NULL CONSTRAINT delegation_state CHECK (state IN ('active', 'revoked')),
  note text NOT NULL DEFAULT '',
  granted_by text NOT NULL,
  granted_at timestamptz NOT NULL,
  revoked_by text,
  revoked_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT delegation_account_id UNIQUE (account_id, id),
  CONSTRAINT delegation_grantee FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  CONSTRAINT delegation_target_employee FOREIGN KEY (account_id, target_employee_id) REFERENCES workforce.employees (account_id, id),
  CONSTRAINT delegation_target_department FOREIGN KEY (account_id, target_department_id) REFERENCES workforce.departments (account_id, id),
  CONSTRAINT delegation_target CHECK ((target_kind = 'employee') = (target_employee_id IS NOT NULL) AND (target_kind = 'department') = (target_department_id IS NOT NULL)),
  CONSTRAINT delegation_not_self CHECK (target_employee_id IS DISTINCT FROM employee_id),
  CONSTRAINT delegation_revoked CHECK ((state = 'revoked') = (revoked_at IS NOT NULL))
);
CREATE UNIQUE INDEX one_live_delegation ON workforce.delegation_grants (account_id, employee_id, target_kind, COALESCE(target_employee_id, target_department_id)) WHERE state = 'active';
CREATE TRIGGER delegation_grants_account_fixed BEFORE UPDATE ON workforce.delegation_grants FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- An employee's profile, one immutable revision at a time (an assignment pins the one it was claimed under).
CREATE TABLE workforce.employee_profiles (
  account_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  profile jsonb NOT NULL,
  note text NOT NULL DEFAULT '',
  based_on integer,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, employee_id, revision),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id)
);

-- An employee's resource profile (CPU, memory, storage), one immutable revision at a time (an attempt pins the one it
-- was admitted under).
CREATE TABLE workforce.employee_resources (
  account_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  profile jsonb NOT NULL,
  note text NOT NULL DEFAULT '',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, employee_id, revision),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id)
);

-- The Personal Sandbox: an employee's persistent desk, toolbox and cache (volumes with quotas), never a running
-- container. READY only once every area exists, was written to, and its enforcement level is recorded with evidence.
CREATE TABLE workforce.sandboxes (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('PROVISIONING', 'READY', 'FAILED', 'ARCHIVED', 'DELETING', 'DELETED')),
  reason text,
  provider text NOT NULL CHECK (provider IN ('container', 'process')),
  areas jsonb NOT NULL,
  desk_version integer NOT NULL DEFAULT 0,
  provision_attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  UNIQUE (account_id, employee_id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id)
);

-- What an employee keeps in its toolbox (skills and scripts it wrote), by path and hash.
CREATE TABLE workforce.toolbox_items (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('skill', 'script')),
  path text NOT NULL,
  sha256 text NOT NULL,
  size bigint NOT NULL,
  author_run_id uuid,
  state text NOT NULL CHECK (state IN ('active', 'disabled', 'removed')),
  shared_from uuid,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (account_id, employee_id, path),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id)
);

CREATE TABLE workforce.missions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  title text NOT NULL,
  goal text NOT NULL,
  state text NOT NULL CHECK (state IN ('open', 'completed', 'cancelled', 'failed')),
  created_by text NOT NULL,
  acceptance_mode text NOT NULL CHECK (acceptance_mode IN ('owner_review', 'manager_review')),
  acceptance_criteria jsonb NOT NULL,
  deliverables jsonb NOT NULL,
  research_workspace_id text,
  source_revision_ids jsonb NOT NULL,
  deadline timestamptz,
  priority integer NOT NULL DEFAULT 5,
  plan_revision integer NOT NULL DEFAULT 1,
  -- (0.8.2) A mission given from a CEO's plan of several departments: the departments the owner confirmed, each with its
  -- contribution and deliverable -- its root gives parts only to these. NULL: no such plan.
  delegation jsonb CONSTRAINT mission_delegation CHECK (delegation IS NULL OR jsonb_typeof(delegation -> 'departments') = 'array'),
  schedule_id uuid,
  occurrence_id uuid,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id)
);
CREATE INDEX missions_by_account ON workforce.missions (account_id, updated_at DESC, id);
CREATE TRIGGER missions_account_fixed BEFORE UPDATE ON workforce.missions FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE workforce.assignments (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  mission_id uuid NOT NULL,
  parent_id uuid,
  unit_key text,
  employee_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('QUEUED', 'ASSIGNED', 'RUNNING', 'WAITING_FOR_SUBORDINATES', 'ANSWERING', 'BLOCKED', 'PAUSED', 'RECOVERING', 'REVIEWING', 'AWAITING_ACCEPTANCE', 'CANCELLING', 'COMPLETED', 'CANCELLED', 'FAILED_FINAL')),
  reason text,
  waiting_on text,
  brief jsonb NOT NULL,
  execution jsonb,
  handoff_revision integer NOT NULL DEFAULT 0,
  rework_count integer NOT NULL DEFAULT 0,
  -- How many plans it gave and questions it asked (each bounded, ADR 0061 §8), and the state a pause or a block left, to
  -- return to it (a lead paused while it waits for its team waits again when resumed).
  plan_count integer NOT NULL DEFAULT 0 CONSTRAINT assignment_plan_count CHECK (plan_count >= 0),
  question_count integer NOT NULL DEFAULT 0 CONSTRAINT assignment_question_count CHECK (question_count >= 0),
  paused_from text,
  blocked_from text,
  -- What it was given to: an employee by name, a department (resolved to its manager) or the CEO, and the appointment
  -- that resolved it -- kept as it was when the work was given.
  target_kind text CONSTRAINT assignment_target_kind CHECK (target_kind IN ('employee', 'department', 'ceo')),
  target_department_id uuid,
  target_appointment_id uuid,
  target_appointment_revision integer,
  pinned jsonb,
  priority integer NOT NULL DEFAULT 5,
  eligible_at timestamptz NOT NULL,
  deadline timestamptz,
  -- Moves at every claim and attempt: a worker's write carries the fence it was given, and an older one is refused.
  fence bigint NOT NULL DEFAULT 0,
  claimed_at timestamptz,
  finished_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  -- A part's key is its lead's to name: unique among the parts of one lead (and one root per mission).
  CONSTRAINT unit_key_per_lead UNIQUE NULLS NOT DISTINCT (account_id, mission_id, parent_id, unit_key),
  CONSTRAINT assignment_target_department CHECK ((target_kind = 'department') = (target_department_id IS NOT NULL)),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, parent_id) REFERENCES workforce.assignments (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id)
);
CREATE UNIQUE INDEX one_root_per_mission ON workforce.assignments (account_id, mission_id) WHERE parent_id IS NULL;
CREATE INDEX assignments_queue ON workforce.assignments (account_id, employee_id, priority DESC, eligible_at, id) WHERE state = 'QUEUED';
CREATE INDEX assignments_by_mission ON workforce.assignments (account_id, mission_id);
CREATE INDEX assignments_by_employee ON workforce.assignments (account_id, employee_id, updated_at DESC);
-- An employee's latest accepted assignment: its next attempt waits until that one reached the desk (0.8.2).
CREATE INDEX assignments_completed ON workforce.assignments (account_id, employee_id, finished_at DESC) WHERE state = 'COMPLETED';
CREATE TRIGGER assignments_account_fixed BEFORE UPDATE ON workforce.assignments FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- THE RESERVATION: an employee holds at most ONE assignment (the primary key), an assignment is held by at most one
-- reservation, and -- checked at commit -- an assignment in a holding state has exactly the reservation of its employee,
-- and one in QUEUED or a terminal state has none. Two requests can never both take a free employee.
CREATE TABLE workforce.reservations (
  account_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  reserved_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, employee_id),
  UNIQUE (account_id, assignment_id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id)
);

CREATE FUNCTION workforce.holds_employee(state text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT state NOT IN ('QUEUED', 'COMPLETED', 'CANCELLED', 'FAILED_FINAL')
$$;

CREATE FUNCTION workforce.reservation_matches() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  aid uuid;
  acc uuid;
  a_state text;
  a_employee uuid;
  r_employee uuid;
  has_reservation boolean;
BEGIN
  IF TG_TABLE_NAME = 'assignments' THEN
    aid := NEW.id; acc := NEW.account_id;
  ELSIF TG_OP = 'DELETE' THEN
    aid := OLD.assignment_id; acc := OLD.account_id;
  ELSE
    aid := NEW.assignment_id; acc := NEW.account_id;
  END IF;
  SELECT state, employee_id INTO a_state, a_employee FROM workforce.assignments WHERE account_id = acc AND id = aid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT employee_id INTO r_employee FROM workforce.reservations WHERE account_id = acc AND assignment_id = aid;
  has_reservation := FOUND;
  IF workforce.holds_employee(a_state) AND (NOT has_reservation OR r_employee <> a_employee) THEN
    RAISE EXCEPTION 'assignment % is % without the reservation of its employee', aid, a_state USING ERRCODE = 'P0001';
  END IF;
  IF NOT workforce.holds_employee(a_state) AND has_reservation THEN
    RAISE EXCEPTION 'assignment % is % and still holds a reservation', aid, a_state USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER assignment_reservation AFTER INSERT OR UPDATE OF state, employee_id ON workforce.assignments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION workforce.reservation_matches();
CREATE CONSTRAINT TRIGGER reservation_assignment AFTER INSERT OR UPDATE OR DELETE ON workforce.reservations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION workforce.reservation_matches();

-- A HANDOVER moves an open assignment to another employee -- a person's act, never a side effect of a replaced
-- appointment -- only before or between attempts, and with a new fence (a result of the old holder's attempt is then
-- refused). The reservation moves with it (checked at commit by assignment_reservation).
CREATE FUNCTION workforce.assignment_holder_moves() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.employee_id IS DISTINCT FROM OLD.employee_id THEN
    IF OLD.state NOT IN ('QUEUED', 'ASSIGNED', 'BLOCKED', 'PAUSED', 'WAITING_FOR_SUBORDINATES') THEN
      RAISE EXCEPTION 'assignment % is % and is not handed over', OLD.id, OLD.state USING ERRCODE = 'P0001';
    END IF;
    IF workforce.holds_employee(OLD.state) AND NEW.fence <= OLD.fence THEN
      RAISE EXCEPTION 'handing assignment % over moves its fence', OLD.id USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assignment_holder_moves BEFORE UPDATE OF employee_id ON workforce.assignments FOR EACH ROW EXECUTE FUNCTION workforce.assignment_holder_moves();

-- An ACCEPTED assignment's workspace, published to its employee's desk once (this row is that "once"). The next attempt
-- of the employee is prepared only after every accepted workspace of its reached the desk, so its next work starts from
-- what was accepted (its toolbox included).
-- publishing: CLAIMED before the provider is asked -- committed first, settled by what the provider answered in a
-- transaction of its own -- so an answer that is lost (a crash, a timeout) leaves a claim that is asked again (a provider
-- answers a retry of one publish as it did), never a tree let go after it may have reached the desk. One claim per
-- employee at a time. tries and last_error: what asking it cost so far.
-- kept: the provider REFUSED it -- the desk's quota cannot hold it, the desk moved since the tree was made from it, the
-- tree holds what its own employee cannot read, or its publish failed before it wrote the desk (or the desk is frozen,
-- its employee archived) -- so the employee's next work waits until the owner publishes it again (for the quota or a
-- failure) or lets it go (0.8.2). not_published: nothing was left to publish. let_go: a person let it go, or its desk was
-- deleted. version: the claim -- what an answer of the desk is settled against.
CREATE TABLE workforce.desk_publications (
  account_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('publishing', 'published', 'kept', 'let_go', 'not_published')),
  refusal text CHECK (refusal IN ('moved', 'quota', 'unreadable', 'failed', 'no_workspace')),
  -- What the desk held once it was published: a digest of every file's path and content (sha-256, hex).
  digest text CHECK (digest ~ '^[0-9a-f]{64}$'),
  desk_version integer NOT NULL CHECK (desk_version >= 0),
  changed jsonb NOT NULL,
  changed_total integer NOT NULL CHECK (changed_total >= 0),
  reason text CHECK (length(reason) <= 1000),
  at timestamptz NOT NULL,
  -- The owner who published a kept tree (asked it again) or let it go, and when.
  decided_by text,
  decided_at timestamptz,
  tries integer NOT NULL DEFAULT 0 CHECK (tries >= 0),
  last_error text CHECK (length(last_error) <= 1000),
  version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (account_id, assignment_id),
  FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  CONSTRAINT desk_publication_digest CHECK ((state = 'published') = (digest IS NOT NULL)),
  CONSTRAINT desk_publication_reason CHECK ((refusal IS NULL) = (reason IS NULL)),
  CONSTRAINT desk_publication_decided CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CONSTRAINT desk_publication_tried CHECK (state = 'publishing' OR last_error IS NULL),
  CONSTRAINT desk_publication_refusal CHECK (
    (state = 'publishing' AND refusal IS NULL AND decided_by IS NULL)
    OR (state = 'publishing' AND refusal IN ('quota', 'failed') AND decided_by IS NOT NULL)
    OR (state = 'kept' AND refusal IN ('moved', 'quota', 'unreadable', 'failed') AND decided_by IS NULL)
    OR (state = 'let_go' AND decided_by IS NOT NULL)
    OR (state = 'not_published' AND refusal = 'no_workspace' AND decided_by IS NULL)
    OR (state = 'published' AND refusal IS NULL AND decided_by IS NULL)
    OR (state = 'published' AND refusal IN ('quota', 'failed') AND decided_by IS NOT NULL))
);
CREATE INDEX desk_publications_held ON workforce.desk_publications (account_id, employee_id) WHERE state IN ('publishing', 'kept');
CREATE UNIQUE INDEX desk_publications_one_claim ON workforce.desk_publications (account_id, employee_id) WHERE state = 'publishing';
CREATE TRIGGER desk_publications_account_fixed BEFORE UPDATE ON workforce.desk_publications FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- A RUN: one attempt of an assignment, from the durable intent (requested) to its end. Its lease says which worker
-- drives it and until when; its fence is the assignment's at the attempt, and a result under an older fence is refused.
CREATE TABLE workforce.runs (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  attempt_no integer NOT NULL CHECK (attempt_no >= 1),
  state text NOT NULL CHECK (state IN ('requested', 'waiting_for_resources', 'unschedulable', 'starting', 'running', 'succeeded', 'failed', 'interrupted', 'cancelled', 'unknown')),
  dispatch_key text NOT NULL UNIQUE,
  fence bigint NOT NULL,
  lease_owner text,
  lease_until timestamptz,
  heartbeat_at timestamptz,
  requested jsonb NOT NULL,
  resolved jsonb,
  observed jsonb,
  resource_revision integer,
  resources jsonb,
  usage jsonb,
  model_usage jsonb,
  sandbox jsonb,
  sandbox_handle jsonb,
  waiting_reason text,
  waiting_since timestamptz,
  priority integer NOT NULL DEFAULT 5,
  stop_requested text,
  -- Why this attempt was started: claimed, a revision, an answer, a question of its team to answer, its team to review,
  -- a resume, a retry.
  wake_reason text,
  -- The same, typed when it is asked for, and the class admission orders it by (contracts/scheduling.ts): written once,
  -- never changed.
  purpose text NOT NULL CHECK (purpose IN ('work', 'review', 'integration', 'answer', 'revision', 'information', 'resume', 'retry', 'recovery')),
  scheduling_class text NOT NULL CHECK (scheduling_class IN ('SECURITY_RECOVERY', 'REVIEW', 'REVISION_UNBLOCK', 'FINALIZATION_PUBLICATION', 'EXISTING_WORK_CONTINUATION', 'NEW_WORK', 'BACKGROUND')),
  started_at timestamptz,
  ended_at timestamptz,
  detail text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  UNIQUE (account_id, assignment_id, attempt_no),
  FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id)
);
CREATE UNIQUE INDEX one_live_run ON workforce.runs (account_id, assignment_id) WHERE state IN ('requested', 'waiting_for_resources', 'unschedulable', 'starting', 'running', 'unknown');
CREATE INDEX runs_pending ON workforce.runs (waiting_since, id) WHERE state IN ('requested', 'waiting_for_resources', 'unschedulable');
CREATE INDEX runs_active ON workforce.runs (lease_until) WHERE state IN ('starting', 'running', 'unknown');
CREATE TRIGGER runs_account_fixed BEFORE UPDATE ON workforce.runs FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- What one run held of the account's and the host's compute (and scratch), from admission until its containers are
-- verified gone.
CREATE TABLE workforce.compute_reservations (
  account_id uuid NOT NULL,
  run_id uuid NOT NULL,
  cpu_millis integer NOT NULL CHECK (cpu_millis > 0),
  memory_mib integer NOT NULL CHECK (memory_mib > 0),
  scratch_mib integer NOT NULL CHECK (scratch_mib >= 0),
  model_plane jsonb NOT NULL,
  reserved_at timestamptz NOT NULL,
  released_at timestamptz,
  release_reason text,
  PRIMARY KEY (account_id, run_id),
  FOREIGN KEY (account_id, run_id) REFERENCES workforce.runs (account_id, id)
);
CREATE INDEX compute_held ON workforce.compute_reservations (account_id) WHERE released_at IS NULL;

-- A CONVERSATION RUN (Execution, ADR 0062): one bounded inference of an employee with no tool -- the CEO answering in
-- CEO Chat -- admitted by the same pass as the attempts (the host's and the account's compute, the account's
-- concurrency) and never at the same time as another run of its employee: an attempt waits for it, and it for an
-- attempt. It holds its compute from admission until its process is gone (released_at), and a lease names the process
-- that drives it: one whose lease ran out is interrupted, never run again.
CREATE TABLE workforce.conversation_runs (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('requested', 'waiting', 'starting', 'running', 'succeeded', 'failed', 'interrupted', 'cancelled')),
  requested jsonb NOT NULL,
  priority integer NOT NULL DEFAULT 5,
  cpu_millis integer,
  memory_mib integer,
  reserved_at timestamptz,
  released_at timestamptz,
  lease_owner text,
  lease_until timestamptz,
  stop_requested text,
  waiting_reason text,
  waiting_since timestamptz NOT NULL,
  started_at timestamptz,
  ended_at timestamptz,
  detail text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  CONSTRAINT conversation_run_reserved CHECK ((reserved_at IS NULL) = (cpu_millis IS NULL) AND (cpu_millis IS NULL) = (memory_mib IS NULL))
);
CREATE UNIQUE INDEX one_live_conversation_run ON workforce.conversation_runs (account_id, employee_id) WHERE state IN ('starting', 'running');
CREATE INDEX conversation_runs_pending ON workforce.conversation_runs (waiting_since, id) WHERE state IN ('requested', 'waiting');
CREATE INDEX conversation_runs_live ON workforce.conversation_runs (lease_until) WHERE state IN ('starting', 'running');
CREATE TRIGGER conversation_runs_account_fixed BEFORE UPDATE ON workforce.conversation_runs FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- What the host can give employee containers: the SYSTEM account's one row. The admission pass locks it.
CREATE TABLE workforce.capacity (
  account_id uuid PRIMARY KEY REFERENCES app.accounts (id),
  source text NOT NULL CHECK (source IN ('detected', 'configured', 'unknown')),
  total jsonb NOT NULL,
  headroom jsonb NOT NULL,
  usable jsonb NOT NULL,
  storage jsonb NOT NULL,
  checked_at timestamptz,
  version integer NOT NULL DEFAULT 1
);

-- An account's budget and the counters of what its attempts hold now (moved only under this row's lock).
CREATE TABLE workforce.budgets (
  account_id uuid PRIMARY KEY REFERENCES app.accounts (id),
  cpu_millis bigint NOT NULL CHECK (cpu_millis >= 0),
  memory_mib bigint NOT NULL CHECK (memory_mib >= 0),
  storage_mib bigint NOT NULL CHECK (storage_mib >= 0),
  max_concurrent integer NOT NULL CHECK (max_concurrent >= 0),
  per_employee jsonb NOT NULL,
  authorized jsonb NOT NULL,
  reserved_cpu_millis bigint NOT NULL DEFAULT 0 CHECK (reserved_cpu_millis >= 0),
  reserved_memory_mib bigint NOT NULL DEFAULT 0 CHECK (reserved_memory_mib >= 0),
  running integer NOT NULL DEFAULT 0 CHECK (running >= 0),
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1
);

-- Storage per category and owner: what is committed (a quota) and what is used (measured), with how it is enforced.
CREATE TABLE workforce.storage_usage (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  category text NOT NULL CHECK (category IN ('desk', 'cache', 'team', 'scratch', 'artifacts', 'research', 'logs', 'repositories')),
  owner_ref text NOT NULL,
  committed_mib bigint NOT NULL DEFAULT 0 CHECK (committed_mib >= 0),
  used_mib bigint,
  level text CHECK (level IN ('HARD_ENFORCED', 'SOFT_MONITORED', 'UNSUPPORTED')),
  evidence text,
  measured_at timestamptz,
  PRIMARY KEY (account_id, category, owner_ref)
);

-- Every connection an employee run opened through the egress proxy, and how much went each way.
CREATE TABLE workforce.run_connections (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL,
  run_id uuid NOT NULL,
  host text NOT NULL,
  port integer NOT NULL,
  verdict text NOT NULL CHECK (verdict IN ('allowed', 'refused', 'limited')),
  reason text,
  bytes_in bigint NOT NULL DEFAULT 0,
  bytes_out bigint NOT NULL DEFAULT 0,
  opened_at timestamptz NOT NULL,
  closed_at timestamptz,
  FOREIGN KEY (account_id, run_id) REFERENCES workforce.runs (account_id, id)
);
CREATE INDEX run_connections_by_run ON workforce.run_connections (account_id, run_id, id);

-- HANDOFFS: what an employee hands in, one immutable revision at a time; at most one is accepted per assignment.
CREATE TABLE workforce.handoffs (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  run_id uuid,
  revision integer NOT NULL CHECK (revision >= 1),
  digest text NOT NULL,
  summary text NOT NULL,
  status text NOT NULL CHECK (status IN ('submitted', 'revision_requested', 'accepted', 'superseded')),
  claims jsonb NOT NULL,
  missing jsonb NOT NULL,
  submission_key text NOT NULL,
  submitted_by text NOT NULL,
  submitted_at timestamptz NOT NULL,
  review jsonb,
  UNIQUE (account_id, id),
  UNIQUE (account_id, assignment_id, revision),
  UNIQUE (account_id, submission_key),
  FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id)
);
CREATE UNIQUE INDEX one_acceptance ON workforce.handoffs (account_id, assignment_id) WHERE status = 'accepted';
-- A hand-in is kept as it was handed in: its content never changes, and a reviewed one keeps its status (v1 asked to
-- revise stays so beside v2 accepted).
CREATE FUNCTION workforce.handoff_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.assignment_id <> OLD.assignment_id OR NEW.revision <> OLD.revision OR NEW.digest <> OLD.digest OR NEW.summary <> OLD.summary OR NEW.claims <> OLD.claims
     OR NEW.missing <> OLD.missing OR NEW.run_id IS DISTINCT FROM OLD.run_id OR NEW.submission_key <> OLD.submission_key OR NEW.submitted_by <> OLD.submitted_by OR NEW.submitted_at <> OLD.submitted_at THEN
    RAISE EXCEPTION 'hand-in % is kept as it was handed in', OLD.id USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status <> OLD.status AND OLD.status <> 'submitted' THEN
    RAISE EXCEPTION 'hand-in % was reviewed: its status stays %', OLD.id, OLD.status USING ERRCODE = 'P0001';
  END IF;
  IF NEW.review IS DISTINCT FROM OLD.review AND OLD.review IS NOT NULL THEN
    RAISE EXCEPTION 'hand-in % keeps the review it was given', OLD.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER handoff_fixed BEFORE UPDATE ON workforce.handoffs FOR EACH ROW EXECUTE FUNCTION workforce.handoff_fixed();

-- The bytes of artifacts, by content: counted once per account (never deduplicated across accounts).
CREATE TABLE workforce.blobs (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size bigint NOT NULL CHECK (size >= 0),
  refcount integer NOT NULL DEFAULT 0 CHECK (refcount >= 0),
  stored_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, sha256)
);

CREATE TABLE workforce.artifacts (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  handoff_id uuid NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('deliverable', 'attachment')),
  media_type text NOT NULL,
  size bigint NOT NULL,
  sha256 text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  UNIQUE (account_id, handoff_id, name),
  FOREIGN KEY (account_id, handoff_id) REFERENCES workforce.handoffs (account_id, id),
  FOREIGN KEY (account_id, sha256) REFERENCES workforce.blobs (account_id, sha256)
);
CREATE FUNCTION workforce.artifact_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'artifact % is part of a hand-in: it never changes', OLD.id USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER artifact_fixed BEFORE UPDATE ON workforce.artifacts FOR EACH ROW EXECUTE FUNCTION workforce.artifact_fixed();

-- NEEDS ME: what waits for a person's decision, pinned to the version it was raised against.
CREATE TABLE workforce.decisions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('acceptance', 'information', 'external_action', 'reconciliation', 'delivery_channel', 'unschedulable', 'blocked', 'report', 'desk_publication', 'record_publication')),
  state text NOT NULL CHECK (state IN ('open', 'resolved', 'expired', 'withdrawn')),
  mission_id uuid NOT NULL,
  assignment_id uuid,
  run_id uuid,
  delivery_id uuid,
  title text NOT NULL,
  reason text NOT NULL,
  waiting text,
  deadline timestamptz,
  pin jsonb NOT NULL,
  dedup_key text NOT NULL,
  created_at timestamptz NOT NULL,
  resolved_at timestamptz,
  resolution text,
  resolved_by text,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id)
);
CREATE UNIQUE INDEX one_open_decision ON workforce.decisions (account_id, dedup_key) WHERE state = 'open';
CREATE INDEX decisions_open ON workforce.decisions (account_id, created_at DESC) WHERE state = 'open';

-- THE OUTBOX JOURNAL: integration events written in the transaction of the change they report. A consumer records each
-- event it handled in its inbox, in the transaction of its own effect: delivered at least once, applied once.
CREATE TABLE workforce.events (
  seq bigint GENERATED ALWAYS AS IDENTITY,
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  type text NOT NULL,
  schema_version integer NOT NULL,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  aggregate_version integer NOT NULL,
  ordinal integer NOT NULL,
  actor text NOT NULL,
  occurred_at timestamptz NOT NULL,
  correlation_id text NOT NULL,
  causation_id text,
  mission_id uuid,
  payload jsonb NOT NULL,
  UNIQUE (aggregate_id, aggregate_version, ordinal)
);
CREATE INDEX events_by_seq ON workforce.events (seq);
CREATE INDEX events_by_mission ON workforce.events (account_id, mission_id, seq) WHERE mission_id IS NOT NULL;

CREATE TABLE workforce.consumer_inbox (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  consumer_id text NOT NULL,
  event_id uuid NOT NULL REFERENCES workforce.events (id),
  processed_at timestamptz NOT NULL,
  -- 'done', or 'dead': it failed every retry (its reason kept) and is set aside for a person.
  outcome text NOT NULL DEFAULT 'done' CHECK (outcome IN ('done', 'dead')),
  error text,
  attempts integer NOT NULL DEFAULT 1,
  PRIMARY KEY (consumer_id, event_id)
);

-- A command with a side effect answers the same result to the same key and request, and a conflict to the same key and
-- another request.
CREATE TABLE workforce.idempotency_keys (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  actor text NOT NULL,
  operation text NOT NULL,
  key text NOT NULL,
  request_digest text NOT NULL,
  status_code integer NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, actor, operation, key)
);

-- A mission's team rooms: the shared workbench of the assignments of one mission, one per data domain (never evidence).
-- A team room is per mission AND per data domain (room_key): the members of one department working on a mission share
-- theirs (department:<id>, the department at dispatch); the employees of no department share the company's (company).
-- An attempt mounts the room of its own key alone, so nothing of one department's working files reaches another's
-- attempts: what crosses departments is a hand-in, shared on purpose (data_shares).
CREATE TABLE workforce.team_rooms (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  mission_id uuid NOT NULL,
  room_key text NOT NULL,
  department_id uuid,
  quota_mib integer NOT NULL CHECK (quota_mib > 0),
  state text NOT NULL CHECK (state IN ('open', 'frozen')),
  created_at timestamptz NOT NULL,
  frozen_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  CONSTRAINT one_room_per_key UNIQUE (account_id, mission_id, room_key),
  CONSTRAINT team_room_key CHECK (room_key = 'company' OR room_key ~ '^department:[0-9a-f-]{36}$'),
  CONSTRAINT team_room_key_department CHECK ((room_key = 'company') = (department_id IS NULL)),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  CONSTRAINT team_room_department FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id)
);

-- What changed in a team room, and which attempt changed it: read from the room after every attempt that had it (an
-- attempt's changes are the difference between the room before and after it). A row per change; null sha: removed.
CREATE TABLE workforce.team_room_changes (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL,
  room_id uuid NOT NULL,
  path text NOT NULL,
  sha256 text,
  size bigint,
  run_id uuid,
  assignment_id uuid,
  employee_id uuid,
  changed_at timestamptz NOT NULL,
  FOREIGN KEY (account_id, room_id) REFERENCES workforce.team_rooms (account_id, id)
);
CREATE INDEX team_room_changes_by_room ON workforce.team_room_changes (account_id, room_id, path, seq);

-- WHAT THE COMPANY'S EMPLOYEES MAY USE (0.8.2). Read live by ONE resolver (contexts/workforce/domain/access.ts), in
-- one order: the company's mandatory restrictions and ceiling, its default, the employee's department, the employee's
-- own restriction or exception -- never copied into the employees below, so a new employee holds its department's access
-- at once and a transferred one loses the old department's.
--
-- workforce.repository_catalog: the repositories the company registered, each as its connector listed it then (one
-- entry per repository; archived, nobody holds it and its rules are gone). Registering grants nobody anything.
CREATE TABLE workforce.repository_catalog (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  source text NOT NULL CHECK (source IN ('github', 'azure')),
  external_id text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 300),
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 600),
  owner text NOT NULL,
  project text,
  name text NOT NULL,
  default_branch text,
  registered_by text NOT NULL,
  registered_at timestamptz NOT NULL,
  archived_by text,
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  UNIQUE (account_id, source, external_id),
  CHECK ((archived_by IS NULL) = (archived_at IS NULL))
);
CREATE TRIGGER repository_catalog_account_fixed BEFORE UPDATE ON workforce.repository_catalog FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- workforce.access_rules: one rule per scope and resource -- the company's (its default for everybody, its ceiling, the
-- branches it protects), a department's, an employee's (a restriction, or an exception up to the ceiling). A resource is
-- a catalog entry, an MCP server the account registered, or a mailbox connection. A rule that says nothing (INHERIT and
-- no branches) is never kept: the row goes, and the audit keeps what it was.
CREATE TABLE workforce.access_rules (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  scope text NOT NULL CHECK (scope IN ('company', 'department', 'employee')),
  department_id uuid,
  employee_id uuid,
  resource_kind text NOT NULL CHECK (resource_kind IN ('repository', 'mcp_server', 'mailbox', 'database', 'pipeline', 'environment')),
  resource_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('INHERIT', 'NO_ACCESS', 'READ_ONLY', 'READ_WRITE')),
  ceiling text CHECK (ceiling IN ('NO_ACCESS', 'READ_ONLY', 'READ_WRITE')),
  branches text[] NOT NULL DEFAULT '{}' CHECK (cardinality(branches) <= 20 AND array_position(branches, NULL) IS NULL),
  set_by text NOT NULL,
  set_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  CHECK ((scope = 'department') = (department_id IS NOT NULL)),
  CHECK ((scope = 'employee') = (employee_id IS NOT NULL)),
  CHECK (scope = 'company' OR ceiling IS NULL),
  CHECK (scope <> 'company' OR mode <> 'INHERIT'),
  CHECK (mode <> 'INHERIT' OR cardinality(branches) > 0),
  CHECK (resource_kind = 'repository' OR cardinality(branches) = 0)
);
CREATE UNIQUE INDEX access_rules_one ON workforce.access_rules (account_id, scope, coalesce(department_id, employee_id, '00000000-0000-0000-0000-000000000000'::uuid), resource_kind, resource_id);
CREATE INDEX access_rules_by_resource ON workforce.access_rules (account_id, resource_kind, resource_id);
CREATE TRIGGER access_rules_account_fixed BEFORE UPDATE ON workforce.access_rules FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- workforce.mission_repositories: the repositories a mission's work may clone, each a catalog entry at a branch (null:
-- its default branch), in the order asked -- what its attempts are handed, within what their employee may read when they
-- start.
CREATE TABLE workforce.mission_repositories (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  mission_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  repository_id uuid NOT NULL,
  branch text CHECK (length(branch) BETWEEN 1 AND 200),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, mission_id, position),
  UNIQUE (account_id, mission_id, repository_id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, repository_id) REFERENCES workforce.repository_catalog (account_id, id)
);
CREATE INDEX mission_repositories_by_repository ON workforce.mission_repositories (account_id, repository_id);
CREATE TRIGGER mission_repositories_account_fixed BEFORE UPDATE ON workforce.mission_repositories FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- SCHEDULES: the rule that makes recurring work, its revisions, and the periods it made (one per period).
CREATE TABLE workforce.schedules (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  name text NOT NULL,
  rule jsonb NOT NULL,
  employee_id uuid NOT NULL,
  template jsonb NOT NULL,
  recipients jsonb NOT NULL,
  missed_policy text NOT NULL CHECK (missed_policy IN ('catch_up_latest', 'catch_up_each', 'skip')),
  catch_up_limit integer NOT NULL CHECK (catch_up_limit BETWEEN 1 AND 8),
  state text NOT NULL CHECK (state IN ('active', 'paused')),
  revision integer NOT NULL DEFAULT 1,
  next_due_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id)
);
CREATE INDEX schedules_due ON workforce.schedules (next_due_at) WHERE state = 'active';

CREATE TABLE workforce.schedule_revisions (
  account_id uuid NOT NULL,
  schedule_id uuid NOT NULL,
  revision integer NOT NULL,
  document jsonb NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, schedule_id, revision),
  FOREIGN KEY (account_id, schedule_id) REFERENCES workforce.schedules (account_id, id)
);

CREATE TABLE workforce.occurrences (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  schedule_id uuid NOT NULL,
  period_key text NOT NULL,
  due_at timestamptz NOT NULL,
  schedule_revision integer NOT NULL,
  state text NOT NULL CHECK (state IN ('created', 'skipped')),
  mission_id uuid,
  reason text,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  UNIQUE (account_id, schedule_id, period_key),
  FOREIGN KEY (account_id, schedule_id) REFERENCES workforce.schedules (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id)
);

-- An INCUMBENT appointment (active or suspended) stays true to its employee and its slot, checked at commit whatever
-- changed: its employee is in the office (not archived or deleted), a manager is a member of its department, which is
-- not archived, and the CEO belongs to no department. A move, an archive or an appointment that would break it is
-- refused whole.
CREATE FUNCTION workforce.appointment_matches() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  bad uuid;
BEGIN
  SELECT a.id INTO bad
  FROM workforce.appointments a
  JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id
  LEFT JOIN workforce.departments d ON d.account_id = a.account_id AND d.id = a.department_id
  WHERE a.account_id = NEW.account_id
    AND a.state IN ('active', 'suspended')
    AND (e.employment IN ('archived', 'deleted') OR (a.role = 'manager' AND (e.department_id IS DISTINCT FROM a.department_id OR d.archived_at IS NOT NULL))
         OR (a.role = 'ceo' AND e.department_id IS NOT NULL))
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'appointment % no longer matches its employee or its department', bad USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER appointment_holds AFTER INSERT OR UPDATE ON workforce.appointments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION workforce.appointment_matches();
CREATE CONSTRAINT TRIGGER employee_appointment_holds AFTER UPDATE OF department_id, employment ON workforce.employees DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION workforce.appointment_matches();
CREATE CONSTRAINT TRIGGER department_appointment_holds AFTER UPDATE OF archived_at ON workforce.departments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION workforce.appointment_matches();

-- WHAT A LEAD SHARES WITH A PART OF ITS TEAM, on purpose: a source revision of the mission it holds itself, or the
-- ACCEPTED hand-in of a part this one waits for -- its summary, or in full. Recorded with what, to whom and from where;
-- revoked by its state. Nothing else of one part reaches another (each attempt's inputs are worked out from this).
CREATE TABLE workforce.data_shares (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  mission_id uuid NOT NULL,
  recipient_assignment_id uuid NOT NULL,
  lead_assignment_id uuid NOT NULL,
  kind text NOT NULL CONSTRAINT data_share_kind CHECK (kind IN ('source', 'handoff')),
  source_revision_id text,
  origin_assignment_id uuid,
  mode text NOT NULL CONSTRAINT data_share_mode CHECK (mode IN ('summary', 'full')),
  shared_by text NOT NULL,
  created_at timestamptz NOT NULL,
  revoked_by text,
  revoked_at timestamptz,
  CONSTRAINT data_share_account_id UNIQUE (account_id, id),
  CONSTRAINT data_share_mission FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  CONSTRAINT data_share_recipient FOREIGN KEY (account_id, recipient_assignment_id) REFERENCES workforce.assignments (account_id, id),
  CONSTRAINT data_share_lead FOREIGN KEY (account_id, lead_assignment_id) REFERENCES workforce.assignments (account_id, id),
  CONSTRAINT data_share_origin FOREIGN KEY (account_id, origin_assignment_id) REFERENCES workforce.assignments (account_id, id),
  CONSTRAINT data_share_ref CHECK ((kind = 'source') = (source_revision_id IS NOT NULL) AND (kind = 'handoff') = (origin_assignment_id IS NOT NULL))
);
CREATE INDEX data_shares_by_recipient ON workforce.data_shares (account_id, recipient_assignment_id) WHERE revoked_at IS NULL;

-- WHAT ONE ATTEMPT WAS GIVEN TO READ, and why each (its mission, a share, supervision of its parts, a repository): written
-- before the attempt starts; the input reader serves an attempt only what its own manifest names.
CREATE TABLE workforce.attempt_inputs (
  account_id uuid NOT NULL,
  run_id uuid NOT NULL,
  name text NOT NULL,
  store_path text NOT NULL,
  origin text NOT NULL CONSTRAINT attempt_input_origin CHECK (origin IN ('mission', 'share', 'supervision', 'repository')),
  ref text,
  staged_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, run_id, name),
  CONSTRAINT attempt_input_run FOREIGN KEY (account_id, run_id) REFERENCES workforce.runs (account_id, id)
);
CREATE INDEX attempt_inputs_by_path ON workforce.attempt_inputs (account_id, run_id, store_path);

-- A QUESTION one assignment asked (ADR 0061 §8): a part asks its LEAD (the assignment it is a part of); the root asks the
-- person who gave the work. A lead answers it, or moves it one level up saying why; the owner is asked only at the root,
-- or for what is a person's (human_decision, beyond_authority, deadline, unanswered). One open question per asker; it is
-- answered once (the asker resumes once), or withdrawn with its asker's end.
CREATE TABLE workforce.clarifications (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  mission_id uuid NOT NULL,
  asker_assignment_id uuid NOT NULL,
  asker_fence bigint NOT NULL,
  question text NOT NULL CONSTRAINT clarification_question CHECK (length(question) BETWEEN 1 AND 4000),
  addressee text NOT NULL CONSTRAINT clarification_addressee CHECK (addressee IN ('lead', 'owner')),
  addressee_assignment_id uuid,
  kind text NOT NULL CONSTRAINT clarification_kind CHECK (kind IN ('information', 'human_decision', 'beyond_authority', 'deadline', 'unanswered')),
  state text NOT NULL CONSTRAINT clarification_state CHECK (state IN ('open', 'answered', 'withdrawn')),
  answer text,
  answered_by text,
  answered_at timestamptz,
  -- How often its addressee now was woken for it without answering (WORKFORCE_LIMITS.answerWakes).
  wakes integer NOT NULL DEFAULT 0 CONSTRAINT clarification_wakes CHECK (wakes >= 0),
  due_at timestamptz,
  asked_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT clarification_account_id UNIQUE (account_id, id),
  CONSTRAINT clarification_to_lead CHECK ((addressee = 'lead') = (addressee_assignment_id IS NOT NULL)),
  CONSTRAINT clarification_answered CHECK ((state = 'answered') = (answer IS NOT NULL AND answered_at IS NOT NULL)),
  CONSTRAINT clarification_mission FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  CONSTRAINT clarification_asker FOREIGN KEY (account_id, asker_assignment_id) REFERENCES workforce.assignments (account_id, id),
  CONSTRAINT clarification_lead FOREIGN KEY (account_id, addressee_assignment_id) REFERENCES workforce.assignments (account_id, id)
);
CREATE UNIQUE INDEX one_open_clarification ON workforce.clarifications (account_id, asker_assignment_id) WHERE state = 'open';
CREATE INDEX clarifications_to_lead ON workforce.clarifications (account_id, addressee_assignment_id) WHERE state = 'open';
CREATE TRIGGER clarifications_account_fixed BEFORE UPDATE ON workforce.clarifications FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- Every hop of a question, appended (never changed): to whom it went, why and when.
CREATE TABLE workforce.clarification_routes (
  account_id uuid NOT NULL,
  clarification_id uuid NOT NULL,
  seq integer NOT NULL CONSTRAINT clarification_route_seq CHECK (seq >= 1),
  addressee text NOT NULL CONSTRAINT clarification_route_addressee CHECK (addressee IN ('lead', 'owner')),
  addressee_assignment_id uuid,
  why text NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (account_id, clarification_id, seq),
  CONSTRAINT clarification_route_of FOREIGN KEY (account_id, clarification_id) REFERENCES workforce.clarifications (account_id, id)
);
CREATE FUNCTION workforce.route_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a question''s route is appended, never changed' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER clarification_route_fixed BEFORE UPDATE OR DELETE ON workforce.clarification_routes FOR EACH ROW EXECUTE FUNCTION workforce.route_fixed();

-- A DEPARTMENT'S POLICY: what one department decides for its employees' work, inside what the company delegated to it
-- (governance-core department.ts). Its revisions mirror the company's -- DRAFT, VALIDATED, PUBLISHED, SUPERSEDED or
-- DISCARDED; one PUBLISHED per department; a published one never changes (the same trigger) -- numbered per department
-- from its head row, and each publication names the company revision it was confirmed against. A department with no
-- published policy inherits the company's.
CREATE TABLE governance.department_policy_heads (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  department_id uuid NOT NULL,
  last_revision integer NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, department_id),
  CONSTRAINT department_policy_head_department FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id)
);

CREATE TABLE governance.department_policy_revisions (
  id text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  department_id uuid NOT NULL,
  revision integer,
  state text NOT NULL CONSTRAINT department_policy_state CHECK (state IN ('DRAFT', 'VALIDATED', 'PUBLISHED', 'SUPERSEDED', 'DISCARDED')),
  document text NOT NULL,
  digest text NOT NULL,
  name text NOT NULL,
  risk text,
  source text NOT NULL,
  based_on text,
  authors jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  created_by text NOT NULL,
  updated_at timestamptz NOT NULL,
  confirmed_digest text,
  confirmed_base text,
  confirmed_company_base text,
  confirmed_risk text,
  confirmed_by text,
  confirmed_at timestamptz,
  published_at timestamptz,
  published_by text,
  superseded_at timestamptz,
  CONSTRAINT department_policy_account_id UNIQUE (account_id, id),
  CONSTRAINT department_policy_numbers UNIQUE (account_id, department_id, revision),
  CONSTRAINT department_policy_department FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id)
);
CREATE UNIQUE INDEX one_department_policy_in_effect ON governance.department_policy_revisions (account_id, department_id) WHERE state = 'PUBLISHED';
CREATE TRIGGER department_policy_revisions_account_fixed BEFORE UPDATE ON governance.department_policy_revisions FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE TRIGGER department_policy_revisions_published BEFORE UPDATE OR DELETE ON governance.department_policy_revisions FOR EACH ROW EXECUTE FUNCTION governance.published_never_changes();
CREATE FUNCTION governance.department_policy_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.department_id IS DISTINCT FROM OLD.department_id THEN
    RAISE EXCEPTION 'a department policy revision never moves to another department' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER department_policy_revisions_fixed BEFORE UPDATE ON governance.department_policy_revisions FOR EACH ROW EXECUTE FUNCTION governance.department_policy_fixed();
ALTER TABLE governance.run_bindings ADD CONSTRAINT run_binding_department_revision FOREIGN KEY (account_id, department_revision) REFERENCES governance.department_policy_revisions (account_id, id);
`;

const EXECUTIVE = String.raw`
-- ===================================================================================================================
-- CEO CHAT (executive, ADR 0062): the company owner's conversations with the AI CEO. A conversation is the company's,
-- never a CEO's; a CEO message keeps the employee, the appointment and the revision it answered under; a turn is one
-- answer, by the CEO in office when it was asked, run as a conversation run (workforce.conversation_runs); a mission given
-- from a conversation is linked to it and to the message it came from. A conversation's events are its own journal,
-- numbered by its last_seq and replayed to a client that reconnects.
-- ===================================================================================================================
CREATE SCHEMA executive;

CREATE TABLE executive.conversations (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  office_id uuid NOT NULL,
  title text NOT NULL,
  created_by_user uuid NOT NULL REFERENCES app.users (id),
  last_seq bigint NOT NULL DEFAULT 0,
  next_position bigint NOT NULL DEFAULT 1,
  messages integer NOT NULL DEFAULT 0,
  last_message_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT conversation_account_id UNIQUE (account_id, id),
  FOREIGN KEY (account_id, office_id) REFERENCES workforce.offices (account_id, id)
);
CREATE INDEX conversations_recent ON executive.conversations (account_id, last_message_at DESC NULLS LAST, id);
CREATE TRIGGER conversations_account_fixed BEFORE UPDATE ON executive.conversations FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- A message: the owner's (its user), the CEO's (its employee, appointment and revision: kept when the CEO changes), or
-- Orbit's records (a report, a notice). Its words are written once; only a proposal's state and its mission move.
CREATE TABLE executive.messages (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  position bigint NOT NULL CHECK (position >= 1),
  role text NOT NULL CHECK (role IN ('owner', 'ceo', 'system')),
  author_name text NOT NULL,
  user_id uuid REFERENCES app.users (id),
  employee_id uuid,
  appointment_id uuid,
  appointment_revision integer,
  text text NOT NULL,
  partial boolean NOT NULL DEFAULT false,
  model text,
  effort text,
  report jsonb,
  proposal jsonb,
  proposal_state text CHECK (proposal_state IN ('open', 'given', 'dismissed')),
  proposal_note text,
  -- (0.8.2) What a CEO's answer is (domain/intent.ts): its kind, the records, missions and departments it names (their
  -- labels mapped to what they name), and a mission plan's problems and route as found when it was kept.
  intent jsonb,
  mission_id uuid,
  turn_id uuid,
  notice_key text,
  created_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT message_account_id UNIQUE (account_id, id),
  CONSTRAINT message_position UNIQUE (conversation_id, position),
  FOREIGN KEY (account_id, conversation_id) REFERENCES executive.conversations (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, appointment_id) REFERENCES workforce.appointments (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  CONSTRAINT message_owner CHECK ((role = 'owner') = (user_id IS NOT NULL)),
  CONSTRAINT message_ceo CHECK ((role = 'ceo') = (employee_id IS NOT NULL AND appointment_id IS NOT NULL AND appointment_revision IS NOT NULL)),
  CONSTRAINT message_report CHECK (report IS NULL OR role = 'system'),
  CONSTRAINT message_proposal CHECK ((proposal IS NULL) = (proposal_state IS NULL) AND (proposal IS NULL OR role = 'ceo')),
  CONSTRAINT message_intent CHECK (intent IS NULL OR (role = 'ceo' AND jsonb_typeof(intent) = 'object'))
);
CREATE UNIQUE INDEX one_notice ON executive.messages (account_id, notice_key) WHERE notice_key IS NOT NULL;
CREATE TRIGGER messages_account_fixed BEFORE UPDATE ON executive.messages FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- A TURN: one answer of the CEO to the owner's messages since its last one -- by the CEO in office when they were sent
-- (its appointment and revision: a CEO replaced before it ran does not answer for the new one, nor the new one for it).
-- One waits (queued or waiting) and one runs at a time per conversation. context: the records it was given.
CREATE TABLE executive.turns (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  request_message_id uuid NOT NULL,
  response_message_id uuid,
  employee_id uuid NOT NULL,
  author_name text NOT NULL,
  appointment_id uuid NOT NULL,
  appointment_revision integer NOT NULL,
  run_id uuid,
  kind text NOT NULL DEFAULT 'answer' CHECK (kind IN ('answer', 'staffing', 'profile')),
  state text NOT NULL CHECK (state IN ('queued', 'waiting', 'running', 'completed', 'failed', 'interrupted', 'cancelled')),
  waiting_reason text,
  code text,
  detail text,
  context jsonb,
  created_at timestamptz NOT NULL,
  started_at timestamptz,
  ended_at timestamptz,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT turn_account_id UNIQUE (account_id, id),
  FOREIGN KEY (account_id, conversation_id) REFERENCES executive.conversations (account_id, id),
  FOREIGN KEY (account_id, request_message_id) REFERENCES executive.messages (account_id, id),
  FOREIGN KEY (account_id, response_message_id) REFERENCES executive.messages (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, appointment_id) REFERENCES workforce.appointments (account_id, id),
  FOREIGN KEY (account_id, run_id) REFERENCES workforce.conversation_runs (account_id, id)
);
CREATE UNIQUE INDEX one_pending_turn ON executive.turns (account_id, conversation_id) WHERE state IN ('queued', 'waiting');
CREATE UNIQUE INDEX one_running_turn ON executive.turns (account_id, conversation_id) WHERE state = 'running';
CREATE INDEX turns_of_conversation ON executive.turns (account_id, conversation_id, created_at);
CREATE TRIGGER turns_account_fixed BEFORE UPDATE ON executive.turns FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
ALTER TABLE executive.messages ADD CONSTRAINT message_turn FOREIGN KEY (account_id, turn_id) REFERENCES executive.turns (account_id, id);

-- A mission given to the CEO from a conversation: the link lives on the conversation's side (a mission is the Work's).
CREATE TABLE executive.mission_links (
  account_id uuid NOT NULL,
  mission_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  message_id uuid NOT NULL,
  linked_by text NOT NULL,
  linked_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, mission_id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, conversation_id) REFERENCES executive.conversations (account_id, id),
  FOREIGN KEY (account_id, message_id) REFERENCES executive.messages (account_id, id)
);
CREATE INDEX mission_links_of_conversation ON executive.mission_links (account_id, conversation_id, linked_at);

-- THE OWNER'S HIRING REQUESTS (ADR 0062, staffing): what the owner asked and within which bounds, the CEO's turn that
-- plans it, and what was carried out -- once, on the authority of the person who asked (their user, and the session they
-- asked from). A plan is read only from that turn; its state moves out of planning once, in one transaction.
CREATE TABLE executive.staffing_requests (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  turn_id uuid NOT NULL,
  requested_by_user uuid NOT NULL REFERENCES app.users (id),
  requested_by_session uuid NOT NULL,
  requirement text NOT NULL,
  department_id uuid,
  execution jsonb NOT NULL,
  resources jsonb NOT NULL,
  max_hires integer NOT NULL CHECK (max_hires BETWEEN 1 AND 10),
  state text NOT NULL CHECK (state IN ('planning', 'hired', 'refused', 'failed')),
  plan jsonb,
  outcome jsonb,
  report_message_id uuid,
  created_at timestamptz NOT NULL,
  ended_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT staffing_account_id UNIQUE (account_id, id),
  CONSTRAINT one_staffing_per_turn UNIQUE (account_id, turn_id),
  CONSTRAINT staffing_ends_once CHECK ((state = 'planning') = (ended_at IS NULL)),
  FOREIGN KEY (account_id, conversation_id) REFERENCES executive.conversations (account_id, id),
  FOREIGN KEY (account_id, turn_id) REFERENCES executive.turns (account_id, id),
  FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id),
  FOREIGN KEY (account_id, report_message_id) REFERENCES executive.messages (account_id, id)
);
CREATE INDEX staffing_of_account ON executive.staffing_requests (account_id, created_at DESC);
CREATE TRIGGER staffing_account_fixed BEFORE UPDATE ON executive.staffing_requests FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- PROFILE DRAFTS (ADR 0062): one employee's profile, drafted by the CEO from the owner's description of the job, for a
-- form the owner fills (Hire, an employee's profile) -- it hires nobody. The draft as Orbit read it from the CEO's answer.
CREATE TABLE executive.profile_drafts (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  turn_id uuid NOT NULL,
  requested_by_user uuid NOT NULL REFERENCES app.users (id),
  description text NOT NULL,
  title text NOT NULL,
  department_id uuid,
  state text NOT NULL CHECK (state IN ('drafting', 'ready', 'failed')),
  draft jsonb,
  problems jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL,
  ended_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT draft_account_id UNIQUE (account_id, id),
  CONSTRAINT one_draft_per_turn UNIQUE (account_id, turn_id),
  CONSTRAINT draft_ends_once CHECK ((state = 'drafting') = (ended_at IS NULL)),
  CONSTRAINT draft_when_ready CHECK ((state = 'ready') = (draft IS NOT NULL)),
  FOREIGN KEY (account_id, conversation_id) REFERENCES executive.conversations (account_id, id),
  FOREIGN KEY (account_id, turn_id) REFERENCES executive.turns (account_id, id),
  FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id)
);
CREATE TRIGGER drafts_account_fixed BEFORE UPDATE ON executive.profile_drafts FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- THE JOURNAL of a conversation's stream: what a client that reconnects is replayed after its Last-Event-ID.
CREATE TABLE executive.events (
  account_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  seq bigint NOT NULL,
  turn_id uuid,
  type text NOT NULL,
  data jsonb NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (conversation_id, seq),
  FOREIGN KEY (account_id, conversation_id) REFERENCES executive.conversations (account_id, id)
);
`;

const ARTIFACT_PROVENANCE = String.raw`
-- Tracks direct child artifact lineage when a lead attaches a reviewed subordinate artifact by reference (byte-for-byte).
ALTER TABLE workforce.artifacts
  ADD COLUMN source_artifact_id uuid,
  ADD CONSTRAINT artifacts_source_fk FOREIGN KEY (account_id, source_artifact_id) REFERENCES workforce.artifacts (account_id, id);
CREATE INDEX artifacts_by_source ON workforce.artifacts (account_id, source_artifact_id) WHERE source_artifact_id IS NOT NULL;
`;

// RUNTIME SECURITY (Orbit Web 0.8.1, ADR 0063). An attempt's protection -- a lifecycle of its own, never the
// assignment's state -- as the allocator reports it; what the sensor reported, attributed by the allocator to one account
// and kept bounded (per run, and by age); the incidents a person reviews, and what was done about each (history: never
// changed). Raw kernel events never reach the audit chain -- only the decisions about them do. The host's probe is kept
// beside its capacity.
const RUNTIME_SECURITY = String.raw`
CREATE SCHEMA security;

CREATE TABLE security.protections (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  run_id uuid NOT NULL,
  dispatch_key text NOT NULL,
  fence bigint NOT NULL,
  employee_id uuid,
  assignment_id uuid,
  mode text NOT NULL CHECK (mode IN ('disabled', 'observe', 'enforce')),
  state text NOT NULL CHECK (state IN ('UNREGISTERED', 'REGISTERED', 'POLICY_APPLIED', 'VERIFIED', 'PROTECTED', 'OBSERVING', 'DEGRADED', 'CONTAINING', 'CONTAINED', 'UNKNOWN', 'CLEANED_UP')),
  evidence jsonb NOT NULL,
  -- When the allocator last said it: an older report never replaces a newer one.
  reported_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, run_id),
  FOREIGN KEY (account_id, run_id) REFERENCES workforce.runs (account_id, id)
);
CREATE INDEX protections_by_state ON security.protections (account_id, state, updated_at DESC);
CREATE TRIGGER protections_account_never_moves BEFORE UPDATE ON security.protections FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE security.events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  event_key text NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  run_kind text NOT NULL CHECK (run_kind IN ('assignment', 'chat', 'research', 'executive')),
  run_id text NOT NULL,
  employee_id uuid,
  kind text NOT NULL CHECK (kind IN ('process.exec', 'process.exit', 'control.match', 'exec.fileless', 'exec.model_plane', 'identity.mismatch', 'telemetry.gap', 'workload.contained')),
  outcome text NOT NULL CHECK (outcome IN ('OBSERVED', 'VIOLATION_DETECTED', 'OPERATION_PREVENTED', 'PROCESS_TERMINATED', 'WORKLOAD_CONTAINED')),
  severity text NOT NULL CHECK (severity IN ('INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  plane text CHECK (plane IN ('tool-plane', 'model-plane', 'session-plane')),
  binary_path text,
  parent_binary text,
  target_path text,
  control text,
  exec_id text,
  parent_exec_id text,
  exit_code integer,
  signal text,
  -- A gap marker's: how many events of this run were not kept (its cap) or were lost before Orbit Web read them.
  dropped integer,
  UNIQUE (account_id, event_key)
);
CREATE INDEX events_by_time ON security.events (account_id, occurred_at DESC);
CREATE INDEX events_by_run ON security.events (account_id, run_id, occurred_at);
CREATE INDEX events_by_outcome ON security.events (account_id, outcome, occurred_at DESC) WHERE outcome <> 'OBSERVED';

CREATE TABLE security.incidents (
  id text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  -- One incident per cause per attempt: a repeat raises its count, never a second incident.
  fingerprint text NOT NULL,
  category text NOT NULL CHECK (category IN ('unexpected_process', 'restricted_operation', 'policy_violation', 'identity_mismatch', 'policy_drift', 'protection_missing', 'sensor_failure', 'telemetry_loss', 'containment_failure')),
  severity text NOT NULL CHECK (severity IN ('INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  state text NOT NULL CHECK (state IN ('OPEN', 'INVESTIGATING', 'CONTAINING', 'CONTAINED', 'RESOLVED')),
  title text NOT NULL,
  run_id uuid,
  assignment_id uuid,
  mission_id uuid,
  employee_id uuid,
  first_seen timestamptz NOT NULL,
  last_seen timestamptz NOT NULL,
  count integer NOT NULL DEFAULT 1,
  -- While true, a person's Retry of the assignment is refused until a review authorizes it.
  blocks_retry boolean NOT NULL,
  -- The deterministic response the rules planned (in order), the attempt it is about (by its dispatch key: never a newer
  -- attempt's), and whether any of it is still owed: carried out again on every pull until each step is recorded done
  -- (a stop only once both planes read back stopped), so neither a failed step nor a restart between the commit and the
  -- response leaves an attempt running that the rules said to stop.
  respond text[] NOT NULL DEFAULT '{}' CHECK (respond <@ ARRAY['revoke', 'stop']::text[]),
  dispatch_key text,
  response_due boolean NOT NULL DEFAULT false,
  -- When its response was last tried: owed responses take turns (never tried first), so ones that cannot finish -- a
  -- stop that never reads back -- never starve a newer incident's.
  response_tried_at timestamptz,
  evidence jsonb NOT NULL,
  review jsonb,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  UNIQUE (account_id, fingerprint)
);
CREATE INDEX incidents_open ON security.incidents (account_id, state, last_seen DESC);
CREATE INDEX incidents_holding ON security.incidents (account_id, assignment_id) WHERE blocks_retry;
CREATE INDEX incidents_response_due ON security.incidents (response_tried_at NULLS FIRST, first_seen) WHERE response_due;
CREATE TRIGGER incidents_account_never_moves BEFORE UPDATE ON security.incidents FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE security.incident_actions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL,
  incident_id text NOT NULL,
  at timestamptz NOT NULL,
  action text NOT NULL,
  actor text NOT NULL,
  outcome text NOT NULL,
  detail text,
  FOREIGN KEY (account_id, incident_id) REFERENCES security.incidents (account_id, id)
);
CREATE INDEX incident_actions_by_incident ON security.incident_actions (account_id, incident_id, id);
CREATE FUNCTION security.actions_never_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'what was done about an incident is history: never changed, never removed' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER incident_actions_never_change BEFORE UPDATE OR DELETE ON security.incident_actions FOR EACH ROW EXECUTE FUNCTION security.actions_never_change();

-- Where Orbit Web stands in the allocator's stream (its epoch and cursor), and what the stream said of itself.
CREATE TABLE security.feed (
  id smallint PRIMARY KEY CHECK (id = 1),
  epoch text,
  seq bigint NOT NULL DEFAULT 0,
  sensor jsonb,
  lost bigint NOT NULL DEFAULT 0,
  unattributed bigint NOT NULL DEFAULT 0,
  gaps bigint NOT NULL DEFAULT 0,
  canary_proven_at timestamptz,
  last_event_at timestamptz,
  updated_at timestamptz NOT NULL
);

ALTER TABLE workforce.capacity ADD COLUMN runtime_security jsonb;
`;

// GOOGLE ANTIGRAVITY RUNS (Orbit Web 0.8.1-rc03, ADR 0061 point 4, amendment of 2026-12-02): a chat may run on an
// Antigravity connection, and a research session names the connection it asks (null: the account's default Claude Code
// connection, as every session before this one did).
const ANTIGRAVITY_RUNS = String.raw`
ALTER TABLE app.sessions DROP CONSTRAINT sessions_runtime_check;
ALTER TABLE app.sessions ADD CONSTRAINT sessions_runtime_check CHECK (runtime IN ('claude', 'codex', 'agy'));

ALTER TABLE research.research_sessions
  ADD COLUMN runtime text NOT NULL DEFAULT 'claude' CHECK (runtime IN ('claude', 'agy')),
  ADD COLUMN connection_id uuid;
`;

// WHAT AN EMPLOYEE IS DOING NOW (Orbit Web 0.8.2, the operational office): admission keeps the CODE of the wait it holds
// a run in (its closed word -- concurrency, budget_cpu, host_memory, employee_running ... -- beside the sentence it
// already kept), so the office says what each attempt waits for without parsing a sentence; and an employee's open CEO
// Chat answer is found by its employee. Additive: a run held before it says only its sentence, until admission holds it
// again (at its next pass).
const OPERATIONAL_OFFICE = String.raw`
ALTER TABLE workforce.runs ADD COLUMN waiting_code text;
CREATE INDEX conversation_runs_open_by_employee ON workforce.conversation_runs (account_id, employee_id) WHERE state IN ('requested', 'waiting', 'starting', 'running');
`;

// DURABLE WORK (Orbit Web 0.8.2): what Orbit Web does in the background survives a restart, and nothing it keeps only
// for a while is kept for ever.
//
// - workforce.jobs: one row per piece of background work (an incoming event to evaluate, a delivery to send, a daily
//   maintenance), unique per account, kind and dedup key -- enqueuing the same key again is no new job. A worker claims a
//   due job under a lease (a token and a time); only the token's holder settles it. After its last attempt a job is DEAD,
//   kept with its reason until the owner tries it again.
// - workforce.consumer_inbox keeps a consumer's RETRY state (a failed handling is 'retrying', with when it is tried
//   next), where 0.8.1 kept it in memory and lost it at every restart.
// - workforce.events carry the id of the transaction that wrote them, and workforce.consumer_registrations keep each
//   consumer's start and CURSOR on those ids: a consumer added by a release begins with what happens from then on
//   (0.8.1's replayed up to 14 days of history), and a pass reads past the cursor instead of a window of days. A
//   transaction id is what makes the cursor safe: every transaction below the oldest one still open has ended, so no
//   event can appear below the cursor afterwards (a sequence number gives no such promise -- it is taken at the insert,
//   not at the commit). The events 0.8.1 wrote carry none: they are a closed set, taken past legacy_seq.
// - governance.audit_checkpoints: how far each chain was last verified, so a start (and a page of findings) checks what
//   was recorded since, and a daily job checks each chain whole. The record at a checkpoint must still have the hash it
//   had; a chain a check found broken keeps the record where (broken_at), and every check then reads it whole until a
//   whole check holds again -- so a break found once is never hidden by the checks that trust the checkpoint.
// - governance.approvals gains (account_id, id) as a key (what an intent's row refers to) and an index of what is due to
//   expire, which a sweep expires (0.8.1 expired an approval only when somebody read it).
//
// Additive: new tables, nullable columns, a widened check (a superset, NOT VALID), indexes.
const DURABLE_WORK = String.raw`
CREATE TABLE workforce.jobs (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  kind text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  dedup_key text NOT NULL CHECK (length(dedup_key) BETWEEN 1 AND 300),
  state text NOT NULL CHECK (state IN ('ready', 'leased', 'retry_wait', 'done', 'dead', 'cancelled')),
  -- Ids, never content: what a job needs it reads again from the records it names.
  payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 16384),
  run_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL CHECK (max_attempts BETWEEN 1 AND 100),
  lease_token uuid,
  lease_until timestamptz,
  last_error text,
  -- Nobody knows how its last try ended (it outran its deadline, or its worker stopped): the next try is told so.
  uncertain boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  finished_at timestamptz,
  UNIQUE (account_id, kind, dedup_key),
  UNIQUE (account_id, id),
  CHECK ((state = 'leased') = (lease_token IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX jobs_due ON workforce.jobs (run_at, id) WHERE state IN ('ready', 'retry_wait');
CREATE INDEX jobs_leased ON workforce.jobs (lease_until) WHERE state = 'leased';
CREATE INDEX jobs_dead ON workforce.jobs (account_id, updated_at DESC) WHERE state = 'dead';
CREATE INDEX jobs_finished ON workforce.jobs (finished_at) WHERE state IN ('done', 'cancelled');
CREATE TRIGGER jobs_account_fixed BEFORE UPDATE ON workforce.jobs FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

ALTER TABLE workforce.consumer_inbox DROP CONSTRAINT consumer_inbox_outcome_check;
ALTER TABLE workforce.consumer_inbox ADD CONSTRAINT consumer_inbox_outcome_check CHECK (outcome IN ('done', 'dead', 'retrying')) NOT VALID;
ALTER TABLE workforce.consumer_inbox ADD COLUMN next_attempt_at timestamptz;
ALTER TABLE workforce.consumer_inbox ADD CONSTRAINT consumer_inbox_retry_time CHECK ((outcome = 'retrying') = (next_attempt_at IS NOT NULL)) NOT VALID;
CREATE INDEX consumer_inbox_retrying ON workforce.consumer_inbox (consumer_id, next_attempt_at) WHERE outcome = 'retrying';
CREATE INDEX consumer_inbox_dead ON workforce.consumer_inbox (account_id, processed_at DESC) WHERE outcome = 'dead';
CREATE INDEX consumer_inbox_done_at ON workforce.consumer_inbox (processed_at) WHERE outcome = 'done';

ALTER TABLE workforce.events ADD COLUMN txid xid8;
ALTER TABLE workforce.events ALTER COLUMN txid SET DEFAULT pg_current_xact_id();
CREATE INDEX events_by_txid ON workforce.events (txid) WHERE txid IS NOT NULL;
-- The events 0.8.1 wrote, by sequence: a closed set (every later event carries its transaction's id).
CREATE INDEX events_legacy ON workforce.events (seq) WHERE txid IS NULL;

CREATE TABLE workforce.consumer_registrations (
  -- The deployment's: a consumer serves every account.
  account_id uuid NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001' REFERENCES app.accounts (id) CHECK (account_id = '00000000-0000-4000-8000-000000000001'),
  consumer_id text PRIMARY KEY,
  registered_at timestamptz NOT NULL,
  -- The events 0.8.1 wrote (no transaction id): taken past this sequence number, everything at or below it settled.
  legacy_seq bigint NOT NULL,
  -- Its own events are those written by transaction from_xid on; every one written below cursor_xid is settled.
  from_xid xid8 NOT NULL,
  cursor_xid xid8 NOT NULL CHECK (cursor_xid >= from_xid)
);
-- The consumers 0.8.1 ran keep what they had not handled yet: the events of its window (14 days) they have no row for.
INSERT INTO workforce.consumer_registrations (consumer_id, registered_at, legacy_seq, from_xid, cursor_xid)
SELECT c, now(), COALESCE((SELECT min(seq) - 1 FROM workforce.events WHERE occurred_at > now() - interval '14 days'), (SELECT COALESCE(max(seq), 0) FROM workforce.events)), '0'::xid8, '0'::xid8
FROM unnest(ARRAY['executive.notices', 'workforce.desk-measure', 'workforce.assistants', 'work.team', 'work.delivery', 'work.cascade', 'work.scheduler', 'execution.desk', 'execution.workspace-cleanup', 'execution.access']) AS c;

CREATE TABLE governance.audit_checkpoints (
  -- The chain's account (the system account's: the deployment's chain).
  account_id uuid PRIMARY KEY REFERENCES app.accounts (id),
  seq bigint NOT NULL CHECK (seq >= 0),
  hash text,
  verified_at timestamptz NOT NULL,
  full_verified_at timestamptz,
  broken_at bigint CHECK (broken_at IS NULL OR broken_at >= 1)
);

ALTER TABLE governance.approvals ADD CONSTRAINT approvals_account_id_id_key UNIQUE (account_id, id);
CREATE INDEX approvals_due ON governance.approvals (expires_at) WHERE state IN ('pending', 'granted');
`;

// WHERE A MISSION CAME FROM, AND WHAT IT WAS MADE FROM (Orbit Web 0.8.2).
//
// - workforce.missions keeps its ORIGIN -- a person, a schedule, the owner's CEO conversation, an external system's
//   request, a trigger rule, an objective -- with the record that made it (origin_ref), the reference an external system
//   gave it (external_ref: one mission per reference, for its origin), how many automated steps led to it, and the
//   template revision it was made from. A mission made before this one has no origin_kind: it reads as a schedule's when
//   a schedule made it, else as a person's (no row is rewritten).
// - workforce.mission_templates and their revisions: what automation makes missions from, in the owner's words, with
//   the input each takes. A revision never changes; a mission pins the one it was made from.
// - workforce.mission_inputs: the input a mission was given -- data its attempts read, never its brief.
const MISSION_ORIGINS = String.raw`
CREATE TABLE workforce.mission_templates (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  state text NOT NULL CHECK (state IN ('active', 'retired')),
  revision integer NOT NULL CHECK (revision >= 1),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id)
);
CREATE INDEX mission_templates_by_account ON workforce.mission_templates (account_id, lower(name), id);
CREATE TRIGGER mission_templates_account_fixed BEFORE UPDATE ON workforce.mission_templates FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE workforce.mission_template_revisions (
  account_id uuid NOT NULL,
  template_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  document jsonb NOT NULL CHECK (octet_length(document::text) <= 262144),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, template_id, revision),
  FOREIGN KEY (account_id, template_id) REFERENCES workforce.mission_templates (account_id, id)
);
CREATE FUNCTION workforce.template_revision_never_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a mission template''s revision never changes' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER mission_template_revisions_fixed BEFORE UPDATE OR DELETE ON workforce.mission_template_revisions FOR EACH ROW EXECUTE FUNCTION workforce.template_revision_never_changes();

ALTER TABLE workforce.missions
  ADD COLUMN origin_kind text CHECK (origin_kind IN ('person', 'schedule', 'ceo_chat', 'enterprise', 'trigger', 'objective')),
  ADD COLUMN origin_ref text CHECK (length(origin_ref) BETWEEN 1 AND 200),
  ADD COLUMN external_ref text CHECK (length(external_ref) BETWEEN 1 AND 200),
  ADD COLUMN template_id uuid,
  ADD COLUMN template_revision integer,
  ADD COLUMN causal_depth integer NOT NULL DEFAULT 0 CHECK (causal_depth BETWEEN 0 AND 16),
  ADD CONSTRAINT missions_template_pinned CHECK ((template_id IS NULL) = (template_revision IS NULL)),
  ADD CONSTRAINT missions_template_revision FOREIGN KEY (account_id, template_id, template_revision) REFERENCES workforce.mission_template_revisions (account_id, template_id, revision);
CREATE UNIQUE INDEX missions_external_ref ON workforce.missions (account_id, origin_kind, origin_ref, external_ref) WHERE external_ref IS NOT NULL;

CREATE TABLE workforce.mission_inputs (
  account_id uuid NOT NULL,
  mission_id uuid NOT NULL,
  input jsonb NOT NULL CHECK (jsonb_typeof(input) = 'object' AND octet_length(input::text) <= 65536),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, mission_id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id)
);
-- What a mission was given is what it was given: never changed nor removed once kept.
CREATE FUNCTION workforce.mission_input_never_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a mission''s input never changes' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER mission_inputs_fixed BEFORE UPDATE OR DELETE ON workforce.mission_inputs FOR EACH ROW EXECUTE FUNCTION workforce.mission_input_never_changes();
`;

// THE ENTERPRISE DEPARTMENT API (Orbit Web 0.8.2).
//
// - enterprise.service_accounts: an external system an account's owner lets ask for work, by name, active or disabled.
// - enterprise.grants: what a service account may do -- one department, its scopes, the templates it may use, its
//   limits -- kept as revisions that never change (the service account names its current one).
// - enterprise.credentials: its keys -- the SHA-256 of each secret, never the secret; revoked with a reason, never deleted.
// - enterprise.requests: every request it made under a key of its own (Idempotency-Key): one per key, for ever.
// - enterprise.rate_windows: how many requests each key and each account made in the current minute.
const ENTERPRISE_API = String.raw`
CREATE SCHEMA enterprise;

CREATE TABLE enterprise.service_accounts (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  state text NOT NULL CHECK (state IN ('active', 'disabled')),
  grant_revision integer NOT NULL CHECK (grant_revision >= 1),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id)
);
CREATE INDEX service_accounts_by_account ON enterprise.service_accounts (account_id, lower(name), id);
CREATE TRIGGER service_accounts_account_fixed BEFORE UPDATE ON enterprise.service_accounts FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE enterprise.grants (
  account_id uuid NOT NULL,
  service_account_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  department_id uuid NOT NULL,
  scopes text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 16),
  template_ids uuid[] NOT NULL CHECK (cardinality(template_ids) <= 100),
  limits jsonb NOT NULL CHECK (jsonb_typeof(limits) = 'object' AND octet_length(limits::text) <= 1024),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, service_account_id, revision),
  FOREIGN KEY (account_id, service_account_id) REFERENCES enterprise.service_accounts (account_id, id),
  FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id)
);
CREATE FUNCTION enterprise.grant_never_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a service account''s grant revision never changes' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER grants_fixed BEFORE UPDATE OR DELETE ON enterprise.grants FOR EACH ROW EXECUTE FUNCTION enterprise.grant_never_changes();

CREATE TABLE enterprise.credentials (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  service_account_id uuid NOT NULL,
  secret_hash text NOT NULL CHECK (secret_hash ~ '^[0-9a-f]{64}$'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by text,
  revoke_reason text CHECK (length(revoke_reason) <= 300),
  last_used_at timestamptz,
  UNIQUE (account_id, id),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  FOREIGN KEY (account_id, service_account_id) REFERENCES enterprise.service_accounts (account_id, id)
);
CREATE INDEX credentials_by_service_account ON enterprise.credentials (account_id, service_account_id, created_at);
CREATE TRIGGER credentials_account_fixed BEFORE UPDATE ON enterprise.credentials FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE enterprise.requests (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  service_account_id uuid NOT NULL,
  credential_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  request_digest text NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
  department_id uuid NOT NULL,
  template_id uuid NOT NULL,
  template_revision integer NOT NULL,
  input_digest text NOT NULL CHECK (input_digest ~ '^[0-9a-f]{64}$'),
  -- The input, kept only while the request waits for the owner's approval (its mission keeps its own).
  input jsonb CHECK (input IS NULL OR (jsonb_typeof(input) = 'object' AND octet_length(input::text) <= 65536)),
  external_ref text CHECK (length(external_ref) BETWEEN 1 AND 200),
  state text NOT NULL CHECK (state IN ('accepted', 'awaiting_approval', 'refused', 'rejected', 'expired', 'failed')),
  mission_id uuid,
  approval_id text,
  decision_id text,
  reason_code text CHECK (length(reason_code) <= 80),
  reason text CHECK (length(reason) <= 500),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  UNIQUE (account_id, service_account_id, idempotency_key),
  CHECK ((state = 'accepted') = (mission_id IS NOT NULL)),
  CHECK (state <> 'awaiting_approval' OR (approval_id IS NOT NULL AND input IS NOT NULL)),
  FOREIGN KEY (account_id, service_account_id) REFERENCES enterprise.service_accounts (account_id, id),
  FOREIGN KEY (account_id, credential_id) REFERENCES enterprise.credentials (account_id, id),
  FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, template_id, template_revision) REFERENCES workforce.mission_template_revisions (account_id, template_id, revision),
  FOREIGN KEY (account_id, approval_id) REFERENCES governance.approvals (account_id, id)
);
CREATE INDEX requests_by_service_account ON enterprise.requests (account_id, service_account_id, created_at DESC);
CREATE INDEX requests_by_approval ON enterprise.requests (account_id, approval_id) WHERE approval_id IS NOT NULL;
CREATE UNIQUE INDEX requests_by_mission ON enterprise.requests (account_id, mission_id) WHERE mission_id IS NOT NULL;
CREATE TRIGGER requests_account_fixed BEFORE UPDATE ON enterprise.requests FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE enterprise.rate_windows (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  key text NOT NULL CHECK (length(key) <= 120),
  window_start timestamptz NOT NULL,
  count integer NOT NULL,
  PRIMARY KEY (account_id, key)
);

CREATE INDEX incidents_holding_employee ON security.incidents (account_id, employee_id) WHERE blocks_retry;
-- A service account's missions open now (its limit of open missions).
CREATE INDEX missions_open_by_origin ON workforce.missions (account_id, origin_kind, origin_ref) WHERE state = 'open' AND origin_kind IS NOT NULL;

-- How carrying out an approved action ended, in a word (its outcome stays its words): what a page shows it by, never
-- read off the words. Null until it was carried out -- and for every approval carried out before 0.8.2.
ALTER TABLE governance.approvals ADD COLUMN result text CHECK (result IS NULL OR result IN ('ok', 'failed'));
`;

// What a pause made before 0.8.2 did not keep -- whom its work waited for, and why -- worked out once from what it left:
// a question its last attempt asked (that attempt's fence, one pause later: nothing moved it in between) is whom it
// waited for, so an answer that came while it was paused is not lost on resume; any other wait is what 0.8.1 said on
// resume (the wait its state names, and the pause's own reason). Work paused while it acted keeps nothing to resume into.
export const PAUSES_BEFORE_082: readonly string[] = [
  String.raw`UPDATE workforce.assignments a
   SET paused_waiting_on = CASE c.addressee WHEN 'owner' THEN 'information' ELSE 'lead' END, paused_reason = left(c.question, 500)
  FROM workforce.clarifications c
 WHERE a.state = 'PAUSED' AND a.paused_from = 'BLOCKED' AND a.paused_waiting_on IS NULL
   AND c.account_id = a.account_id AND c.asker_assignment_id = a.id AND c.asker_fence + 1 = a.fence AND c.state IN ('open', 'answered')`,
  String.raw`UPDATE workforce.assignments a
   SET paused_waiting_on = CASE a.paused_from WHEN 'WAITING_FOR_SUBORDINATES' THEN 'team' WHEN 'AWAITING_ACCEPTANCE' THEN 'owner_review' ELSE 'owner' END, paused_reason = a.reason
 WHERE a.state = 'PAUSED' AND a.paused_from IN ('BLOCKED', 'WAITING_FOR_SUBORDINATES', 'AWAITING_ACCEPTANCE') AND a.paused_waiting_on IS NULL`,
];

// THE ENGINE KEEPS GOING (Orbit Web 0.8.2), before automation feeds it.
//
// - A schedule whose run fails is set aside -- how many runs in a row failed, the last error, when it is tried again --
//   while every other schedule still runs.
// - A pause keeps what it found -- the reason and whom the work waited for -- so work resumed into a wait says whom it
//   waits for again (a pause made before this release: worked out once, PAUSES_BEFORE_082).
// - One STARTED attempt per assignment and one PENDING: a new attempt may be asked for while the previous one is still
//   stopping, and admission holds it until that one ended. Never two started, never two asked for.
const ENGINE_LIVENESS = String.raw`
ALTER TABLE workforce.schedules
  ADD COLUMN failure_count integer NOT NULL DEFAULT 0 CONSTRAINT schedule_failure_count CHECK (failure_count >= 0),
  ADD COLUMN last_error text CONSTRAINT schedule_last_error CHECK (last_error IS NULL OR length(last_error) <= 500),
  ADD COLUMN retry_at timestamptz;
ALTER TABLE workforce.assignments
  ADD COLUMN paused_reason text,
  ADD COLUMN paused_waiting_on text;
${PAUSES_BEFORE_082.join(";\n")};
DROP INDEX workforce.one_live_run;
CREATE UNIQUE INDEX one_started_run ON workforce.runs (account_id, assignment_id) WHERE state IN ('starting', 'running', 'unknown');
CREATE UNIQUE INDEX one_pending_run ON workforce.runs (account_id, assignment_id) WHERE state IN ('requested', 'waiting_for_resources', 'unschedulable');
`;

// AUTOMATION'S EVENTS (Orbit Web 0.8.2): where an account's events come from, and every event they sent.
//
// - automation.event_sources: a webhook address with the signing secret Orbit Web made for it -- SEALED, never in the
//   clear, and the one it replaced still verifying until previous_secret_until -- or Orbit Web's own facts (internal).
//   Paused or retired (for ever), never deleted.
// - automation.event_source_revisions: what a source takes, kept as revisions that never change.
// - automation.incoming_events: one event a source sent, once per (source, the event's own id) for as long as its row is
//   kept. Its body is never kept: a digest, a size and a bounded projection of its fields.
const AUTOMATION_SOURCES = String.raw`
CREATE SCHEMA automation;

CREATE TABLE automation.event_sources (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  kind text NOT NULL CHECK (kind IN ('generic_webhook', 'github', 'azure_devops', 'internal', 'email')),
  state text NOT NULL CHECK (state IN ('active', 'paused', 'retired')),
  revision integer NOT NULL CHECK (revision >= 1),
  secret_sealed text CHECK (length(secret_sealed) <= 1000),
  secret_set_at timestamptz,
  previous_secret_sealed text CHECK (length(previous_secret_sealed) <= 1000),
  previous_secret_until timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  -- A webhook signs what it sends with a secret of its own; Orbit Web's own facts and a mailbox's mail come with none.
  CHECK ((kind IN ('internal', 'email')) = (secret_sealed IS NULL)),
  CHECK ((secret_sealed IS NULL) = (secret_set_at IS NULL)),
  CHECK ((previous_secret_sealed IS NULL) = (previous_secret_until IS NULL))
);
CREATE INDEX event_sources_by_account ON automation.event_sources (account_id, lower(name), id);
CREATE INDEX event_sources_internal ON automation.event_sources (account_id) WHERE kind = 'internal' AND state = 'active';
CREATE TRIGGER event_sources_account_fixed BEFORE UPDATE ON automation.event_sources FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE automation.event_source_revisions (
  account_id uuid NOT NULL,
  source_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object' AND octet_length(settings::text) <= 4096),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, source_id, revision),
  FOREIGN KEY (account_id, source_id) REFERENCES automation.event_sources (account_id, id)
);
CREATE FUNCTION automation.revision_never_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'an automation revision never changes' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER event_source_revisions_fixed BEFORE UPDATE OR DELETE ON automation.event_source_revisions FOR EACH ROW EXECUTE FUNCTION automation.revision_never_changes();

CREATE TABLE automation.incoming_events (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  source_id uuid NOT NULL,
  source_revision integer NOT NULL,
  external_event_id text NOT NULL CHECK (length(external_event_id) BETWEEN 1 AND 200),
  event_type text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 100),
  occurred_at timestamptz,
  received_at timestamptz NOT NULL,
  payload_digest text NOT NULL CHECK (payload_digest ~ '^[0-9a-f]{64}$'),
  -- What else names the event: a GitHub event's body digest -- GitHub signs its body alone (its delivery id is not
  -- signed), so a body already taken is that event again, under whatever id it comes -- or a mail's Message-ID digest
  -- (a mail its provider names again by another id is that mail again); null for any other kind's.
  body_key text CHECK (body_key ~ '^[0-9a-f]{64}$'),
  payload_bytes integer NOT NULL CHECK (payload_bytes >= 0),
  projection jsonb CHECK (projection IS NULL OR (jsonb_typeof(projection) = 'object' AND octet_length(projection::text) <= 65536)),
  correlation_id text CHECK (length(correlation_id) <= 200),
  causal_depth integer NOT NULL DEFAULT 0 CHECK (causal_depth BETWEEN 0 AND 100),
  state text NOT NULL CHECK (state IN ('received', 'evaluated', 'ignored')),
  ignored_reason text CHECK (ignored_reason IN ('too_large', 'source_paused', 'unparseable', 'too_deep', 'own_mail', 'auto_reply')),
  matched integer NOT NULL DEFAULT 0 CHECK (matched >= 0),
  evaluated_at timestamptz,
  projection_cleared_at timestamptz,
  UNIQUE (account_id, id),
  UNIQUE (account_id, source_id, external_event_id),
  CHECK ((state = 'ignored') = (ignored_reason IS NOT NULL)),
  FOREIGN KEY (account_id, source_id) REFERENCES automation.event_sources (account_id, id),
  FOREIGN KEY (account_id, source_id, source_revision) REFERENCES automation.event_source_revisions (account_id, source_id, revision)
);
CREATE UNIQUE INDEX incoming_events_by_body ON automation.incoming_events (account_id, source_id, body_key) WHERE body_key IS NOT NULL;
CREATE INDEX incoming_events_by_source ON automation.incoming_events (account_id, source_id, received_at DESC, id);
CREATE INDEX incoming_events_by_account ON automation.incoming_events (account_id, received_at DESC, id);
-- What retention reads: the events of every account past an age.
CREATE INDEX incoming_events_by_age ON automation.incoming_events (received_at);
CREATE TRIGGER incoming_events_account_fixed BEFORE UPDATE ON automation.incoming_events FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// AUTOMATION'S RULES (Orbit Web 0.8.2): what makes work of the events, and what it may make.
//
// - automation.grants: what automation may start at all -- from which sources, from which templates, for which
//   departments, how many an hour, a day and at once, until when -- the owner's. Revoked for ever, never deleted; its
//   scope is kept as revisions that never change (automation.grant_revisions).
// - automation.trigger_rules: which events of a source make a mission from which template revision, under which grant;
//   enabled, disabled or retired (for ever), never deleted. Its document is kept as revisions that never change
//   (automation.trigger_rule_revisions).
// - automation.trigger_executions: one rule matching one event, once for ever, and what came of it.
const AUTOMATION_RULES = String.raw`
-- What automation may start at all (the owner's): from which sources, from which templates, for which departments, how
-- many, until when. Revoked for ever, never deleted; every change to its scope is a new revision that never changes.
CREATE TABLE automation.grants (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  state text NOT NULL CHECK (state IN ('active', 'revoked')),
  revision integer NOT NULL CHECK (revision >= 1),
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by text,
  revoke_reason text CHECK (length(revoke_reason) <= 300),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  CHECK ((state = 'revoked') = (revoked_at IS NOT NULL)),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);
CREATE INDEX grants_by_account ON automation.grants (account_id, lower(name), id);
CREATE TRIGGER grants_account_fixed BEFORE UPDATE ON automation.grants FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE automation.grant_revisions (
  account_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  source_ids uuid[] NOT NULL CHECK (cardinality(source_ids) BETWEEN 1 AND 100),
  template_ids uuid[] NOT NULL CHECK (cardinality(template_ids) BETWEEN 1 AND 100),
  department_ids uuid[] NOT NULL CHECK (cardinality(department_ids) BETWEEN 1 AND 50),
  limits jsonb NOT NULL CHECK (jsonb_typeof(limits) = 'object' AND octet_length(limits::text) <= 1024),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, grant_id, revision),
  FOREIGN KEY (account_id, grant_id) REFERENCES automation.grants (account_id, id)
);
CREATE TRIGGER grant_revisions_fixed BEFORE UPDATE OR DELETE ON automation.grant_revisions FOR EACH ROW EXECUTE FUNCTION automation.revision_never_changes();

-- Which events of a source make a mission from which template revision, under which grant (the owner's): revisioned,
-- retired for ever, never deleted.
CREATE TABLE automation.trigger_rules (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  state text NOT NULL CHECK (state IN ('enabled', 'disabled', 'retired')),
  revision integer NOT NULL CHECK (revision >= 1),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id)
);
CREATE INDEX trigger_rules_by_account ON automation.trigger_rules (account_id, lower(name), id);
CREATE TRIGGER trigger_rules_account_fixed BEFORE UPDATE ON automation.trigger_rules FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE automation.trigger_rule_revisions (
  account_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  source_id uuid NOT NULL,
  event_types text[] NOT NULL CHECK (cardinality(event_types) BETWEEN 1 AND 20),
  conditions jsonb NOT NULL CHECK (jsonb_typeof(conditions) = 'object' AND octet_length(conditions::text) <= 32768),
  input_mapping jsonb NOT NULL CHECK (jsonb_typeof(input_mapping) = 'object' AND octet_length(input_mapping::text) <= 131072),
  template_id uuid NOT NULL,
  template_revision integer NOT NULL,
  grant_id uuid NOT NULL,
  cooldown_seconds integer NOT NULL CHECK (cooldown_seconds BETWEEN 0 AND 604800),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, rule_id, revision),
  FOREIGN KEY (account_id, rule_id) REFERENCES automation.trigger_rules (account_id, id),
  FOREIGN KEY (account_id, source_id) REFERENCES automation.event_sources (account_id, id),
  FOREIGN KEY (account_id, template_id, template_revision) REFERENCES workforce.mission_template_revisions (account_id, template_id, revision),
  FOREIGN KEY (account_id, grant_id) REFERENCES automation.grants (account_id, id)
);
-- The rules whose revisions take a source's events.
CREATE INDEX trigger_rule_revisions_by_source ON automation.trigger_rule_revisions (account_id, source_id);
CREATE TRIGGER trigger_rule_revisions_fixed BEFORE UPDATE OR DELETE ON automation.trigger_rule_revisions FOR EACH ROW EXECUTE FUNCTION automation.revision_never_changes();

-- One rule matching one event, once for ever (by the rule, never its revision: a new revision does not fire again on an
-- event its rule already took). Its input is kept only while it waits for the owner's approval (its mission keeps its
-- own). It goes with its event when retention removes that.
CREATE TABLE automation.trigger_executions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  rule_revision integer NOT NULL,
  incoming_event_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  template_id uuid NOT NULL,
  template_revision integer NOT NULL,
  department_id uuid,
  causal_depth integer NOT NULL CHECK (causal_depth BETWEEN 0 AND 100),
  input jsonb CHECK (input IS NULL OR (jsonb_typeof(input) = 'object' AND octet_length(input::text) <= 65536)),
  state text NOT NULL CHECK (state IN ('pending', 'started', 'awaiting_approval', 'skipped', 'refused', 'rejected', 'expired', 'failed')),
  mission_id uuid,
  approval_id text,
  decision_id text,
  reason_code text CHECK (length(reason_code) <= 80),
  reason text CHECK (length(reason) <= 1000),
  -- When it was decided (it left pending): what a grant's limits and a rule's cooldown count.
  decided_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  UNIQUE (account_id, rule_id, incoming_event_id),
  CHECK ((state = 'started') = (mission_id IS NOT NULL)),
  CHECK ((state = 'pending') = (decided_at IS NULL)),
  CHECK (state <> 'awaiting_approval' OR (approval_id IS NOT NULL AND input IS NOT NULL)),
  FOREIGN KEY (account_id, rule_id, rule_revision) REFERENCES automation.trigger_rule_revisions (account_id, rule_id, revision),
  FOREIGN KEY (account_id, incoming_event_id) REFERENCES automation.incoming_events (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, grant_id) REFERENCES automation.grants (account_id, id),
  FOREIGN KEY (account_id, template_id, template_revision) REFERENCES workforce.mission_template_revisions (account_id, template_id, revision),
  FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, approval_id) REFERENCES governance.approvals (account_id, id)
);
CREATE INDEX trigger_executions_by_account ON automation.trigger_executions (account_id, created_at DESC, id);
CREATE INDEX trigger_executions_by_rule ON automation.trigger_executions (account_id, rule_id, decided_at DESC) WHERE state IN ('started', 'awaiting_approval');
CREATE INDEX trigger_executions_by_grant ON automation.trigger_executions (account_id, grant_id, decided_at DESC) WHERE state IN ('started', 'awaiting_approval');
CREATE INDEX trigger_executions_by_event ON automation.trigger_executions (account_id, incoming_event_id);
CREATE INDEX trigger_executions_by_approval ON automation.trigger_executions (account_id, approval_id) WHERE approval_id IS NOT NULL;
CREATE UNIQUE INDEX trigger_executions_by_mission ON automation.trigger_executions (account_id, mission_id) WHERE mission_id IS NOT NULL;
CREATE TRIGGER trigger_executions_account_fixed BEFORE UPDATE ON automation.trigger_executions FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// EMAIL CONNECTIONS (Orbit Web 0.8.2): an account's mailboxes, each connected by a person's own sign-in at its provider,
// and the sign-ins that connect them.
//
// - email.connections: one mailbox a person of the account connected. It keeps its sign-in's refresh token only SEALED
//   (the secret box, bound to the account and the connection), and only while the sign-in works; one that needs a person
//   to sign in again, or was disconnected, keeps nothing of it. Never deleted: a disconnected connection is a record. One
//   live connection per mailbox (its provider's own id for it) in an account.
// - email.sign_ins: one sign-in a person started and has not finished: a digest of its state (the state itself went to
//   the person's browser alone), its PKCE verifier sealed, the browser session that may finish it, until it runs out.
//   Taken -- deleted -- by the finish, once.
const EMAIL_CONNECTIONS = String.raw`
CREATE SCHEMA email;

CREATE TABLE email.connections (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  provider text NOT NULL CHECK (provider IN ('microsoft', 'google')),
  -- The provider's own id for the mailbox's owner (what makes two sign-ins the same mailbox), its address and its name.
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 320),
  mailbox text NOT NULL CHECK (length(mailbox) BETWEEN 3 AND 320),
  display_name text CHECK (length(display_name) <= 200),
  -- What the sign-in granted, as the provider said.
  scopes text[] NOT NULL CHECK (cardinality(scopes) <= 30),
  can_read boolean NOT NULL,
  can_send boolean NOT NULL,
  state text NOT NULL CHECK (state IN ('connected', 'reauth_required', 'disconnected')),
  refresh_sealed text CHECK (length(refresh_sealed) <= 16384),
  checked_at timestamptz,
  last_error text CHECK (length(last_error) <= 500),
  connected_at timestamptz NOT NULL,
  connected_by text NOT NULL,
  disconnected_at timestamptz,
  disconnected_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  -- A sign-in is kept while, and only while, it works.
  CHECK ((state = 'connected') = (refresh_sealed IS NOT NULL)),
  CHECK ((state = 'disconnected') = (disconnected_at IS NOT NULL AND disconnected_by IS NOT NULL))
);
CREATE UNIQUE INDEX connections_one_live_mailbox ON email.connections (account_id, provider, subject) WHERE state <> 'disconnected';
CREATE INDEX connections_by_account ON email.connections (account_id, connected_at DESC);
-- What a disconnect asks: whether another connection of the installation holds a sign-in to the same mailbox.
CREATE INDEX connections_by_mailbox ON email.connections (provider, subject) WHERE state = 'connected';
CREATE TRIGGER connections_account_fixed BEFORE UPDATE ON email.connections FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE email.sign_ins (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  -- The browser session that started it: the only one that may finish it.
  session_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('microsoft', 'google')),
  -- A sign-in again to this connection's mailbox (null: a new connection).
  connection_id uuid,
  send boolean NOT NULL,
  state_digest text NOT NULL UNIQUE CHECK (state_digest ~ '^[0-9a-f]{64}$'),
  verifier_sealed text NOT NULL CHECK (length(verifier_sealed) <= 1024),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  FOREIGN KEY (account_id, connection_id) REFERENCES email.connections (account_id, id)
);
CREATE INDEX sign_ins_by_account ON email.sign_ins (account_id, expires_at);
-- What retention reads: the sign-ins of every account that ran out.
CREATE INDEX sign_ins_by_age ON email.sign_ins (expires_at);
CREATE TRIGGER sign_ins_account_fixed BEFORE UPDATE ON email.sign_ins FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// 0.8.2 (P4): what may be read of one of the account's mailboxes -- by a department's employees (its grant, which they
// hold while they are its members) or by one employee (its own grant, which takes the place of its department's). One
// live grant per department or employee and connection; a change revokes it and writes the next (the history stays), and
// a disconnect revokes every grant of the connection. Replying and sending name whom: the allow-list binds every
// recipient of every mail, a reply's sender too. What a grant lets is bounded again, at every use, by the company's
// ceiling for the mailbox and the employee's own restriction (workforce.access_rules).
const EMAIL_MAILBOX_GRANTS = String.raw`
CREATE TABLE email.mailbox_grants (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  employee_id uuid,
  department_id uuid,
  connection_id uuid NOT NULL,
  -- The folders (Microsoft) or labels (Gmail) it may read, by the provider's ids, and their names when granted.
  folder_ids text[] NOT NULL CHECK (cardinality(folder_ids) BETWEEN 1 AND 50 AND array_position(folder_ids, NULL) IS NULL),
  -- (bounded by what EMAIL_LIMITS lets a grant name: 50 ids of at most 512 characters, names of at most 200)
  folder_names jsonb NOT NULL CHECK (jsonb_typeof(folder_names) = 'object' AND octet_length(folder_names::text) <= 131072),
  attachments boolean NOT NULL,
  may_reply boolean NOT NULL,
  may_send boolean NOT NULL,
  -- Whom a reply or a new mail may go to: addresses, or @domains.
  recipients text[] NOT NULL CHECK (cardinality(recipients) <= 50 AND array_position(recipients, NULL) IS NULL),
  expires_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  revoked_by text,
  revoked_at timestamptz,
  revoked_reason text CHECK (length(revoked_reason) <= 300),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id),
  FOREIGN KEY (account_id, connection_id) REFERENCES email.connections (account_id, id),
  CONSTRAINT mailbox_grant_holder CHECK ((employee_id IS NULL) <> (department_id IS NULL)),
  CHECK ((revoked_by IS NULL) = (revoked_at IS NULL)),
  CHECK (revoked_reason IS NULL OR revoked_at IS NOT NULL),
  CHECK (NOT (may_send OR may_reply) OR cardinality(recipients) > 0),
  CHECK (expires_at IS NULL OR expires_at > created_at)
);
CREATE UNIQUE INDEX mailbox_grants_one_live ON email.mailbox_grants (account_id, employee_id, connection_id) WHERE revoked_at IS NULL AND employee_id IS NOT NULL;
CREATE UNIQUE INDEX mailbox_grants_one_live_per_department ON email.mailbox_grants (account_id, department_id, connection_id) WHERE revoked_at IS NULL AND department_id IS NOT NULL;
-- What a disconnect revokes, and what an employee's tools list: the live grants of a connection, of an employee, of a
-- department.
CREATE INDEX mailbox_grants_live_by_connection ON email.mailbox_grants (account_id, connection_id) WHERE revoked_at IS NULL;
CREATE INDEX mailbox_grants_by_employee ON email.mailbox_grants (account_id, employee_id, created_at DESC) WHERE employee_id IS NOT NULL;
CREATE INDEX mailbox_grants_by_department ON email.mailbox_grants (account_id, department_id, created_at DESC) WHERE department_id IS NOT NULL;
CREATE TRIGGER mailbox_grants_account_fixed BEFORE UPDATE ON email.mailbox_grants FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// 0.8.2 (P4): mail an employee proposes, and the mail a mailbox receives that automation takes.
//
// - email.outbound: one mail an employee proposed -- a reply, or a new mail -- from one of the account's mailboxes, and
//   what became of it: its intent and its sending in one row. Its sending is recorded BEFORE the provider is asked, so a
//   crash in between leaves it `sending`, which is never sent again by itself (`unknown`: a person says whether it was).
//   Its text is kept until EMAIL_LIMITS.outboundTextDays after it was settled; its digest (what an approval was given
//   for), its addresses and its subject stay. Its Message-ID is Orbit Web's own, so a reply to it is known for one: what
//   that reply starts is one automated step deeper than what proposed it.
// - email.watched_folders: the folder (Microsoft) or label (Gmail) of a mailbox an email event source watches -- the
//   source's own, fixed when it was made.
// - email.sync_state: how far Orbit Web has read a watched folder (the provider's own cursor), and its trouble.
const EMAIL_OUTBOUND = String.raw`
CREATE TABLE email.outbound (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  connection_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  -- The grant it was proposed under (before it is sent, the employee's grant on the mailbox AS IT IS THEN must let it go).
  grant_id uuid NOT NULL,
  -- The attempt that proposed it: its run, its assignment and its mission.
  run_id uuid,
  assignment_id uuid,
  mission_id uuid,
  operation text NOT NULL CHECK (operation IN ('reply', 'send')),
  -- A reply's: the provider's id of the mail it answers, that mail's Message-ID, the References it continues, and the
  -- provider's thread it joins.
  original_message_id text CHECK (length(original_message_id) BETWEEN 1 AND 512),
  in_reply_to text CHECK (length(in_reply_to) BETWEEN 3 AND 998),
  message_references text[] NOT NULL DEFAULT '{}' CHECK (cardinality(message_references) <= 10 AND array_position(message_references, NULL) IS NULL),
  provider_thread_id text CHECK (length(provider_thread_id) BETWEEN 1 AND 512),
  to_addresses text[] NOT NULL CHECK (cardinality(to_addresses) BETWEEN 1 AND 20 AND array_position(to_addresses, NULL) IS NULL),
  cc_addresses text[] NOT NULL DEFAULT '{}' CHECK (cardinality(cc_addresses) <= 20 AND array_position(cc_addresses, NULL) IS NULL),
  subject text NOT NULL CHECK (length(subject) <= 255),
  body_text text CHECK (length(body_text) <= 32768),
  body_cleared_at timestamptz,
  -- Of its addresses, subject and text, in one canonical form: what an approval is given for.
  content_digest text NOT NULL CHECK (content_digest ~ '^[0-9a-f]{64}$'),
  -- The Message-ID Orbit Web gives it.
  internet_message_id text NOT NULL CHECK (length(internet_message_id) BETWEEN 3 AND 998),
  causal_depth integer NOT NULL DEFAULT 0 CHECK (causal_depth BETWEEN 0 AND 100),
  state text NOT NULL CHECK (state IN ('draft', 'awaiting_approval', 'ready', 'sending', 'accepted_by_provider', 'unknown', 'needs_reconciliation', 'failed', 'refused', 'rejected', 'expired', 'cancelled')),
  reason text CHECK (length(reason) <= 500),
  approval_id text,
  decision_id text CHECK (length(decision_id) <= 100),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  sending_since timestamptz,
  -- What the provider named it once it took it (Gmail's id for the message sent; Graph names none).
  provider_message_id text CHECK (length(provider_message_id) BETWEEN 1 AND 512),
  accepted_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  UNIQUE (account_id, internet_message_id),
  FOREIGN KEY (account_id, connection_id) REFERENCES email.connections (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, grant_id) REFERENCES email.mailbox_grants (account_id, id),
  FOREIGN KEY (account_id, run_id) REFERENCES workforce.runs (account_id, id),
  FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, approval_id) REFERENCES governance.approvals (account_id, id),
  CHECK ((operation = 'reply') = (original_message_id IS NOT NULL AND in_reply_to IS NOT NULL)),
  -- A new mail continues nothing; the provider's thread it went into is known once the provider took it (Gmail's).
  CHECK (operation = 'reply' OR cardinality(message_references) = 0),
  CHECK (state <> 'awaiting_approval' OR approval_id IS NOT NULL),
  CHECK ((state = 'sending') = (sending_since IS NOT NULL)),
  CHECK ((state = 'accepted_by_provider') = (accepted_at IS NOT NULL)),
  -- Its text is cleared only once it is settled.
  CHECK ((body_text IS NULL) = (body_cleared_at IS NOT NULL)),
  CHECK (body_text IS NOT NULL OR state IN ('accepted_by_provider', 'failed', 'refused', 'rejected', 'expired', 'cancelled'))
);
CREATE INDEX outbound_by_account ON email.outbound (account_id, created_at DESC, id);
CREATE INDEX outbound_by_connection ON email.outbound (account_id, connection_id, created_at DESC, id);
-- What a disconnect cancels: a connection's mail not handed to its provider.
CREATE INDEX outbound_unsent ON email.outbound (account_id, connection_id) WHERE state IN ('draft', 'awaiting_approval', 'ready');
CREATE UNIQUE INDEX outbound_by_approval ON email.outbound (account_id, approval_id) WHERE approval_id IS NOT NULL;
-- What a mail that comes back is matched by when it names none of Orbit Web's Message-IDs: the provider's thread.
CREATE INDEX outbound_by_thread ON email.outbound (account_id, connection_id, provider_thread_id) WHERE provider_thread_id IS NOT NULL;
-- What retention reads: the texts still kept, and the drafts nobody proposed yet, of every account.
CREATE INDEX outbound_by_age ON email.outbound (updated_at) WHERE body_text IS NOT NULL;
CREATE INDEX outbound_drafts ON email.outbound (created_at) WHERE state = 'draft';
CREATE TRIGGER outbound_account_fixed BEFORE UPDATE ON email.outbound FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE email.watched_folders (
  account_id uuid NOT NULL,
  source_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  -- The provider's id for the folder (Microsoft) or the label (Gmail), and its name when it was chosen.
  folder_id text NOT NULL CHECK (length(folder_id) BETWEEN 1 AND 512),
  folder_name text NOT NULL CHECK (length(folder_name) <= 200),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, source_id),
  FOREIGN KEY (account_id, source_id) REFERENCES automation.event_sources (account_id, id),
  FOREIGN KEY (account_id, connection_id) REFERENCES email.connections (account_id, id)
);
-- What a sync reads: the sources watching a folder.
CREATE INDEX watched_folders_by_folder ON email.watched_folders (account_id, connection_id, folder_id);
CREATE TRIGGER watched_folders_account_fixed BEFORE UPDATE ON email.watched_folders FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE email.sync_state (
  account_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  folder_id text NOT NULL CHECK (length(folder_id) BETWEEN 1 AND 512),
  -- The provider's own way to what arrived since (Graph: the folder's delta link; Gmail: a history id). Null: not read
  -- yet -- the first read starts at that moment, and takes nothing received before it.
  cursor text CHECK (length(cursor) <= 4096),
  started_at timestamptz NOT NULL,
  last_received_at timestamptz,
  last_synced_at timestamptz,
  -- A sync of it under way holds it until then (another waits for its turn), as lease_holder: what a sync writes back
  -- is written only while it still holds it.
  lease_until timestamptz,
  lease_holder uuid,
  -- Its provider asked Orbit Web to wait (it throttled a read): no sync reads the mailbox's folders again before then.
  wait_until timestamptz,
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  resyncs integer NOT NULL DEFAULT 0 CHECK (resyncs >= 0),
  last_error text CHECK (length(last_error) <= 500),
  -- The messages ahead of the cursor its provider failed to give (by their id there: in how many runs) -- each waited
  -- for, so nothing after it is taken first, until it has failed so many runs; then it is passed over. Bounded: only the
  -- page ahead of the cursor is ever in it.
  unreadable jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(unreadable) = 'object' AND octet_length(unreadable::text) <= 65536),
  -- The messages passed over -- its provider would not give them, or kept failing to -- and why the last one was.
  passed_over integer NOT NULL DEFAULT 0 CHECK (passed_over >= 0),
  last_passed_over text CHECK (length(last_passed_over) <= 300),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, connection_id, folder_id),
  CHECK ((lease_until IS NULL) = (lease_holder IS NULL)),
  FOREIGN KEY (account_id, connection_id) REFERENCES email.connections (account_id, id)
);
CREATE TRIGGER sync_state_account_fixed BEFORE UPDATE ON email.sync_state FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// DELIVERY (Orbit Web 0.8.2): where a mission's accepted result goes, and what became of it.
//
// - delivery.destinations: somewhere outside a mission a result is delivered to, set up by a person: people of the
//   account (inbox), an https webhook, or exact addresses mailed from a connected mailbox. A webhook signs what it sends
//   with a secret Orbit Web made -- SEALED (the secret box, bound to the account and the destination), the one it replaced
//   still signing beside it until previous_secret_until -- and forgets both once it is retired. Disabled, or retired (for
//   ever), never deleted.
// - delivery.destination_revisions: where a destination delivers to, kept as revisions that never change. A webhook's
//   address is kept SEALED (a receiver often takes its own secret in it) and shown only by its origin.
// - delivery.deliveries: one accepted result to one recipient -- a schedule's (its address: an account's person, or an
//   outside one nothing of Orbit Web can send to) or a destination's at the revision it was decided for -- and how far
//   it got. It names the hand-in the owner accepted (its digest) and, for a webhook or a mail, exactly what is sent and
//   its digest (the database holds the two to each other): what an approval is given for. `send_job` names the one job
//   that may act on it now: any other finds nothing to do.
// - delivery.attempts: every try of a delivery, recorded BEFORE it is made: a try whose end nobody saw is never made
//   again by itself (a person says what became of it).
const DELIVERY = String.raw`
CREATE SCHEMA delivery;

CREATE TABLE delivery.destinations (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  kind text NOT NULL CHECK (kind IN ('inbox', 'webhook', 'email')),
  state text NOT NULL CHECK (state IN ('enabled', 'disabled', 'retired')),
  revision integer NOT NULL CHECK (revision >= 1),
  secret_sealed text CHECK (length(secret_sealed) <= 1000),
  secret_set_at timestamptz,
  previous_secret_sealed text CHECK (length(previous_secret_sealed) <= 1000),
  previous_secret_until timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  UNIQUE (account_id, id, kind),
  -- A webhook signs what it sends, until it is retired; nothing else has a secret.
  CHECK ((kind = 'webhook' AND state <> 'retired') = (secret_sealed IS NOT NULL)),
  CHECK ((secret_sealed IS NULL) = (secret_set_at IS NULL)),
  CHECK ((previous_secret_sealed IS NULL) = (previous_secret_until IS NULL)),
  CHECK (previous_secret_sealed IS NULL OR secret_sealed IS NOT NULL)
);
CREATE INDEX destinations_by_account ON delivery.destinations (account_id, lower(name), id);
CREATE TRIGGER destinations_account_fixed BEFORE UPDATE ON delivery.destinations FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE delivery.destination_revisions (
  account_id uuid NOT NULL,
  destination_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  kind text NOT NULL CHECK (kind IN ('inbox', 'webhook', 'email')),
  -- Where it delivers to, as it is shown: an inbox's addresses; a webhook's origin and whether it is inside the
  -- installation's network; an email destination's recipients.
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object' AND octet_length(settings::text) <= 8192 AND settings ->> 'kind' = kind),
  url_sealed text CHECK (length(url_sealed) <= 4096),
  connection_id uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, destination_id, revision),
  UNIQUE (account_id, destination_id, revision, kind),
  FOREIGN KEY (account_id, destination_id, kind) REFERENCES delivery.destinations (account_id, id, kind),
  FOREIGN KEY (account_id, connection_id) REFERENCES email.connections (account_id, id),
  CHECK ((kind = 'webhook') = (url_sealed IS NOT NULL)),
  CHECK ((kind = 'email') = (connection_id IS NOT NULL))
);
CREATE INDEX destination_revisions_by_connection ON delivery.destination_revisions (account_id, connection_id) WHERE connection_id IS NOT NULL;
CREATE FUNCTION delivery.revision_never_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a destination revision never changes' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER destination_revisions_fixed BEFORE UPDATE OR DELETE ON delivery.destination_revisions FOR EACH ROW EXECUTE FUNCTION delivery.revision_never_changes();

CREATE TABLE delivery.deliveries (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  mission_id uuid NOT NULL,
  handoff_id uuid NOT NULL,
  -- The accepted hand-in's digest: what the owner accepted, and what is delivered.
  digest text NOT NULL CHECK (length(digest) BETWEEN 1 AND 200),
  -- How it goes: into a person's Needs me, by a person (a schedule's outside recipient), to a webhook, or by mail.
  route text NOT NULL CHECK (route IN ('inbox', 'external', 'webhook', 'email')),
  -- Whom it goes to, for a person reading it: an address, a destination's recipients, a webhook's origin.
  recipient text NOT NULL CHECK (length(recipient) BETWEEN 1 AND 6000),
  destination_id uuid,
  destination_revision integer,
  -- Exactly what a webhook or a mail sends -- a webhook's body; a mail's subject and text, as JSON -- kept to send it again
  -- as it was decided, and its digest: what an approval is given for.
  payload text CHECK (length(payload) <= 65536),
  payload_digest text CHECK (payload_digest ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK (state IN ('PENDING', 'PENDING_CHANNEL', 'AWAITING_APPROVAL', 'READY', 'SENDING', 'RETRY_WAIT', 'SENT', 'ACCEPTED_BY_PROVIDER', 'NEEDS_RECONCILIATION', 'FAILED', 'CANCELLED')),
  -- Every try made (never reset), and the try it fails for good after (a person's resend gives it more).
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  attempt_limit integer NOT NULL DEFAULT 10 CHECK (attempt_limit BETWEEN 1 AND 1000),
  receipt text CHECK (length(receipt) <= 1000),
  detail text CHECK (length(detail) <= 1000),
  approval_id text,
  decision_id text CHECK (length(decision_id) <= 100),
  next_attempt_at timestamptz,
  sending_since timestamptz,
  -- A mail's Message-ID, Orbit Web's own: a reply to it is known for one.
  message_id text CHECK (length(message_id) BETWEEN 3 AND 998),
  -- The key of the one job that may send it now (null: none may): a job of another key -- one a person's word or a
  -- cancellation left behind -- does nothing.
  send_job text CHECK (length(send_job) BETWEEN 1 AND 300),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 600),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  UNIQUE (account_id, idempotency_key),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, handoff_id) REFERENCES workforce.handoffs (account_id, id),
  -- A destination's delivery goes the way its destination's kind does, to the revision it was decided for.
  FOREIGN KEY (account_id, destination_id, destination_revision, route) REFERENCES delivery.destination_revisions (account_id, destination_id, revision, kind),
  FOREIGN KEY (account_id, approval_id) REFERENCES governance.approvals (account_id, id),
  CHECK ((destination_id IS NULL) = (destination_revision IS NULL)),
  CHECK (route IN ('inbox', 'external') OR destination_id IS NOT NULL),
  CHECK (route <> 'external' OR destination_id IS NULL),
  CHECK ((route IN ('webhook', 'email')) = (payload_digest IS NOT NULL)),
  CHECK ((route IN ('webhook', 'email')) = (payload IS NOT NULL)),
  -- What is sent and its digest never part: an approval of one is an approval of the other.
  CHECK (payload IS NULL OR payload_digest = encode(sha256(convert_to(payload, 'UTF8')), 'hex')),
  CHECK (state NOT IN ('READY', 'SENDING', 'RETRY_WAIT') OR send_job IS NOT NULL),
  CHECK ((route = 'email') = (message_id IS NOT NULL)),
  CHECK (attempts <= attempt_limit),
  CHECK (state <> 'AWAITING_APPROVAL' OR approval_id IS NOT NULL),
  CHECK ((state = 'SENDING') = (sending_since IS NOT NULL)),
  CHECK ((state = 'RETRY_WAIT') = (next_attempt_at IS NOT NULL)),
  -- A provider's acceptance is a mail's alone (it says nothing of the mail's delivery).
  CHECK (state <> 'ACCEPTED_BY_PROVIDER' OR route = 'email')
);
CREATE INDEX deliveries_by_mission ON delivery.deliveries (account_id, mission_id, created_at, id);
CREATE INDEX deliveries_by_account ON delivery.deliveries (account_id, created_at DESC, id);
CREATE INDEX deliveries_by_state ON delivery.deliveries (account_id, state, created_at DESC, id);
CREATE INDEX deliveries_by_destination ON delivery.deliveries (account_id, destination_id, created_at DESC, id) WHERE destination_id IS NOT NULL;
CREATE UNIQUE INDEX deliveries_by_approval ON delivery.deliveries (account_id, approval_id) WHERE approval_id IS NOT NULL;
CREATE UNIQUE INDEX deliveries_by_message ON delivery.deliveries (account_id, message_id) WHERE message_id IS NOT NULL;
CREATE TRIGGER deliveries_account_fixed BEFORE UPDATE ON delivery.deliveries FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE delivery.attempts (
  account_id uuid NOT NULL,
  delivery_id uuid NOT NULL,
  attempt integer NOT NULL CHECK (attempt BETWEEN 1 AND 1000),
  state text NOT NULL CHECK (state IN ('sending', 'succeeded', 'failed', 'unknown')),
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  -- What the receiver answered (a webhook's HTTP status), and what Orbit Web made of it.
  http_status integer CHECK (http_status BETWEEN 100 AND 599),
  outcome text CHECK (length(outcome) <= 300),
  PRIMARY KEY (account_id, delivery_id, attempt),
  FOREIGN KEY (account_id, delivery_id) REFERENCES delivery.deliveries (account_id, id),
  CHECK ((state = 'sending') = (ended_at IS NULL))
);
CREATE TRIGGER attempts_account_fixed BEFORE UPDATE ON delivery.attempts FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// 0.8.2 (P6): what an employee's accepted work taught it -- its experience -- and what that rests on.
//
// - intelligence.grant_uses: what one attempt used under a grant, in a closed vocabulary -- a connector's reads
//   (connector:github, connector:azure), one of the company's repositories (repository:<catalog entry>), a knowledge base
//   (knowledge:<server>), a mailbox (mailbox:<connection>), a Teams account's conversations (teams:<connection>), a share of
//   its mission's data (share:<share>). Written by the tool door as a granted tool answers, and as an attempt's inputs are
//   staged; never by the employee. What an experience rests on is read from here, never from what its note says.
// - intelligence.experiences: one note an employee wrote in its work tree (/work/.orbit/experience/<name>.md), as Orbit
//   Web took it with one hand-in: what it says, the evidence it names (resolved to what its employee was given), what its
//   employee's attempts of that work used (its dependencies), and how far it got. What was taken never changes (what its
//   employee's search finds it by included); only its state moves, each move a line of its history. A note is KEPT
//   (published, then active) once it is written into its employee's desk and read back by its digest: one kept note of a
//   name per employee, and only active ones are searched.
// - intelligence.experience_history: every state an experience was put in, why, and by whom -- only ever added to.
const INTELLIGENCE = String.raw`
CREATE SCHEMA intelligence;

CREATE TABLE intelligence.grant_uses (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  run_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  scope text NOT NULL CHECK (scope ~ '^(connector:(github|azure)|(knowledge|mailbox|share|repository):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$'),
  first_used_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, run_id, scope),
  FOREIGN KEY (account_id, run_id) REFERENCES workforce.runs (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id)
);
CREATE INDEX grant_uses_by_work ON intelligence.grant_uses (account_id, assignment_id, employee_id);
CREATE TRIGGER grant_uses_account_fixed BEFORE UPDATE ON intelligence.grant_uses FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE intelligence.experiences (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  employee_id uuid NOT NULL,
  mission_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  -- The attempt that handed in, and the hand-in the note was taken with.
  run_id uuid NOT NULL,
  handoff_revision integer NOT NULL CHECK (handoff_revision >= 1),
  -- Its file's name (<name>.md).
  name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  -- What the note says: null for a note that was refused.
  kind text CHECK (kind IN ('lesson', 'procedure', 'technique', 'failure_pattern', 'tool_improvement')),
  title text CHECK (length(title) BETWEEN 1 AND 120),
  summary text CHECK (length(summary) BETWEEN 1 AND 600),
  tags text[] NOT NULL CHECK (cardinality(tags) <= 10 AND array_position(tags, NULL) IS NULL),
  -- Each reference its evidence names, with what it was found to be ([{ref, record}]).
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'array' AND jsonb_array_length(evidence) <= 10),
  -- What its employee's attempts of its work had used under a grant when it was taken (grant_uses' scopes).
  dependencies text[] NOT NULL CHECK (cardinality(dependencies) <= 500 AND array_position(dependencies, NULL) IS NULL),
  -- The note's text as it was taken (its line ends LF; null: it was refused), its file's size, and the SHA-256 of that
  -- text's UTF-8 bytes -- what is published, and checked again wherever it is read back.
  content text CHECK (octet_length(content) <= 32768),
  size bigint NOT NULL CHECK (size >= 0),
  content_digest text CHECK (content_digest ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK (state IN ('candidate', 'validated', 'invalid', 'accepted', 'discarded', 'published', 'active', 'quarantined', 'retired')),
  -- Why it is in its state: a refused note's problems, why it was discarded, quarantined or retired.
  reason text CHECK (length(reason) BETWEEN 1 AND 2000),
  -- What its employee's search finds it by (experience_search): the words of what it says, as it is taken -- its
  -- title's weighed A, its summary's and tags' B, the text's after its header D -- read by Orbit Web as it reads the
  -- words searched with (no language's rules, and never this database's own parser).
  search tsvector NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  UNIQUE (account_id, assignment_id, handoff_revision, name),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id),
  FOREIGN KEY (account_id, run_id) REFERENCES workforce.runs (account_id, id),
  FOREIGN KEY (account_id, assignment_id, handoff_revision) REFERENCES workforce.handoffs (account_id, assignment_id, revision),
  -- Only a refused note says nothing; every other one says all a note must.
  CHECK (state = 'invalid' OR (kind IS NOT NULL AND title IS NOT NULL AND summary IS NOT NULL AND content IS NOT NULL)),
  CHECK (content IS NULL OR content_digest IS NOT NULL),
  CHECK (state NOT IN ('invalid', 'discarded', 'quarantined', 'retired') OR reason IS NOT NULL)
);
-- What a mission's end settles: its notes still waiting for it.
CREATE INDEX experiences_open_by_mission ON intelligence.experiences (account_id, mission_id) WHERE state IN ('candidate', 'validated');
CREATE INDEX experiences_by_employee ON intelligence.experiences (account_id, employee_id, state, updated_at DESC);
-- One kept note of a name per employee: a note kept later of that name replaces the one before it.
CREATE UNIQUE INDEX experiences_one_kept_per_name ON intelligence.experiences (account_id, employee_id, name) WHERE state IN ('published', 'active');
-- What an employee's search reads: its own active notes.
CREATE INDEX experiences_search ON intelligence.experiences USING gin (search) WHERE state = 'active';
CREATE TRIGGER experiences_account_fixed BEFORE UPDATE ON intelligence.experiences FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE FUNCTION intelligence.experience_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.employee_id, NEW.mission_id, NEW.assignment_id, NEW.run_id, NEW.handoff_revision, NEW.name, NEW.kind, NEW.title, NEW.summary, NEW.tags, NEW.evidence, NEW.dependencies, NEW.content, NEW.size, NEW.content_digest, NEW.search, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.employee_id, OLD.mission_id, OLD.assignment_id, OLD.run_id, OLD.handoff_revision, OLD.name, OLD.kind, OLD.title, OLD.summary, OLD.tags, OLD.evidence, OLD.dependencies, OLD.content, OLD.size, OLD.content_digest, OLD.search, OLD.created_at) THEN
    RAISE EXCEPTION 'experience % is what its note said when it was taken: only its state moves', OLD.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER experience_fixed BEFORE UPDATE ON intelligence.experiences FOR EACH ROW EXECUTE FUNCTION intelligence.experience_fixed();

CREATE TABLE intelligence.experience_history (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  experience_id uuid NOT NULL,
  seq integer NOT NULL CHECK (seq >= 1),
  state text NOT NULL CHECK (state IN ('candidate', 'validated', 'invalid', 'accepted', 'discarded', 'published', 'active', 'quarantined', 'retired')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 2000),
  -- Who moved it: Orbit Web (system:<what>) or a person (owner:<account>).
  actor text NOT NULL CHECK (length(actor) BETWEEN 1 AND 200),
  -- The policy decision that let it move, when one did.
  decision_id text CHECK (length(decision_id) <= 100),
  at timestamptz NOT NULL,
  PRIMARY KEY (account_id, experience_id, seq),
  FOREIGN KEY (account_id, experience_id) REFERENCES intelligence.experiences (account_id, id)
);
CREATE FUNCTION intelligence.history_only_added() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'the history of an experience is only ever added to' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER experience_history_only_added BEFORE UPDATE OR DELETE ON intelligence.experience_history FOR EACH ROW EXECUTE FUNCTION intelligence.history_only_added();
CREATE TRIGGER experience_history_never_truncated BEFORE TRUNCATE ON intelligence.experience_history FOR EACH STATEMENT EXECUTE FUNCTION intelligence.history_only_added();
`;

// MIGRATION 17 (0.8.2, P8): COMPANY & DEPARTMENT OBJECTIVES (OKRs)
// - objectives.objectives: company or department goals with evaluation cadence, target date, and current status/progress.
// - objectives.key_results: measurable targets (manual or live performance metrics) attached to an objective.
// - objectives.evaluations: append-only history of scheduled and manual evaluations with per-KR measurements.
// - objectives.proposals: work proposals toward an objective; an accepted proposal spawns one mission with
//   origin_kind = 'objective', origin_ref = objective_id, external_ref = proposal_id.
const OBJECTIVES = String.raw`
CREATE SCHEMA objectives;

CREATE TABLE objectives.objectives (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  scope text NOT NULL CHECK (scope IN ('company', 'department')),
  department_id uuid,
  owner_employee_id uuid,
  state text NOT NULL CHECK (state IN ('draft', 'active', 'achieved', 'missed', 'cancelled')),
  cadence text NOT NULL CHECK (cadence IN ('manual', 'daily', 'weekly')),
  target_at timestamptz,
  next_eval_at timestamptz,
  last_eval_at timestamptz,
  last_status text CHECK (last_status IN ('on_track', 'at_risk', 'off_track', 'achieved', 'not_measured')),
  progress_pct numeric(5, 2) CHECK (progress_pct BETWEEN 0 AND 100),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  CHECK ((scope = 'department') = (department_id IS NOT NULL)),
  FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id),
  FOREIGN KEY (account_id, owner_employee_id) REFERENCES workforce.employees (account_id, id)
);
CREATE INDEX objectives_by_account ON objectives.objectives (account_id, state, updated_at DESC);
CREATE INDEX objectives_due_eval ON objectives.objectives (next_eval_at, id) WHERE state = 'active' AND cadence <> 'manual' AND next_eval_at IS NOT NULL;
CREATE TRIGGER objectives_account_fixed BEFORE UPDATE ON objectives.objectives FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE objectives.key_results (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  objective_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  metric_kind text NOT NULL CHECK (metric_kind IN ('manual', 'missions_completed', 'completion_rate', 'first_pass_rate', 'on_time_rate', 'active_experiences')),
  metric_window text NOT NULL DEFAULT '30d' CHECK (metric_window IN ('7d', '30d', '90d', 'all')),
  department_id uuid,
  employee_id uuid,
  unit text NOT NULL DEFAULT '' CHECK (length(unit) <= 40),
  direction text NOT NULL DEFAULT 'increase' CHECK (direction IN ('increase', 'decrease')),
  start_value double precision NOT NULL DEFAULT 0,
  target_value double precision NOT NULL,
  current_value double precision,
  progress_pct numeric(5, 2) CHECK (progress_pct BETWEEN 0 AND 100),
  weight integer NOT NULL DEFAULT 1 CHECK (weight BETWEEN 1 AND 100),
  last_measured_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  CHECK (start_value <> target_value),
  FOREIGN KEY (account_id, objective_id) REFERENCES objectives.objectives (account_id, id),
  FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id)
);
CREATE INDEX key_results_by_objective ON objectives.key_results (account_id, objective_id, created_at ASC);
CREATE TRIGGER key_results_account_fixed BEFORE UPDATE ON objectives.key_results FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE objectives.evaluations (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  objective_id uuid NOT NULL,
  trigger text NOT NULL CHECK (trigger IN ('scheduled', 'manual')),
  status text NOT NULL CHECK (status IN ('on_track', 'at_risk', 'off_track', 'achieved', 'not_measured')),
  progress_pct numeric(5, 2) CHECK (progress_pct BETWEEN 0 AND 100),
  summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 2000),
  measurements jsonb NOT NULL CHECK (jsonb_typeof(measurements) = 'array'),
  decision_id text CHECK (length(decision_id) <= 100),
  actor text NOT NULL CHECK (length(actor) BETWEEN 1 AND 200),
  evaluated_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, objective_id) REFERENCES objectives.objectives (account_id, id)
);
CREATE INDEX evaluations_by_objective ON objectives.evaluations (account_id, objective_id, evaluated_at DESC);
CREATE FUNCTION objectives.evaluations_only_added() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'objective evaluations are append-only' USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER evaluations_only_added BEFORE UPDATE OR DELETE ON objectives.evaluations FOR EACH ROW EXECUTE FUNCTION objectives.evaluations_only_added();
CREATE TRIGGER evaluations_never_truncated BEFORE TRUNCATE ON objectives.evaluations FOR EACH STATEMENT EXECUTE FUNCTION objectives.evaluations_only_added();

CREATE TABLE objectives.proposals (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  objective_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  goal text NOT NULL CHECK (length(goal) BETWEEN 1 AND 8000),
  deliverables jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(deliverables) = 'array'),
  acceptance_criteria text[] NOT NULL DEFAULT '{}'::text[] CHECK (cardinality(acceptance_criteria) <= 20 AND array_position(acceptance_criteria, NULL) IS NULL),
  target jsonb NOT NULL CHECK (jsonb_typeof(target) = 'object'),
  rationale text NOT NULL CHECK (length(rationale) BETWEEN 1 AND 2000),
  priority integer NOT NULL DEFAULT 5 CHECK (priority BETWEEN 1 AND 10),
  deadline timestamptz,
  state text NOT NULL CHECK (state IN ('pending', 'accepted', 'rejected', 'withdrawn')),
  proposed_by text NOT NULL CHECK (length(proposed_by) BETWEEN 1 AND 200),
  decision_id text CHECK (length(decision_id) <= 100),
  decided_by text CHECK (length(decided_by) BETWEEN 1 AND 200),
  decided_at timestamptz,
  decision_reason text CHECK (length(decision_reason) BETWEEN 1 AND 1000),
  mission_id uuid,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  CHECK ((state = 'accepted') = (mission_id IS NOT NULL)),
  CHECK ((state = 'pending') = (decided_at IS NULL)),
  FOREIGN KEY (account_id, objective_id) REFERENCES objectives.objectives (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id)
);
CREATE INDEX proposals_by_objective ON objectives.proposals (account_id, objective_id, created_at DESC);
CREATE TRIGGER proposals_account_fixed BEFORE UPDATE ON objectives.proposals FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// THE COMPANY'S RECORDS (0.8.2 operational hardening, P10): accepted work the company keeps, apart from any employee's
// desk. A DOCUMENT is one accepted hand-in kept in one scope -- the company's (the owner accepted a mission's final
// result) or one department's (its manager, the CEO above it, or the owner accepted what it produced) -- and its FILES
// are the hand-in's artifacts, named by id and hash: their bytes stay where the hand-in keeps them, and a blob a record
// names can never be deleted (ON DELETE RESTRICT). What a document says of its provenance never changes; only how it is
// kept (classification, retention) and its publication move. Records key on the company and the hand-in, never on whoever
// holds the CEO's or a manager's appointment: replacing them changes no record.
const RECORDS = String.raw`
CREATE SCHEMA records;

CREATE TABLE records.documents (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  scope text NOT NULL CONSTRAINT record_scope CHECK (scope IN ('company', 'department')),
  department_id uuid,
  mission_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  handoff_id uuid NOT NULL,
  handoff_revision integer NOT NULL CONSTRAINT record_handoff_revision CHECK (handoff_revision >= 1),
  handoff_digest text NOT NULL CONSTRAINT record_handoff_digest CHECK (handoff_digest ~ '^[0-9a-f]{64}$'),
  title text NOT NULL CONSTRAINT record_title CHECK (char_length(title) BETWEEN 1 AND 300),
  summary text NOT NULL CONSTRAINT record_summary CHECK (char_length(summary) <= 20000),
  file_names text NOT NULL DEFAULT '',
  excerpt text CONSTRAINT record_excerpt CHECK (excerpt IS NULL OR char_length(excerpt) <= 8000),
  producer_employee_id uuid NOT NULL,
  producer_department_id uuid,
  accepted_by text NOT NULL,
  accepted_by_kind text NOT NULL CONSTRAINT record_acceptor CHECK (accepted_by_kind IN ('owner', 'ceo', 'manager')),
  accepted_by_employee_id uuid,
  accepted_at timestamptz NOT NULL,
  origin_kind text NOT NULL CONSTRAINT record_origin CHECK (origin_kind IN ('person', 'schedule', 'ceo_chat', 'enterprise', 'trigger', 'objective')),
  template_id uuid,
  schedule_id uuid,
  series_key text NOT NULL CONSTRAINT record_series CHECK (char_length(series_key) BETWEEN 1 AND 200),
  classification text NOT NULL DEFAULT 'internal' CONSTRAINT record_classification CHECK (classification IN ('internal', 'restricted')),
  retention text NOT NULL DEFAULT 'permanent' CONSTRAINT record_retention CHECK (retention IN ('permanent', 'until')),
  retain_until timestamptz,
  publication text NOT NULL DEFAULT 'pending' CONSTRAINT record_publication CHECK (publication IN ('pending', 'published', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CONSTRAINT record_attempts CHECK (attempts >= 0),
  last_error text,
  published_at timestamptz,
  search tsvector GENERATED ALWAYS AS (to_tsvector('simple', title || ' ' || summary || ' ' || file_names || ' ' || coalesce(excerpt, ''))) STORED,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT record_account_id UNIQUE (account_id, id),
  CONSTRAINT record_department FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id),
  CONSTRAINT record_mission FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  CONSTRAINT record_assignment FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id),
  CONSTRAINT record_handoff FOREIGN KEY (account_id, handoff_id) REFERENCES workforce.handoffs (account_id, id),
  CONSTRAINT record_producer FOREIGN KEY (account_id, producer_employee_id) REFERENCES workforce.employees (account_id, id),
  CONSTRAINT record_producer_department FOREIGN KEY (account_id, producer_department_id) REFERENCES workforce.departments (account_id, id),
  CONSTRAINT record_acceptor_employee FOREIGN KEY (account_id, accepted_by_employee_id) REFERENCES workforce.employees (account_id, id),
  CONSTRAINT record_template FOREIGN KEY (account_id, template_id) REFERENCES workforce.mission_templates (account_id, id),
  CONSTRAINT record_schedule FOREIGN KEY (account_id, schedule_id) REFERENCES workforce.schedules (account_id, id),
  CONSTRAINT record_scope_department CHECK ((scope = 'department') = (department_id IS NOT NULL)),
  CONSTRAINT record_acceptor_named CHECK ((accepted_by_kind = 'owner') = (accepted_by_employee_id IS NULL)),
  CONSTRAINT record_kept_until CHECK ((retention = 'until') = (retain_until IS NOT NULL)),
  CONSTRAINT record_published CHECK ((publication = 'published') = (published_at IS NOT NULL)),
  CONSTRAINT record_failed CHECK (publication <> 'failed' OR last_error IS NOT NULL)
);
-- One record of a hand-in per scope (and department): an acceptance told twice makes nothing new.
CREATE UNIQUE INDEX one_record_per_handoff ON records.documents (account_id, scope, department_id, handoff_id) NULLS NOT DISTINCT;
CREATE INDEX records_recent ON records.documents (account_id, accepted_at DESC, id);
CREATE INDEX records_by_department ON records.documents (account_id, department_id, accepted_at DESC) WHERE scope = 'department';
CREATE INDEX records_by_mission ON records.documents (account_id, mission_id);
CREATE INDEX records_by_series ON records.documents (account_id, series_key, accepted_at DESC);
CREATE INDEX records_unpublished ON records.documents (account_id, created_at) WHERE publication <> 'published';
CREATE INDEX records_search ON records.documents USING GIN (search);
CREATE TRIGGER documents_account_fixed BEFORE UPDATE ON records.documents FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
-- What a record says of where it came from is kept as it was accepted.
CREATE FUNCTION records.document_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.scope <> OLD.scope OR NEW.department_id IS DISTINCT FROM OLD.department_id OR NEW.mission_id <> OLD.mission_id OR NEW.assignment_id <> OLD.assignment_id
     OR NEW.handoff_id <> OLD.handoff_id OR NEW.handoff_revision <> OLD.handoff_revision OR NEW.handoff_digest <> OLD.handoff_digest OR NEW.title <> OLD.title
     OR NEW.summary <> OLD.summary OR NEW.file_names <> OLD.file_names OR NEW.producer_employee_id <> OLD.producer_employee_id
     OR NEW.producer_department_id IS DISTINCT FROM OLD.producer_department_id OR NEW.accepted_by <> OLD.accepted_by OR NEW.accepted_by_kind <> OLD.accepted_by_kind
     OR NEW.accepted_by_employee_id IS DISTINCT FROM OLD.accepted_by_employee_id OR NEW.accepted_at <> OLD.accepted_at OR NEW.origin_kind <> OLD.origin_kind
     OR NEW.template_id IS DISTINCT FROM OLD.template_id OR NEW.schedule_id IS DISTINCT FROM OLD.schedule_id OR NEW.series_key <> OLD.series_key OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'record % keeps what it was accepted as', OLD.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER document_fixed BEFORE UPDATE ON records.documents FOR EACH ROW EXECUTE FUNCTION records.document_fixed();
CREATE FUNCTION records.document_kept() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'record % is the company''s: it is never deleted here', OLD.id USING ERRCODE = 'P0001';
END $$;
CREATE TRIGGER document_kept BEFORE DELETE ON records.documents FOR EACH ROW EXECUTE FUNCTION records.document_kept();

CREATE TABLE records.files (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  document_id uuid NOT NULL,
  artifact_id uuid NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CONSTRAINT record_file_kind CHECK (kind IN ('deliverable', 'attachment')),
  media_type text NOT NULL,
  size bigint NOT NULL CONSTRAINT record_file_size CHECK (size >= 0),
  sha256 text NOT NULL CONSTRAINT record_file_sha256 CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  verified_at timestamptz,
  CONSTRAINT record_file_account_id UNIQUE (account_id, id),
  CONSTRAINT record_file_once UNIQUE (account_id, document_id, artifact_id),
  CONSTRAINT record_file_document FOREIGN KEY (account_id, document_id) REFERENCES records.documents (account_id, id),
  CONSTRAINT record_file_artifact FOREIGN KEY (account_id, artifact_id) REFERENCES workforce.artifacts (account_id, id),
  -- The bytes a record names are never deleted while it names them.
  CONSTRAINT record_file_blob FOREIGN KEY (account_id, sha256) REFERENCES workforce.blobs (account_id, sha256) ON DELETE RESTRICT
);
CREATE INDEX record_files_by_document ON records.files (account_id, document_id, name);
CREATE TRIGGER files_account_fixed BEFORE UPDATE ON records.files FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE FUNCTION records.file_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'file % of a record is the company''s: it is never deleted here', OLD.id USING ERRCODE = 'P0001';
  END IF;
  IF NEW.document_id <> OLD.document_id OR NEW.artifact_id <> OLD.artifact_id OR NEW.name <> OLD.name OR NEW.kind <> OLD.kind OR NEW.media_type <> OLD.media_type
     OR NEW.size <> OLD.size OR NEW.sha256 <> OLD.sha256 THEN
    RAISE EXCEPTION 'file % of a record keeps what it was accepted as', OLD.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER file_fixed BEFORE UPDATE OR DELETE ON records.files FOR EACH ROW EXECUTE FUNCTION records.file_fixed();
`;

// (0.8.2) AN EMPLOYEE'S MANAGED REPOSITORIES: its own copy of each repository the company registered that its work brought
// in, kept across its missions on its workforce volume (repos/<catalog id>/repo.git, one per repository, every branch it
// was asked at in it) -- the upstream's own commits, a bounded depth of them, and the employee's ACCEPTED local work on
// top. Nothing here holds a credential, a URL or a file: the rows say where each line stands.
const EMPLOYEE_REPOSITORIES = String.raw`
-- workforce.employee_repositories: one line (a branch) of one employee's copy of one catalog repository. claim: the one
-- thing that may change the copy's line now -- a sync (CLONING, SYNCING), a promotion of accepted work or a person's
-- removal of the copy (the line keeps its state) -- what its answer is settled against, and the state the line goes back
-- to should a sync not run; one never settled is taken back once it is old.
CREATE TABLE workforce.employee_repositories (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  employee_id uuid NOT NULL,
  repository_id uuid NOT NULL,
  branch text NOT NULL CONSTRAINT managed_branch CHECK (char_length(branch) BETWEEN 1 AND 200),
  state text NOT NULL CONSTRAINT managed_state CHECK (state IN ('NOT_CLONED', 'CLONING', 'READY', 'SYNC_REQUIRED', 'SYNCING', 'LOCAL_CHANGES', 'CONFLICTED', 'ACCESS_REVOKED', 'FAILED', 'ARCHIVED')),
  upstream_revision text CONSTRAINT managed_upstream CHECK (upstream_revision ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  local_revision text CONSTRAINT managed_local CHECK (local_revision ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  ahead integer NOT NULL DEFAULT 0 CONSTRAINT managed_ahead CHECK (ahead >= 0),
  behind integer NOT NULL DEFAULT 0 CONSTRAINT managed_behind CHECK (behind >= 0),
  shallow boolean NOT NULL DEFAULT true,
  storage_bytes bigint NOT NULL DEFAULT 0 CONSTRAINT managed_bytes CHECK (storage_bytes >= 0),
  authorized_mode text CONSTRAINT managed_authorized CHECK (authorized_mode IN ('READ_ONLY', 'READ_WRITE')),
  authorized_branches text[] NOT NULL DEFAULT '{}',
  authorized_at timestamptz,
  last_synced_at timestamptz,
  last_error text CONSTRAINT managed_error CHECK (last_error IS NULL OR char_length(last_error) <= 1000),
  claim uuid,
  claimed_at timestamptz,
  claimed_for text CONSTRAINT managed_claimed_for CHECK (claimed_for IN ('sync', 'promotion', 'removal')),
  claimed_from text CONSTRAINT managed_claimed_from CHECK (claimed_from IN ('NOT_CLONED', 'READY', 'SYNC_REQUIRED', 'LOCAL_CHANGES', 'CONFLICTED', 'FAILED', 'ACCESS_REVOKED', 'ARCHIVED')),
  created_by text NOT NULL,
  first_assignment_id uuid,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CONSTRAINT managed_version CHECK (version >= 1),
  CONSTRAINT managed_account_id UNIQUE (account_id, id),
  CONSTRAINT managed_one_line UNIQUE (account_id, employee_id, repository_id, branch),
  CONSTRAINT managed_employee FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  CONSTRAINT managed_repository FOREIGN KEY (account_id, repository_id) REFERENCES workforce.repository_catalog (account_id, id),
  CONSTRAINT managed_first_assignment FOREIGN KEY (account_id, first_assignment_id) REFERENCES workforce.assignments (account_id, id),
  CONSTRAINT managed_claimed CHECK ((state IN ('CLONING', 'SYNCING')) = COALESCE(claimed_for = 'sync', false)),
  CONSTRAINT managed_claim_whole CHECK ((claim IS NULL) = (claimed_at IS NULL) AND (claim IS NULL) = (claimed_for IS NULL) AND (claim IS NULL) = (claimed_from IS NULL)),
  CONSTRAINT managed_failed CHECK (state <> 'FAILED' OR last_error IS NOT NULL)
);
CREATE INDEX employee_repositories_by_repository ON workforce.employee_repositories (account_id, repository_id);
CREATE INDEX employee_repositories_claimed ON workforce.employee_repositories (claimed_at) WHERE claim IS NOT NULL;
CREATE TRIGGER employee_repositories_account_fixed BEFORE UPDATE ON workforce.employee_repositories FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- workforce.assignment_repositories: the lines an assignment's work tree holds a clone of (/work/repos/<leaf>, borrowing
-- the copy's objects), and what became of its committed work once the assignment ended: promoted into the line (accepted),
-- or not (rejected, cancelled, failed, handed over, or the line no longer its employee's).
CREATE TABLE workforce.assignment_repositories (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  assignment_id uuid NOT NULL,
  managed_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  leaf text NOT NULL CONSTRAINT clone_leaf CHECK (leaf ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  branch text NOT NULL,
  -- The upstream revision and local line the clone was made from (what the attempt was told it is pinned to).
  upstream_revision text CONSTRAINT clone_upstream CHECK (upstream_revision ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  local_revision text CONSTRAINT clone_local CHECK (local_revision ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  cloned_at timestamptz NOT NULL,
  outcome text CONSTRAINT clone_outcome CHECK (outcome IN ('promoted', 'conflicted', 'nothing', 'not_promoted')),
  reason text CONSTRAINT clone_reason CHECK (reason IS NULL OR char_length(reason) <= 1000),
  decided_at timestamptz,
  PRIMARY KEY (account_id, assignment_id, managed_id),
  CONSTRAINT clone_leaf_once UNIQUE (account_id, assignment_id, employee_id, leaf),
  CONSTRAINT clone_assignment FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id),
  CONSTRAINT clone_line FOREIGN KEY (account_id, managed_id) REFERENCES workforce.employee_repositories (account_id, id),
  CONSTRAINT clone_employee FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  CONSTRAINT clone_decided CHECK ((outcome IS NULL) = (decided_at IS NULL))
);
CREATE INDEX assignment_repositories_by_line ON workforce.assignment_repositories (account_id, managed_id);
CREATE TRIGGER assignment_repositories_account_fixed BEFORE UPDATE ON workforce.assignment_repositories FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- workforce.employee_repository_versions: each promotion of accepted work into a line, numbered per copy (the line it
-- replaced is kept in the copy as refs/orbit/versions/<version>, the accepted commit as refs/orbit/accepted/<assignment>).
CREATE TABLE workforce.employee_repository_versions (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  managed_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  repository_id uuid NOT NULL,
  version integer NOT NULL CONSTRAINT promotion_version CHECK (version >= 1),
  assignment_id uuid NOT NULL,
  mission_id uuid NOT NULL,
  handoff_id uuid,
  commit_id text NOT NULL CONSTRAINT promotion_commit CHECK (commit_id ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  previous text CONSTRAINT promotion_previous CHECK (previous ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  local_after text CONSTRAINT promotion_local CHECK (local_after ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  upstream text CONSTRAINT promotion_upstream CHECK (upstream ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  how text NOT NULL CONSTRAINT promotion_how CHECK (how IN ('fast-forward', 'merge', 'already', 'conflicted')),
  settled boolean NOT NULL DEFAULT true,
  at timestamptz NOT NULL,
  PRIMARY KEY (account_id, managed_id, assignment_id),
  CONSTRAINT promotion_number_once UNIQUE (account_id, employee_id, repository_id, version),
  CONSTRAINT promotion_line FOREIGN KEY (account_id, managed_id) REFERENCES workforce.employee_repositories (account_id, id),
  CONSTRAINT promotion_assignment FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id),
  CONSTRAINT promotion_mission FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  CONSTRAINT promotion_handoff FOREIGN KEY (account_id, handoff_id) REFERENCES workforce.handoffs (account_id, id),
  CONSTRAINT promotion_settled CHECK (how = 'conflicted' OR settled)
);
CREATE TRIGGER employee_repository_versions_account_fixed BEFORE UPDATE ON workforce.employee_repository_versions FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

const SOFTWARE_FACTORY = `
CREATE SCHEMA factory;

-- One default Software Factory Engineer position per account, tied to the built-in SOFTWARE_FACTORY department.
CREATE TABLE factory.positions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  department_id uuid NOT NULL,
  position_kind text NOT NULL DEFAULT 'SOFTWARE_FACTORY_ENGINEER' CHECK (position_kind IN ('SOFTWARE_FACTORY_ENGINEER')),
  employee_id uuid,
  resource_strategy text NOT NULL DEFAULT 'MAX_AUTHORIZED' CHECK (resource_strategy IN ('FIXED', 'MAX_AUTHORIZED')),
  consent_granted_at timestamptz,
  consent_by text,
  suspended_at timestamptz,
  suspended_reason text CHECK (length(suspended_reason) <= 500),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  UNIQUE (account_id, department_id),
  UNIQUE (account_id, position_kind),
  FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  CONSTRAINT factory_position_consent CHECK ((consent_granted_at IS NULL) = (consent_by IS NULL))
);
CREATE TRIGGER factory_positions_account_fixed BEFORE UPDATE ON factory.positions FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- Database-level guard: SOFTWARE_FACTORY holds at most one active/non-archived permanent engineer and zero assistants.
CREATE FUNCTION factory.enforce_single_engineer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  dept_kind text;
  other_count integer;
BEGIN
  IF NEW.department_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT system_kind INTO dept_kind FROM workforce.departments WHERE account_id = NEW.account_id AND id = NEW.department_id;
  IF dept_kind = 'SOFTWARE_FACTORY' THEN
    IF NEW.kind <> 'permanent' THEN
      RAISE EXCEPTION 'SOFTWARE_FACTORY accepts no temporary assistants' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.employment NOT IN ('archived', 'deleted') THEN
      SELECT count(*) INTO other_count
        FROM workforce.employees
       WHERE account_id = NEW.account_id
         AND department_id = NEW.department_id
         AND id <> NEW.id
         AND employment NOT IN ('archived', 'deleted');
      IF other_count > 0 THEN
        RAISE EXCEPTION 'SOFTWARE_FACTORY accepts at most one permanent engineer' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER factory_single_engineer BEFORE INSERT OR UPDATE OF department_id, employment, kind ON workforce.employees FOR EACH ROW EXECUTE FUNCTION factory.enforce_single_engineer();

-- Database-level guard: the Software Factory Engineer profile keeps maxAssistants = 0, canDelegate = false, canHirePermanent = false.
CREATE FUNCTION factory.enforce_engineer_profile() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  dept_kind text;
BEGIN
  SELECT d.system_kind INTO dept_kind
    FROM workforce.employees e
    JOIN workforce.departments d ON d.account_id = e.account_id AND d.id = e.department_id
   WHERE e.account_id = NEW.account_id AND e.id = NEW.employee_id;
  IF dept_kind = 'SOFTWARE_FACTORY' THEN
    IF COALESCE((NEW.profile->>'maxAssistants')::integer, 0) <> 0
       OR COALESCE((NEW.profile->>'canDelegate')::boolean, false) <> false
       OR COALESCE((NEW.profile->>'canHirePermanent')::boolean, false) <> false THEN
      RAISE EXCEPTION 'SOFTWARE_FACTORY engineer profile forbids assistants, delegation and permanent hiring' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER factory_engineer_profile BEFORE INSERT ON workforce.employee_profiles FOR EACH ROW EXECUTE FUNCTION factory.enforce_engineer_profile();

-- Database-level guard: SOFTWARE_FACTORY neither grants nor receives delegation grants.
CREATE FUNCTION factory.enforce_no_delegation_grant() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  blocked boolean;
BEGIN
  IF NEW.state <> 'active' THEN
    RETURN NEW;
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM workforce.employees e
      JOIN workforce.departments d ON d.account_id = e.account_id AND d.id = e.department_id
     WHERE e.account_id = NEW.account_id AND e.id = NEW.employee_id AND d.system_kind = 'SOFTWARE_FACTORY'
    UNION ALL
    SELECT 1 FROM workforce.employees e
      JOIN workforce.departments d ON d.account_id = e.account_id AND d.id = e.department_id
     WHERE NEW.target_employee_id IS NOT NULL AND e.account_id = NEW.account_id AND e.id = NEW.target_employee_id AND d.system_kind = 'SOFTWARE_FACTORY'
    UNION ALL
    SELECT 1 FROM workforce.departments d
     WHERE NEW.target_department_id IS NOT NULL AND d.account_id = NEW.account_id AND d.id = NEW.target_department_id AND d.system_kind = 'SOFTWARE_FACTORY'
  ) INTO blocked;
  IF blocked THEN
    RAISE EXCEPTION 'SOFTWARE_FACTORY does not participate in delegation grants' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER factory_no_delegation_grant BEFORE INSERT OR UPDATE ON workforce.delegation_grants FOR EACH ROW EXECUTE FUNCTION factory.enforce_no_delegation_grant();

-- Versioned project bindings narrowing Software Factory authority over registered repositories, branches,
-- environments, databases, pipelines, export policy, and time/cost bounds.
CREATE TABLE factory.project_bindings (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  config jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  archived_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id)
);
CREATE UNIQUE INDEX factory_project_bindings_name ON factory.project_bindings (account_id, lower(name)) WHERE archived_at IS NULL;
CREATE TRIGGER factory_project_bindings_account_fixed BEFORE UPDATE ON factory.project_bindings FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- Versioned requirement containers (direct owner drafts or CEO research-backed accepted outcomes).
CREATE TABLE factory.requirements (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  state text NOT NULL CHECK (state IN ('draft', 'accepted', 'superseded', 'rejected')),
  current_revision_id uuid,
  current_revision_no integer NOT NULL DEFAULT 1 CHECK (current_revision_no >= 1),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id)
);
CREATE TRIGGER factory_requirements_account_fixed BEFORE UPDATE ON factory.requirements FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- Immutable requirement revisions with canonical server-side SHA-256 digests and provenance pins.
CREATE TABLE factory.requirement_revisions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  requirement_id uuid NOT NULL,
  revision_no integer NOT NULL CHECK (revision_no >= 1),
  format_revision integer NOT NULL DEFAULT 1 CHECK (format_revision >= 1),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK (state IN ('draft', 'accepted', 'superseded', 'rejected')),
  source_kind text NOT NULL CHECK (source_kind IN ('direct', 'ceo_research')),
  conversation_id uuid,
  proposal_id uuid,
  source_mission_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_record_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  handoff_hashes jsonb NOT NULL DEFAULT '[]'::jsonb,
  file_hashes jsonb NOT NULL DEFAULT '[]'::jsonb,
  objective text NOT NULL CHECK (length(objective) BETWEEN 1 AND 4000),
  functional_requirements jsonb NOT NULL DEFAULT '[]'::jsonb,
  non_functional_requirements jsonb NOT NULL DEFAULT '[]'::jsonb,
  acceptance_criteria jsonb NOT NULL,
  constraints jsonb NOT NULL DEFAULT '[]'::jsonb,
  exclusions jsonb NOT NULL DEFAULT '[]'::jsonb,
  risks jsonb NOT NULL DEFAULT '[]'::jsonb,
  deliverables jsonb NOT NULL,
  project_binding_id uuid,
  accepted_by text,
  accepted_at timestamptz,
  accepted_note text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  UNIQUE (account_id, requirement_id, revision_no),
  FOREIGN KEY (account_id, requirement_id) REFERENCES factory.requirements (account_id, id),
  FOREIGN KEY (account_id, conversation_id) REFERENCES executive.conversations (account_id, id),
  FOREIGN KEY (account_id, proposal_id) REFERENCES executive.messages (account_id, id),
  FOREIGN KEY (account_id, project_binding_id) REFERENCES factory.project_bindings (account_id, id)
);
ALTER TABLE factory.requirements
  ADD CONSTRAINT factory_requirements_current_revision
  FOREIGN KEY (account_id, current_revision_id)
  REFERENCES factory.requirement_revisions (account_id, id)
  DEFERRABLE INITIALLY DEFERRED;
CREATE TRIGGER factory_requirement_revisions_account_fixed BEFORE UPDATE ON factory.requirement_revisions FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE FUNCTION factory.requirement_revision_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'requirement revision % is immutable history', OLD.id USING ERRCODE = 'P0001';
  END IF;
  IF NEW.digest <> OLD.digest
     OR NEW.format_revision <> OLD.format_revision
     OR NEW.source_kind <> OLD.source_kind
     OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
     OR NEW.proposal_id IS DISTINCT FROM OLD.proposal_id
     OR NEW.source_mission_ids IS DISTINCT FROM OLD.source_mission_ids
     OR NEW.source_record_ids IS DISTINCT FROM OLD.source_record_ids
     OR NEW.handoff_hashes IS DISTINCT FROM OLD.handoff_hashes
     OR NEW.file_hashes IS DISTINCT FROM OLD.file_hashes
     OR NEW.objective <> OLD.objective
     OR NEW.functional_requirements IS DISTINCT FROM OLD.functional_requirements
     OR NEW.non_functional_requirements IS DISTINCT FROM OLD.non_functional_requirements
     OR NEW.acceptance_criteria IS DISTINCT FROM OLD.acceptance_criteria
     OR NEW.constraints IS DISTINCT FROM OLD.constraints
     OR NEW.exclusions IS DISTINCT FROM OLD.exclusions
     OR NEW.risks IS DISTINCT FROM OLD.risks
     OR NEW.deliverables IS DISTINCT FROM OLD.deliverables
     OR NEW.project_binding_id IS DISTINCT FROM OLD.project_binding_id THEN
    RAISE EXCEPTION 'requirement revision % content cannot be mutated; create a new revision', OLD.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER factory_requirement_revision_immutable BEFORE UPDATE OR DELETE ON factory.requirement_revisions FOR EACH ROW EXECUTE FUNCTION factory.requirement_revision_immutable();

-- Explicit owner-authorized transfer decision, permanently unique per (account_id, source_revision_id).
CREATE TABLE factory.transfer_decisions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  requirement_id uuid NOT NULL,
  source_revision_id uuid NOT NULL,
  requirement_digest text NOT NULL CHECK (requirement_digest ~ '^[0-9a-f]{64}$'),
  transfer_digest text NOT NULL CHECK (transfer_digest ~ '^[0-9a-f]{64}$'),
  project_binding_id uuid,
  binding_revision integer,
  binding_digest text CHECK (binding_digest IS NULL OR binding_digest ~ '^[0-9a-f]{64}$'),
  delivery_target text NOT NULL CHECK (delivery_target IN ('LOCAL_VERIFIED', 'PR_VERIFIED', 'STAGING_VERIFIED', 'PRODUCTION_VERIFIED')),
  mandatory_checks jsonb NOT NULL,
  excluded_stages jsonb NOT NULL,
  department_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  appointment_id uuid NOT NULL,
  appointment_revision integer NOT NULL CHECK (appointment_revision >= 1),
  owner_actor text NOT NULL,
  confirmed_at timestamptz NOT NULL,
  note text NOT NULL DEFAULT '',
  UNIQUE (account_id, id),
  UNIQUE (account_id, source_revision_id),
  FOREIGN KEY (account_id, requirement_id) REFERENCES factory.requirements (account_id, id),
  FOREIGN KEY (account_id, source_revision_id) REFERENCES factory.requirement_revisions (account_id, id),
  FOREIGN KEY (account_id, project_binding_id) REFERENCES factory.project_bindings (account_id, id),
  FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, appointment_id) REFERENCES workforce.appointments (account_id, id)
);
CREATE TRIGGER factory_transfer_decisions_account_fixed BEFORE UPDATE ON factory.transfer_decisions FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- Stable Software Work Order linked 1:1 with exactly one accepted revision, one transfer decision, one mission, and one root assignment.
CREATE TABLE factory.orders (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  requirement_id uuid NOT NULL,
  source_revision_id uuid NOT NULL,
  transfer_decision_id uuid NOT NULL,
  mission_id uuid NOT NULL,
  root_assignment_id uuid NOT NULL,
  department_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  project_binding_id uuid,
  binding_revision integer,
  delivery_target text NOT NULL CHECK (delivery_target IN ('LOCAL_VERIFIED', 'PR_VERIFIED', 'STAGING_VERIFIED', 'PRODUCTION_VERIFIED')),
  requirement_digest text NOT NULL CHECK (requirement_digest ~ '^[0-9a-f]{64}$'),
  transfer_digest text NOT NULL CHECK (transfer_digest ~ '^[0-9a-f]{64}$'),
  mandatory_checks jsonb NOT NULL,
  excluded_stages jsonb NOT NULL,
  work_order_cpu_ceiling_millis integer CHECK (work_order_cpu_ceiling_millis IS NULL OR work_order_cpu_ceiling_millis >= 1),
  work_order_memory_ceiling_mib integer CHECK (work_order_memory_ceiling_mib IS NULL OR work_order_memory_ceiling_mib >= 1),
  stage text NOT NULL DEFAULT 'INTAKE' CHECK (stage IN ('INTAKE', 'DISCOVERY', 'DESIGN', 'IMPLEMENTATION', 'VERIFICATION', 'BOUNDED_REPAIR', 'CANDIDATE', 'PR_AND_CI', 'RELEASE', 'POST_RELEASE_VERIFICATION', 'DELIVERY')),
  state text NOT NULL DEFAULT 'AUTHORIZED',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (account_id, id),
  UNIQUE (account_id, source_revision_id),
  UNIQUE (account_id, transfer_decision_id),
  UNIQUE (account_id, mission_id),
  UNIQUE (account_id, root_assignment_id),
  FOREIGN KEY (account_id, requirement_id) REFERENCES factory.requirements (account_id, id),
  FOREIGN KEY (account_id, source_revision_id) REFERENCES factory.requirement_revisions (account_id, id),
  FOREIGN KEY (account_id, transfer_decision_id) REFERENCES factory.transfer_decisions (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, root_assignment_id) REFERENCES workforce.assignments (account_id, id),
  FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, project_binding_id) REFERENCES factory.project_bindings (account_id, id)
);
CREATE TRIGGER factory_orders_account_fixed BEFORE UPDATE ON factory.orders FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- Distinct owner consent for the read-only Orbit Engine subset executed in Software Factory workstations (ADR 0065 §9).
-- Separate from app.plugin_grants (native Claude Code plugin consent): digest changes or revocation refuse execution immediately.
CREATE TABLE factory.engine_consents (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  artifact_kind text NOT NULL CHECK (artifact_kind IN ('orbit_engine_subset')),
  approved_digest text NOT NULL CHECK (approved_digest ~ '^[0-9a-f]{64}$'),
  engine_version text,
  approved boolean NOT NULL,
  decided_by text NOT NULL,
  decided_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by text,
  reason text NOT NULL DEFAULT '',
  PRIMARY KEY (account_id, artifact_kind)
);
CREATE TRIGGER factory_engine_consents_account_fixed BEFORE UPDATE ON factory.engine_consents FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- Bounded receipts of governed Orbit Engine operations invoked through the Factory tool bridge.
CREATE TABLE factory.engine_receipts (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  order_id uuid NOT NULL,
  run_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  fence integer NOT NULL CHECK (fence >= 1),
  command_key text NOT NULL,
  command_version text NOT NULL,
  engine_digest text NOT NULL CHECK (engine_digest ~ '^[0-9a-f]{64}$'),
  runtime text NOT NULL,
  args_digest text NOT NULL CHECK (args_digest ~ '^[0-9a-f]{64}$'),
  exit_code integer,
  outcome text NOT NULL CHECK (outcome IN ('ok', 'error', 'refused')),
  output_digest text NOT NULL CHECK (output_digest ~ '^[0-9a-f]{64}$'),
  output_bytes integer NOT NULL CHECK (output_bytes >= 0),
  truncated boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, order_id) REFERENCES factory.orders (account_id, id),
  FOREIGN KEY (account_id, run_id) REFERENCES workforce.runs (account_id, id),
  FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id)
);
CREATE TRIGGER factory_engine_receipts_account_fixed BEFORE UPDATE ON factory.engine_receipts FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE INDEX factory_engine_receipts_by_order ON factory.engine_receipts (account_id, order_id, created_at DESC);

-- Durable engineering checkpoints per Software Work Order (ADR 0065 §13): holds pins, digests, candidate tree,
-- waiting state, budgets, runtime and repair counts -- never secrets or native provider transcripts.
CREATE TABLE factory.checkpoints (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  order_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  fence integer NOT NULL CHECK (fence >= 1),
  order_digest text NOT NULL CHECK (order_digest ~ '^[0-9a-f]{64}$'),
  requirement_digest text NOT NULL CHECK (requirement_digest ~ '^[0-9a-f]{64}$'),
  stage text NOT NULL CHECK (stage IN ('INTAKE', 'DISCOVERY', 'DESIGN', 'IMPLEMENTATION', 'VERIFICATION', 'BOUNDED_REPAIR', 'CANDIDATE', 'PR_AND_CI', 'RELEASE', 'POST_RELEASE_VERIFICATION', 'DELIVERY')),
  completed_step text NOT NULL,
  next_precondition text,
  candidate_ref text,
  base_commit text,
  candidate_commit text,
  candidate_tree text,
  input_pins jsonb NOT NULL DEFAULT '{}'::jsonb,
  engine_digest text,
  adapter_digests jsonb NOT NULL DEFAULT '{}'::jsonb,
  receipt_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  consumed_budgets jsonb NOT NULL DEFAULT '{}'::jsonb,
  current_runtime text,
  waiting_reason text,
  pending_decision_key text,
  external_op_ref text,
  repair_count integer NOT NULL DEFAULT 0 CHECK (repair_count >= 0),
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, order_id) REFERENCES factory.orders (account_id, id),
  FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id)
);
CREATE TRIGGER factory_checkpoints_account_fixed BEFORE UPDATE ON factory.checkpoints FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE INDEX factory_checkpoints_by_order ON factory.checkpoints (account_id, order_id, created_at DESC);

-- Structured evidence records collected during discovery and engineering (ADR 0065 §10):
-- classifies every claim honestly (OBSERVED, VERIFIED, INFERRED, UNKNOWN, BLOCKED) with freshness and explicit drift/conflict links.
CREATE TABLE factory.evidence_records (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  order_id uuid NOT NULL,
  criterion_key text,
  classification text NOT NULL CHECK (classification IN ('OBSERVED', 'VERIFIED', 'INFERRED', 'UNKNOWN', 'BLOCKED')),
  source_kind text NOT NULL,
  environment text NOT NULL,
  revision text NOT NULL,
  observed_at timestamptz NOT NULL,
  freshness_seconds integer NOT NULL CHECK (freshness_seconds >= 0),
  redacted_ref text NOT NULL,
  summary text NOT NULL,
  conflict_with_id uuid,
  recorded_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, order_id) REFERENCES factory.orders (account_id, id),
  FOREIGN KEY (account_id, conflict_with_id) REFERENCES factory.evidence_records (account_id, id)
);
CREATE TRIGGER factory_evidence_records_account_fixed BEFORE UPDATE ON factory.evidence_records FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE INDEX factory_evidence_records_by_order ON factory.evidence_records (account_id, order_id, observed_at DESC);

-- Trusted independent verification receipts (ADR 0065 §14): written exclusively by the independent verifier outside
-- editable employee workspaces, cryptographically bound to requirement, transfer, candidate tree, pinned suite, and runner.
CREATE TABLE factory.verification_receipts (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  order_id uuid NOT NULL,
  criterion_key text NOT NULL,
  requirement_digest text NOT NULL CHECK (requirement_digest ~ '^[0-9a-f]{64}$'),
  transfer_digest text NOT NULL CHECK (transfer_digest ~ '^[0-9a-f]{64}$'),
  source_commit text NOT NULL,
  candidate_tree text NOT NULL,
  suite_key text NOT NULL,
  suite_version text NOT NULL,
  fixture_revision text NOT NULL,
  environment text NOT NULL,
  runtime text NOT NULL,
  runner_key text NOT NULL,
  expected_tests jsonb NOT NULL,
  executed_tests jsonb NOT NULL,
  passed_count integer NOT NULL CHECK (passed_count >= 0),
  failed_count integer NOT NULL CHECK (failed_count >= 0),
  skipped_count integer NOT NULL CHECK (skipped_count >= 0),
  verdict text NOT NULL CHECK (verdict IN ('PASS', 'FAIL', 'INVALIDATED')),
  invalidation_reason text,
  artifact_hash text NOT NULL CHECK (artifact_hash ~ '^[0-9a-f]{64}$'),
  verifier_signature text NOT NULL CHECK (verifier_signature ~ '^[0-9a-f]{64}$'),
  verified_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, order_id) REFERENCES factory.orders (account_id, id)
);
CREATE TRIGGER factory_verification_receipts_account_fixed BEFORE UPDATE ON factory.verification_receipts FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE INDEX factory_verification_receipts_by_order ON factory.verification_receipts (account_id, order_id, verified_at DESC);

-- GOVERNED DATABASE INTELLIGENCE (ADR 0065 §11):
-- Registered tenant-scoped database destinations, live role/TLS security attestations, and bounded query receipts.
-- Credentials live strictly in the protected CredentialStore referenced by credential_ref -- NEVER in SQL, prompts or tool containers.
CREATE SCHEMA db_intelligence;

CREATE TABLE db_intelligence.connections (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  name text NOT NULL,
  engine text NOT NULL CHECK (engine IN ('postgresql', 'mssql', 'mysql')),
  environment text NOT NULL CHECK (environment IN ('local', 'dev', 'staging', 'production')),
  host text NOT NULL,
  port integer NOT NULL CHECK (port BETWEEN 1 AND 65535),
  database_name text NOT NULL,
  tls_mode text NOT NULL CHECK (tls_mode IN ('require', 'verify-ca', 'verify-full', 'disable-dev-only')),
  credential_ref text NOT NULL,
  credential_version integer NOT NULL DEFAULT 1 CHECK (credential_version >= 1),
  allowed_schemas text[] NOT NULL DEFAULT ARRAY['public'],
  allowed_tables text[] NOT NULL DEFAULT '{}',
  allowed_views text[] NOT NULL DEFAULT '{}',
  allowed_functions text[] NOT NULL DEFAULT '{}',
  masked_columns jsonb NOT NULL DEFAULT '{}'::jsonb,
  tenant_filter_column text,
  tenant_filter_value text,
  allow_provider_export boolean NOT NULL DEFAULT false,
  max_rows integer NOT NULL DEFAULT 100 CHECK (max_rows BETWEEN 1 AND 1000),
  max_bytes integer NOT NULL DEFAULT 65536 CHECK (max_bytes BETWEEN 512 AND 1048576),
  statement_timeout_ms integer NOT NULL DEFAULT 5000 CHECK (statement_timeout_ms BETWEEN 100 AND 30000),
  lock_timeout_ms integer NOT NULL DEFAULT 1000 CHECK (lock_timeout_ms BETWEEN 50 AND 10000),
  max_concurrency integer NOT NULL DEFAULT 2 CHECK (max_concurrency BETWEEN 1 AND 10),
  archived_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id)
);
CREATE UNIQUE INDEX db_intelligence_connections_name_live ON db_intelligence.connections (account_id, lower(name)) WHERE archived_at IS NULL;
CREATE TRIGGER db_intelligence_connections_account_fixed BEFORE UPDATE ON db_intelligence.connections FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE db_intelligence.attestations (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  connection_id uuid NOT NULL,
  credential_version integer NOT NULL CHECK (credential_version >= 1),
  passed boolean NOT NULL,
  server_version text,
  effective_database text,
  effective_role text,
  is_superuser boolean NOT NULL,
  is_bypass_rls boolean NOT NULL,
  is_db_owner boolean NOT NULL,
  is_schema_owner boolean NOT NULL,
  memberships jsonb NOT NULL DEFAULT '[]'::jsonb,
  excessive_privileges jsonb NOT NULL DEFAULT '[]'::jsonb,
  tls_verified boolean NOT NULL,
  rejection_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  attested_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, connection_id) REFERENCES db_intelligence.connections (account_id, id)
);
CREATE TRIGGER db_intelligence_attestations_account_fixed BEFORE UPDATE ON db_intelligence.attestations FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE INDEX db_intelligence_attestations_latest ON db_intelligence.attestations (account_id, connection_id, attested_at DESC);

CREATE TABLE db_intelligence.query_receipts (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  connection_id uuid NOT NULL,
  employee_id uuid,
  run_id uuid,
  operation_kind text NOT NULL,
  statement_digest text NOT NULL CHECK (statement_digest ~ '^[0-9a-f]{64}$'),
  outcome text NOT NULL CHECK (outcome IN ('ok', 'refused', 'cancelled', 'error')),
  row_count integer NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  byte_count integer NOT NULL DEFAULT 0 CHECK (byte_count >= 0),
  masked_fields jsonb NOT NULL DEFAULT '[]'::jsonb,
  provider_exported boolean NOT NULL DEFAULT false,
  refusal_code text,
  executed_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, connection_id) REFERENCES db_intelligence.connections (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, run_id) REFERENCES workforce.runs (account_id, id)
);
CREATE TRIGGER db_intelligence_query_receipts_account_fixed BEFORE UPDATE ON db_intelligence.query_receipts FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE INDEX db_intelligence_query_receipts_by_conn ON db_intelligence.query_receipts (account_id, connection_id, executed_at DESC);

-- Separate write credentials, redacted write receipts & ADR 0037 isolated fixture write grants (ADR 0065 §11.2):
CREATE TABLE db_intelligence.write_credentials (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  connection_id uuid NOT NULL,
  credential_ref text NOT NULL,
  credential_version integer NOT NULL DEFAULT 1 CHECK (credential_version >= 1),
  allowed_schemas text[] NOT NULL DEFAULT ARRAY['public'],
  max_affected_rows_cap integer NOT NULL DEFAULT 100 CHECK (max_affected_rows_cap BETWEEN 1 AND 10000),
  set_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  UNIQUE (account_id, connection_id),
  FOREIGN KEY (account_id, connection_id) REFERENCES db_intelligence.connections (account_id, id)
);
CREATE TRIGGER db_intelligence_write_credentials_account_fixed BEFORE UPDATE ON db_intelligence.write_credentials FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE db_intelligence.write_receipts (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  connection_id uuid NOT NULL,
  proposal_id uuid,
  witness_key text NOT NULL,
  statement_digest text NOT NULL CHECK (statement_digest ~ '^[0-9a-f]{64}$'),
  params_digest text NOT NULL CHECK (params_digest ~ '^[0-9a-f]{64}$'),
  max_affected_rows integer NOT NULL CHECK (max_affected_rows >= 0),
  actual_affected_rows integer NOT NULL DEFAULT 0 CHECK (actual_affected_rows >= 0),
  outcome text NOT NULL CHECK (outcome IN ('committed', 'rolled_back', 'refused', 'unknown')),
  reason text,
  executed_by text NOT NULL,
  executed_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  UNIQUE (account_id, connection_id, witness_key),
  FOREIGN KEY (account_id, connection_id) REFERENCES db_intelligence.connections (account_id, id)
);
CREATE TRIGGER db_intelligence_write_receipts_account_fixed BEFORE UPDATE ON db_intelligence.write_receipts FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE db_intelligence.fixture_grants (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  order_id uuid NOT NULL,
  fixture_ref text NOT NULL,
  operation_kind text NOT NULL,
  candidate_tree text NOT NULL,
  attempt_no integer NOT NULL CHECK (attempt_no >= 1),
  max_operations integer NOT NULL CHECK (max_operations BETWEEN 1 AND 100),
  used_operations integer NOT NULL DEFAULT 0 CHECK (used_operations >= 0),
  independent_oracle_ref text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  minted_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, order_id) REFERENCES factory.orders (account_id, id)
);
CREATE TRIGGER db_intelligence_fixture_grants_account_fixed BEFORE UPDATE ON db_intelligence.fixture_grants FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- AUTONOMOUS CAPABILITY REGISTRY (ADR 0065 §12):
-- Versioned, digest-pinned governed capabilities (workflow playbooks, mappings, restricted broker adapters).
-- Never self-imported into the control plane; revocation/retirement/rollback enforced immediately at the tool door.
CREATE TABLE factory.capabilities (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  capability_key text NOT NULL,
  version text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('workflow', 'adapter', 'mapping')),
  transport text NOT NULL,
  semantic_contract text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('employee', 'project', 'company')),
  project_binding_id uuid,
  employee_id uuid,
  dependency_closure jsonb NOT NULL DEFAULT '[]'::jsonb,
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  effects jsonb NOT NULL DEFAULT '[]'::jsonb,
  command_schemas jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_manifest jsonb NOT NULL,
  conformance_witness jsonb,
  policy_verdict text NOT NULL CHECK (policy_verdict IN ('pending', 'allowed', 'requires_consent', 'denied')),
  state text NOT NULL CHECK (state IN ('draft', 'validated', 'active', 'revoked', 'retired', 'rolled_back')),
  generation_depth integer NOT NULL DEFAULT 1 CHECK (generation_depth BETWEEN 0 AND 1),
  repair_attempts integer NOT NULL DEFAULT 0 CHECK (repair_attempts BETWEEN 0 AND 2),
  reuse_count integer NOT NULL DEFAULT 0 CHECK (reuse_count >= 0),
  consent_by text,
  consent_at timestamptz,
  activated_at timestamptz,
  revoked_at timestamptz,
  revoked_reason text,
  previous_revision_id uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  UNIQUE (account_id, capability_key, version),
  FOREIGN KEY (account_id, project_binding_id) REFERENCES factory.project_bindings (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, previous_revision_id) REFERENCES factory.capabilities (account_id, id)
);
CREATE TRIGGER factory_capabilities_account_fixed BEFORE UPDATE ON factory.capabilities FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE INDEX factory_capabilities_active ON factory.capabilities (account_id, capability_key, state);

-- Attempt-boundary runtime selection records (ADR 0065 §9):
-- Persists fixed or owner-authorized automatic selection across Claude Code, Codex and Antigravity at new attempt
-- boundaries only, never mutating an executing runtime and keeping unknown quota/cost strictly UNKNOWN.
CREATE TABLE factory.runtime_selections (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  order_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  fence integer NOT NULL CHECK (fence >= 1),
  selection_mode text NOT NULL CHECK (selection_mode IN ('FIXED', 'AUTO_AUTHORIZED')),
  selected_runtime text NOT NULL CHECK (selected_runtime IN ('claude', 'codex', 'agy')),
  connection_id uuid NOT NULL,
  model text NOT NULL,
  effort text,
  cost_visibility text NOT NULL CHECK (cost_visibility IN ('MEASURED', 'UNKNOWN')),
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  excluded_candidates jsonb NOT NULL DEFAULT '[]'::jsonb,
  previous_runtime text CHECK (previous_runtime IS NULL OR previous_runtime IN ('claude', 'codex', 'agy')),
  decided_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, order_id) REFERENCES factory.orders (account_id, id),
  FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id),
  FOREIGN KEY (account_id, connection_id) REFERENCES app.ai_connections (account_id, id)
);
CREATE TRIGGER factory_runtime_selections_account_fixed BEFORE UPDATE ON factory.runtime_selections FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE INDEX factory_runtime_selections_by_order ON factory.runtime_selections (account_id, order_id, created_at DESC);

-- DURABLE EXTERNAL-EFFECT PROTOCOL (ADR 0065 §§15, 16.1):
-- Separates immutable proposal -> approval consumption + durable dispatch intent -> leased external attempt ->
-- UNKNOWN readback reconciliation -> trusted CI receipts. Permanent uniqueness survives job cleanup.
CREATE TABLE factory.external_proposals (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  order_id uuid NOT NULL,
  action_kind text NOT NULL,
  operation_kind text NOT NULL CHECK (operation_kind IN ('git_push', 'pull_request', 'git_merge', 'staging_deploy', 'db_external_write', 'production_deploy', 'production_migrate', 'rollback')),
  environment text NOT NULL,
  provider_target text NOT NULL,
  operation_digest text NOT NULL CHECK (operation_digest ~ '^[0-9a-f]{64}$'),
  payload jsonb NOT NULL,
  preconditions jsonb NOT NULL DEFAULT '{}'::jsonb,
  approval_key text,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK (state IN ('proposed', 'approval_requested', 'dispatched', 'reconciling', 'completed', 'failed', 'cancelled', 'superseded')),
  expires_at timestamptz NOT NULL,
  requested_by text NOT NULL,
  employee_id uuid,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  UNIQUE (account_id, order_id, operation_digest),
  FOREIGN KEY (account_id, order_id) REFERENCES factory.orders (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id)
);
CREATE TRIGGER factory_external_proposals_account_fixed BEFORE UPDATE ON factory.external_proposals FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE FUNCTION factory.external_proposal_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.action_kind <> OLD.action_kind OR NEW.operation_kind <> OLD.operation_kind OR NEW.provider_target <> OLD.provider_target
     OR NEW.operation_digest <> OLD.operation_digest OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.preconditions IS DISTINCT FROM OLD.preconditions OR NEW.fingerprint <> OLD.fingerprint THEN
    RAISE EXCEPTION 'external proposal % is immutable once normalized', OLD.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER factory_external_proposal_immutable BEFORE UPDATE ON factory.external_proposals FOR EACH ROW EXECUTE FUNCTION factory.external_proposal_immutable();
ALTER TABLE db_intelligence.write_receipts ADD CONSTRAINT write_receipts_proposal_fk FOREIGN KEY (account_id, proposal_id) REFERENCES factory.external_proposals (account_id, id);

CREATE TABLE factory.dispatch_intents (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  proposal_id uuid NOT NULL,
  order_id uuid NOT NULL,
  approval_key text NOT NULL,
  operation_key text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending', 'in_flight', 'unknown', 'completed', 'failed', 'cancelled', 'needs_human_reconciliation')),
  lease_token text,
  lease_expires_at timestamptz,
  valid_until timestamptz NOT NULL,
  result_summary jsonb,
  error_detail text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  UNIQUE (account_id, proposal_id),
  UNIQUE (account_id, operation_key),
  FOREIGN KEY (account_id, proposal_id) REFERENCES factory.external_proposals (account_id, id),
  FOREIGN KEY (account_id, order_id) REFERENCES factory.orders (account_id, id)
);
CREATE TRIGGER factory_dispatch_intents_account_fixed BEFORE UPDATE ON factory.dispatch_intents FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE factory.external_attempts (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  intent_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  order_id uuid NOT NULL,
  attempt_no integer NOT NULL CHECK (attempt_no >= 1),
  lease_token text NOT NULL,
  idempotency_token text NOT NULL,
  state text NOT NULL CHECK (state IN ('in_flight', 'unknown', 'confirmed', 'failed', 'ambiguous')),
  remote_ref text,
  remote_sha text,
  remote_tree text,
  provider_payload jsonb,
  reconciled_at timestamptz,
  reconciled_by text,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  UNIQUE (account_id, id),
  UNIQUE (account_id, intent_id, attempt_no),
  FOREIGN KEY (account_id, intent_id) REFERENCES factory.dispatch_intents (account_id, id),
  FOREIGN KEY (account_id, proposal_id) REFERENCES factory.external_proposals (account_id, id),
  FOREIGN KEY (account_id, order_id) REFERENCES factory.orders (account_id, id)
);
CREATE TRIGGER factory_external_attempts_account_fixed BEFORE UPDATE ON factory.external_attempts FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE factory.ci_receipts (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  order_id uuid NOT NULL,
  repository_ref text NOT NULL,
  head_sha text NOT NULL,
  trusted_provider text NOT NULL,
  workflow_key text NOT NULL,
  workflow_revision text NOT NULL,
  run_key text NOT NULL,
  attempt_no integer NOT NULL CHECK (attempt_no >= 1),
  conclusion text NOT NULL CHECK (conclusion IN ('success', 'failure', 'cancelled', 'timed_out', 'pending', 'skipped')),
  trusted boolean NOT NULL,
  rejection_reason text,
  observed_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  UNIQUE (account_id, order_id, head_sha, workflow_key, run_key, attempt_no),
  FOREIGN KEY (account_id, order_id) REFERENCES factory.orders (account_id, id)
);
CREATE TRIGGER factory_ci_receipts_account_fixed BEFORE UPDATE ON factory.ci_receipts FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE INDEX factory_ci_receipts_by_order ON factory.ci_receipts (account_id, order_id, head_sha);

-- REGISTERED DEPLOYMENT PIPELINES & RELEASE RECORDS (ADR 0065 §§16.2–16.4):
-- Supports GitHub Actions reference & Azure DevOps compatible pipelines with pinned workflow revisions,
-- artifact provenance, target-level release serialization, post-release verification & controlled rollback.
CREATE TABLE factory.pipelines (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  provider text NOT NULL CHECK (provider IN ('github_actions', 'azure_devops', 'custom_test')),
  repository_ref text NOT NULL,
  workflow_key text NOT NULL,
  workflow_revision text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('staging', 'production')),
  target_key text NOT NULL,
  verifies_pinned_input boolean NOT NULL DEFAULT true,
  rollback_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_verified_revision text,
  last_verified_artifact_digest text CHECK (last_verified_artifact_digest IS NULL OR last_verified_artifact_digest ~ '^[0-9a-f]{64}$'),
  last_verified_at timestamptz,
  archived_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  UNIQUE (account_id, name)
);
CREATE TRIGGER factory_pipelines_account_fixed BEFORE UPDATE ON factory.pipelines FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE factory.release_records (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  order_id uuid NOT NULL,
  pipeline_id uuid NOT NULL,
  proposal_id uuid,
  environment text NOT NULL CHECK (environment IN ('staging', 'production')),
  target_key text NOT NULL,
  release_kind text NOT NULL CHECK (release_kind IN ('deploy', 'rollback', 'migrate')),
  revision text NOT NULL,
  artifact_digest text NOT NULL CHECK (artifact_digest ~ '^[0-9a-f]{64}$'),
  input_digest text NOT NULL CHECK (input_digest ~ '^[0-9a-f]{64}$'),
  dependency_pins jsonb NOT NULL DEFAULT '{}'::jsonb,
  migration_digest text CHECK (migration_digest IS NULL OR migration_digest ~ '^[0-9a-f]{64}$'),
  rollback_plan jsonb NOT NULL DEFAULT '{}'::jsonb,
  rollback_from_release_id uuid,
  state text NOT NULL CHECK (state IN ('proposed', 'in_progress', 'verifying', 'verified', 'unverified', 'failed', 'rolled_back', 'superseded')),
  serving_revision text,
  serving_artifact_digest text,
  health_ok boolean,
  smoke_ok boolean,
  migration_state text,
  verification_problems jsonb NOT NULL DEFAULT '[]'::jsonb,
  verified_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, order_id) REFERENCES factory.orders (account_id, id),
  FOREIGN KEY (account_id, pipeline_id) REFERENCES factory.pipelines (account_id, id),
  FOREIGN KEY (account_id, proposal_id) REFERENCES factory.external_proposals (account_id, id),
  FOREIGN KEY (account_id, rollback_from_release_id) REFERENCES factory.release_records (account_id, id)
);
CREATE TRIGGER factory_release_records_account_fixed BEFORE UPDATE ON factory.release_records FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
CREATE INDEX factory_release_records_by_order ON factory.release_records (account_id, order_id, created_at DESC);
-- Serialize conflicting active releases to the same deployment target!
CREATE UNIQUE INDEX factory_release_active_target ON factory.release_records (account_id, target_key) WHERE state IN ('in_progress', 'verifying');
`;

// ORBIT TODAY (Orbit Web 0.9.0, ADR 0067): what a person of an account has to do, and what Orbit saw of it outside.
//
// - today.preferences: how the account's day runs -- its time zone, when its briefing is made, its working days, its
//   quiet hours, what counts as waiting long -- and which of Today's features are on. One row, made when a person sets
//   Today up: an account that never did has no briefing and no reminder.
// - today.connections: an identity a person of the account proved at a provider by signing in, known by the provider's own
//   stable id. One live connection at GitHub and one at Azure DevOps; at Microsoft Teams one for each account the person
//   has. Another identity never takes a connection over: it ends (its items are emptied of what they said), and the next
//   one starts at the next generation. `profile` names the room of the control plane where the provider's own CLI keeps
//   that sign-in; Microsoft's, which has no such CLI, is kept sealed. No column holds a token as it is. today.sign_ins: a
//   sign-in at Microsoft under way in a person's browser.
// - today.sources: one scope a person chose to watch with a connection, at the provider's stable ids; its names are only
//   shown. Each has its own schedule, lease, completeness and error, so one that fails costs the others nothing.
//   today.source_streams is where each kind of reading of it stands: the pass under way and its place in it.
//   today.source_wakes: one thing there that is to be read by itself, before the source is read again. The chats of a Teams
//   account are a source too, made with the account; today.teams_subscriptions is what Microsoft was asked to say of a
//   place some of them watch.
// - today.sync_runs, today.sync_run_sources: a reading, and what became of it at each source.
// - today.items: an object at a provider, ONE row whichever sources match it, keyed by the provider's stable scope and its
//   own id. It says what the provider said (state, revision, due date) apart from what Orbit concludes (status).
//   today.item_matches: why it is the person's, per source. today.rounds: each time it became theirs. today.item_events:
//   what changed, in an order that is the order of commits.
// - today.personal_states: a person's own plan of a subject (an item, or a decision inside Orbit) -- pinned, ordered,
//   snoozed, waiting, read. Never the provider's state, and never written there.
// - today.briefings: one per account and period. today.reminders: one per subject, round, kind and mark. Both hold
//   references; what they name is read again, with the permission of then, when they are shown.
// - today.links: what a person made of an item: a mission, a requirement, an order. One live link per item, round and
//   purpose, so two confirmations never make two missions.
const ORBIT_TODAY = String.raw`
CREATE SCHEMA today;

-- What a person settled lately is on their list too, by when it was.
CREATE INDEX decisions_settled ON workforce.decisions (account_id, resolved_at DESC) WHERE state <> 'open';

CREATE TABLE today.preferences (
  account_id uuid PRIMARY KEY REFERENCES app.accounts (id),
  timezone text NOT NULL CHECK (length(timezone) BETWEEN 1 AND 64),
  discovery_on boolean NOT NULL,
  sync_minutes integer NOT NULL CHECK (sync_minutes BETWEEN 5 AND 1440),
  briefing_on boolean NOT NULL,
  -- A local time of day, on the local days that are working days (1 Monday .. 7 Sunday) and not days off.
  briefing_at text NOT NULL CHECK (briefing_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  work_days smallint[] NOT NULL CHECK (cardinality(work_days) BETWEEN 1 AND 7 AND work_days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]),
  days_off date[] NOT NULL DEFAULT '{}' CHECK (cardinality(days_off) <= 60),
  reminders_on boolean NOT NULL,
  -- Since when Orbit reminds of something by itself (null: it does not): what was so before is not told now.
  remind_from timestamptz,
  -- Local times between which it does not (what is due then waits for the end); from after until: over midnight.
  quiet_from text CHECK (quiet_from ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  quiet_until text CHECK (quiet_until ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  review_wait_hours integer NOT NULL CHECK (review_wait_hours BETWEEN 1 AND 336),
  stale_days integer NOT NULL CHECK (stale_days BETWEEN 1 AND 90),
  due_soon_hours integer NOT NULL CHECK (due_soon_hours BETWEEN 1 AND 168),
  -- When the next briefing is due (null: none is), and the moment the schedule counts from: nothing due before it is made.
  next_briefing_at timestamptz,
  schedule_from timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  updated_by text NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK ((quiet_from IS NULL) = (quiet_until IS NULL)),
  CHECK (quiet_from IS DISTINCT FROM quiet_until OR quiet_from IS NULL),
  CHECK (briefing_on OR next_briefing_at IS NULL),
  CHECK (reminders_on = (remind_from IS NOT NULL))
);
CREATE INDEX preferences_due ON today.preferences (next_briefing_at) WHERE next_briefing_at IS NOT NULL;
CREATE TRIGGER preferences_account_fixed BEFORE UPDATE ON today.preferences FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE today.connections (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  provider text NOT NULL CHECK (provider IN ('github', 'azure_devops', 'microsoft_teams')),
  -- 1 for the account's first identity at the provider, one more for each that came after it.
  generation integer NOT NULL CHECK (generation >= 1),
  -- The provider's stable id of who signed in, with the scope it is unique in: github.com:<user id>,
  -- azure_devops:<tenant>:<profile id>, or microsoft:<tenant>:<object id>. What two sign-ins are compared by.
  identity_key text NOT NULL CHECK (length(identity_key) BETWEEN 3 AND 200),
  -- What the provider shows of them. Never compared.
  login text NOT NULL CHECK (length(login) BETWEEN 1 AND 320),
  display_name text CHECK (length(display_name) <= 200),
  tenant text CHECK (length(tenant) <= 64),
  state text NOT NULL CHECK (state IN ('connected', 'reauth_required', 'ended')),
  -- This sign-in, while there is one: a new id with every sign-in. At GitHub and Azure DevOps it names the room of the
  -- control plane that holds it.
  profile uuid,
  -- At Microsoft the sign-in is kept here: its refresh token, sealed (the secret box, bound to the account and the
  -- connection), the app it was made through and what it was granted.
  refresh_sealed text CHECK (length(refresh_sealed) <= 16384),
  client uuid,
  scopes text[] CHECK (cardinality(scopes) <= 30),
  -- Whether the sign-in itself could write there (null: the provider did not say); at Microsoft Teams, whether its person let
  -- it send the messages they approve. Today only ever reads.
  can_write boolean,
  checked_at timestamptz,
  error_code text CHECK (length(error_code) <= 60),
  last_error text CHECK (length(last_error) <= 500),
  -- The provider asked Orbit Web to wait: nothing of this connection is read before then.
  wait_until timestamptz,
  connected_at timestamptz NOT NULL,
  connected_by text NOT NULL,
  ended_at timestamptz,
  ended_by text,
  ended_reason text CHECK (ended_reason IN ('disconnected', 'identity_changed', 'app_removed')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  UNIQUE (account_id, provider, generation),
  CHECK ((state = 'connected') = (profile IS NOT NULL)),
  CHECK ((provider = 'microsoft_teams' AND state = 'connected') = (refresh_sealed IS NOT NULL)),
  CHECK ((refresh_sealed IS NULL) = (client IS NULL) AND (refresh_sealed IS NULL) = (scopes IS NULL)),
  CHECK ((state = 'ended') = (ended_at IS NOT NULL AND ended_by IS NOT NULL AND ended_reason IS NOT NULL))
);
-- One identity of the account at a time at GitHub and at Azure DevOps; at Teams as many as the person has, each once.
CREATE UNIQUE INDEX connections_one_live ON today.connections (account_id, provider) WHERE state <> 'ended' AND provider <> 'microsoft_teams';
CREATE UNIQUE INDEX connections_one_live_identity ON today.connections (account_id, provider, identity_key) WHERE state <> 'ended';
CREATE UNIQUE INDEX connections_one_profile ON today.connections (profile) WHERE profile IS NOT NULL;
-- What is asked after the installation's Microsoft app changed: the sign-ins, of every account, made through another one.
CREATE INDEX connections_by_client ON today.connections (client) WHERE state <> 'ended' AND provider = 'microsoft_teams';
CREATE TRIGGER connections_account_fixed BEFORE UPDATE ON today.connections FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- A sign-in at Microsoft a person started in their browser and has not finished: a digest of its state (the state itself
-- went to that browser alone), its PKCE verifier sealed, and the browser session that may finish it, until it runs out.
-- Taken -- deleted -- by the finish, once.
CREATE TABLE today.sign_ins (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  session_id uuid NOT NULL,
  -- A sign-in again to this connection (null: another account), and whether it asks that channels may be read too, and that
  -- it may send.
  connection_id uuid,
  channels boolean NOT NULL DEFAULT false,
  sending boolean NOT NULL DEFAULT false,
  state_digest text NOT NULL UNIQUE CHECK (state_digest ~ '^[0-9a-f]{64}$'),
  verifier_sealed text NOT NULL CHECK (length(verifier_sealed) <= 1024),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  FOREIGN KEY (account_id, connection_id) REFERENCES today.connections (account_id, id),
  CHECK (connection_id IS NOT NULL OR NOT (channels OR sending))
);
CREATE INDEX sign_ins_by_account ON today.sign_ins (account_id, expires_at);
CREATE INDEX sign_ins_by_age ON today.sign_ins (expires_at);
CREATE TRIGGER sign_ins_account_fixed BEFORE UPDATE ON today.sign_ins FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE today.sources (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('github_repository', 'azure_project', 'azure_repository', 'teams_chats', 'teams_channel')),
  -- github:repo:<id> · azure:project:<organization id>:<project id> · azure:repo:<organization id>:<repository id> ·
  -- teams:chats:<tenant id>:<user id> · teams:channel:<tenant id>:<team id>:<channel id>.
  scope_key text NOT NULL CHECK (length(scope_key) BETWEEN 3 AND 200),
  -- Its names as last read: shown, sent in a request's path, never compared.
  organization text NOT NULL CHECK (length(organization) BETWEEN 1 AND 120),
  project text CHECK (length(project) <= 200),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  -- The id the connection's identity has inside this organization (Azure DevOps gives one per organization).
  member text CHECK (length(member) <= 100),
  -- unconfirmed: chosen with an identity that ended, not read until a person confirms it with this one. access_lost: the
  -- provider no longer lets this identity read it. removed: kept as a record.
  state text NOT NULL CHECK (state IN ('active', 'paused', 'unconfirmed', 'access_lost', 'removed')),
  -- Null: the account's.
  sync_minutes integer CHECK (sync_minutes BETWEEN 5 AND 1440),
  next_sync_at timestamptz,
  -- A reading of it under way holds it until then: what a reading writes back is written only while it still holds it.
  lease_holder uuid,
  lease_until timestamptz,
  -- When its last reading began: what the provider says happened there wakes the next one no sooner than a while after.
  last_read_at timestamptz,
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  error_code text CHECK (length(error_code) <= 60),
  last_error text CHECK (length(last_error) <= 500),
  -- The last reading that read all it asked for, the last that compared everything, and whether the last one was whole.
  last_success_at timestamptz,
  last_full_at timestamptz,
  complete boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  created_by text NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, connection_id) REFERENCES today.connections (account_id, id),
  CHECK ((lease_until IS NULL) = (lease_holder IS NULL)),
  CHECK (state = 'active' OR next_sync_at IS NULL)
);
CREATE UNIQUE INDEX sources_one_scope ON today.sources (account_id, connection_id, scope_key) WHERE state <> 'removed';
CREATE INDEX sources_due ON today.sources (next_sync_at) WHERE state = 'active';
CREATE INDEX sources_by_scope ON today.sources (account_id, scope_key) WHERE state = 'active';
-- What Microsoft says of a place is for every source that watches it, whoever's it is.
CREATE INDEX sources_at_teams ON today.sources (scope_key) WHERE kind IN ('teams_chats', 'teams_channel');
CREATE TRIGGER sources_account_fixed BEFORE UPDATE ON today.sources FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE today.source_streams (
  account_id uuid NOT NULL,
  source_id uuid NOT NULL,
  stream text NOT NULL CHECK (stream IN ('issues', 'reviews', 'work_items', 'messages')),
  -- The pass under way: its number, when it began, and the next page to read (null: none is under way).
  pass integer NOT NULL DEFAULT 0 CHECK (pass >= 0),
  pass_started_at timestamptz,
  cursor text CHECK (length(cursor) <= 4096),
  -- What an unchanged answer is recognised by, while the last pass was one page.
  etag text CHECK (length(etag) <= 200),
  last_success_at timestamptz,
  restarts integer NOT NULL DEFAULT 0 CHECK (restarts >= 0),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, source_id, stream),
  FOREIGN KEY (account_id, source_id) REFERENCES today.sources (account_id, id)
);
CREATE TRIGGER source_streams_account_fixed BEFORE UPDATE ON today.source_streams FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- One thing at a source that is to be read by itself, whether it was known or not: the provider said that something happened
-- to it, a reminder of it is due, or its person came to look at it. "asks" counts how often that was asked, and a reading
-- settles the ones it had seen: what is asked for while it reads is read again. Reading everything settles them all.
CREATE TABLE today.source_wakes (
  account_id uuid NOT NULL,
  source_id uuid NOT NULL,
  object_key text NOT NULL CHECK (length(object_key) BETWEEN 3 AND 240),
  asks integer NOT NULL DEFAULT 1 CHECK (asks >= 1),
  -- When it is to be read (null: it was), and when it last was because it had been asked for.
  due_at timestamptz,
  read_at timestamptz,
  PRIMARY KEY (account_id, source_id, object_key),
  FOREIGN KEY (account_id, source_id) REFERENCES today.sources (account_id, id),
  CHECK (due_at IS NOT NULL OR read_at IS NOT NULL)
);
CREATE INDEX source_wakes_due ON today.source_wakes (due_at) WHERE due_at IS NOT NULL;
CREATE TRIGGER source_wakes_account_fixed BEFORE UPDATE ON today.source_wakes FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- What Microsoft was asked to say as it happens: that something was written at Teams, and where -- never what. It keeps one
-- of these of an app for each person's chats and for each channel, so one counts for its PLACE: whichever source of it asked
-- (this row's), every source that watches the same place is told by it. Microsoft calls an address of this one alone,
-- whose last word nobody can guess, with a secret kept here as its digest. It lets one last three days at most, so each is
-- renewed long before that, or made again.
CREATE TABLE today.teams_subscriptions (
  account_id uuid NOT NULL,
  source_id uuid NOT NULL,
  -- wanted: it is to be asked for, unless another source of its place has one. asking: Microsoft is being asked, and calls
  -- the address to see that somebody is there. active: it agreed. ended: its source is not read any more, and Microsoft is
  -- still to be told so; there is no row once it was, or once it ran out.
  state text NOT NULL CHECK (state IN ('wanted', 'asking', 'active', 'ended')),
  address text UNIQUE CHECK (address ~ '^[0-9A-Za-z_-]{43}$'),
  secret_digest text CHECK (secret_digest ~ '^[0-9a-f]{64}$'),
  -- Microsoft's own id of it, and until when it lasts.
  remote text CHECK (length(remote) BETWEEN 1 AND 100),
  expires_at timestamptz,
  -- When it is seen to next. Whoever sees to it moves this on first.
  next_at timestamptz NOT NULL,
  -- When Microsoft last said that something was written there.
  told_at timestamptz,
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  error_code text CHECK (length(error_code) <= 60),
  last_error text CHECK (length(last_error) <= 500),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, source_id),
  FOREIGN KEY (account_id, source_id) REFERENCES today.sources (account_id, id),
  CHECK ((address IS NULL) = (secret_digest IS NULL)),
  CHECK (state NOT IN ('asking', 'active') OR address IS NOT NULL),
  CHECK ((remote IS NULL) = (expires_at IS NULL)),
  CHECK (state NOT IN ('active', 'ended') OR remote IS NOT NULL),
  CHECK ((error_code IS NULL) = (last_error IS NULL))
);
CREATE INDEX teams_subscriptions_due ON today.teams_subscriptions (next_at);
CREATE TRIGGER teams_subscriptions_account_fixed BEFORE UPDATE ON today.teams_subscriptions FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE today.sync_runs (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('schedule', 'manual', 'webhook', 'retry', 'resume', 'reminder', 'visit', 'review')),
  state text NOT NULL CHECK (state IN ('queued', 'running', 'completed', 'partial', 'failed', 'cancelled')),
  requested_by text NOT NULL,
  correlation_id text NOT NULL,
  requested_at timestamptz NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  provider_calls integer NOT NULL DEFAULT 0 CHECK (provider_calls >= 0),
  retries integer NOT NULL DEFAULT 0 CHECK (retries >= 0),
  -- What stopped the run itself (a source's own trouble is on its row).
  error_code text CHECK (length(error_code) <= 60),
  error text CHECK (length(error) <= 500),
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, connection_id) REFERENCES today.connections (account_id, id),
  CHECK ((state IN ('queued', 'running')) = (finished_at IS NULL)),
  CHECK ((error_code IS NULL) = (error IS NULL))
);
-- A connection is read by one run at a time: whoever asks while one is live is answered by it.
CREATE UNIQUE INDEX sync_runs_one_live ON today.sync_runs (account_id, connection_id) WHERE state IN ('queued', 'running');
CREATE INDEX sync_runs_by_account ON today.sync_runs (account_id, requested_at DESC, id);
CREATE INDEX sync_runs_by_age ON today.sync_runs (requested_at);
CREATE TRIGGER sync_runs_account_fixed BEFORE UPDATE ON today.sync_runs FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE today.sync_run_sources (
  account_id uuid NOT NULL,
  run_id uuid NOT NULL,
  source_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('queued', 'running', 'completed', 'failed', 'skipped')),
  started_at timestamptz,
  finished_at timestamptz,
  pages integer NOT NULL DEFAULT 0 CHECK (pages >= 0),
  seen integer NOT NULL DEFAULT 0 CHECK (seen >= 0),
  changed integer NOT NULL DEFAULT 0 CHECK (changed >= 0),
  error_code text CHECK (length(error_code) <= 60),
  error text CHECK (length(error) <= 500),
  PRIMARY KEY (account_id, run_id, source_id),
  FOREIGN KEY (account_id, run_id) REFERENCES today.sync_runs (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, source_id) REFERENCES today.sources (account_id, id)
);
CREATE INDEX sync_run_sources_by_source ON today.sync_run_sources (account_id, source_id);
CREATE TRIGGER sync_run_sources_account_fixed BEFORE UPDATE ON today.sync_run_sources FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE today.items (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('github', 'azure_devops', 'microsoft_teams')),
  kind text NOT NULL CHECK (kind IN ('issue', 'pull_request', 'work_item', 'conversation')),
  -- github:issue|pull:<repository id>:<number> · azure:work_item:<organization id>:<id> ·
  -- azure:pull:<organization id>:<repository id>:<id> · teams:chat:<tenant id>:<chat id> ·
  -- teams:thread:<tenant id>:<team id>:<channel id>:<message id>. Never a title, a URL or a number alone.
  object_key text NOT NULL CHECK (length(object_key) BETWEEN 3 AND 240),
  -- What the provider said, as last read. Emptied when the connection that proved the right to read it ends.
  label text NOT NULL CHECK (length(label) <= 40),
  title text NOT NULL CHECK (length(title) <= 500),
  url text NOT NULL CHECK (length(url) <= 1000),
  place text NOT NULL CHECK (length(place) <= 400),
  item_type text CHECK (length(item_type) <= 80),
  provider_state text NOT NULL CHECK (length(provider_state) <= 80),
  author text CHECK (length(author) <= 200),
  assignee text CHECK (length(assignee) <= 200),
  due_at timestamptz,
  -- Where the due date is from, in the provider's words (a milestone, a field): shown beside it.
  due_from text CHECK (length(due_from) <= 200),
  base_ref text CHECK (length(base_ref) <= 255),
  base_sha text CHECK (base_sha ~ '^[0-9a-f]{40,64}$'),
  head_sha text CHECK (head_sha ~ '^[0-9a-f]{40,64}$'),
  is_draft boolean,
  is_fork boolean,
  -- Of a conversation, what waits in it: how many messages, when the last of them was written, whether one of them names
  -- the person, and the beginning of the one that says why it waits -- kept for as long as it does, and no longer.
  talk_messages integer CHECK (talk_messages >= 0),
  talk_last_at timestamptz,
  talk_mention boolean,
  talk_excerpt text CHECK (length(talk_excerpt) <= 200),
  -- The person said here that they are done with all that was written in it up to then.
  handled_at timestamptz,
  provider_created_at timestamptz,
  -- The provider's own revision of it, a number two revisions are ordered by, and when the read that gave it was asked:
  -- an older observation never replaces a newer one.
  revision text NOT NULL CHECK (length(revision) <= 200),
  revision_order bigint NOT NULL,
  asked_at timestamptz NOT NULL,
  -- What Orbit concludes, and only from a read of the object itself or a list that names it.
  status text NOT NULL CHECK (status IN ('open', 'unassigned', 'request_withdrawn', 'reviewed', 'answered', 'read', 'handled', 'closed', 'moved', 'access_lost', 'unknown')),
  status_at timestamptz NOT NULL,
  round integer NOT NULL DEFAULT 1 CHECK (round >= 1),
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  verified_at timestamptz NOT NULL,
  emptied_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  UNIQUE (account_id, connection_id, object_key),
  FOREIGN KEY (account_id, connection_id) REFERENCES today.connections (account_id, id),
  CHECK ((kind = 'conversation') = (talk_messages IS NOT NULL) AND (kind = 'conversation') = (talk_mention IS NOT NULL)),
  CHECK ((coalesce(talk_messages, 0) = 0) = (talk_last_at IS NULL)),
  CHECK (talk_excerpt IS NULL OR (talk_messages > 0 AND status IN ('open', 'unknown'))),
  CHECK (kind = 'conversation' OR handled_at IS NULL)
);
CREATE INDEX items_open ON today.items (account_id, due_at) WHERE status = 'open';
CREATE INDEX items_by_status ON today.items (account_id, status, status_at DESC);
CREATE TRIGGER items_account_fixed BEFORE UPDATE ON today.items FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE today.item_matches (
  account_id uuid NOT NULL,
  item_id uuid NOT NULL,
  source_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('assigned', 'review_requested', 'messaged', 'mentioned')),
  -- The last pass of the source's stream that listed it. False: a full pass did not, and it was read again by its id.
  pass integer NOT NULL CHECK (pass >= 0),
  matching boolean NOT NULL,
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, item_id, source_id, reason),
  FOREIGN KEY (account_id, item_id) REFERENCES today.items (account_id, id),
  FOREIGN KEY (account_id, source_id) REFERENCES today.sources (account_id, id)
);
CREATE INDEX item_matches_by_source ON today.item_matches (account_id, source_id, reason, pass) WHERE matching;
CREATE TRIGGER item_matches_account_fixed BEFORE UPDATE ON today.item_matches FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE today.rounds (
  account_id uuid NOT NULL,
  item_id uuid NOT NULL,
  number integer NOT NULL CHECK (number >= 1),
  reason text NOT NULL CHECK (reason IN ('assigned', 'review_requested', 'messaged', 'mentioned')),
  -- When it became the person's, and who says so: the provider; or only that Orbit first saw it then -- between two
  -- readings (observed), or already there at the first (found: it began some time before).
  started_at timestamptz NOT NULL,
  started_basis text NOT NULL CHECK (started_basis IN ('provider', 'observed', 'found')),
  requested_by text CHECK (length(requested_by) <= 200),
  ended_at timestamptz,
  ended_reason text CHECK (ended_reason IN ('unassigned', 'request_withdrawn', 'reviewed', 'answered', 'read', 'handled', 'closed', 'moved', 'connection_ended')),
  PRIMARY KEY (account_id, item_id, number),
  FOREIGN KEY (account_id, item_id) REFERENCES today.items (account_id, id),
  CHECK ((ended_at IS NULL) = (ended_reason IS NULL))
);
CREATE UNIQUE INDEX rounds_one_open ON today.rounds (account_id, item_id) WHERE ended_at IS NULL;
CREATE TRIGGER rounds_account_fixed BEFORE UPDATE ON today.rounds FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- What changed about an item. An account's events are written one transaction at a time (its events' lock), so their
-- order is the order they were committed in: whoever read up to one has read all before it.
CREATE TABLE today.item_events (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL,
  item_id uuid NOT NULL,
  source_id uuid,
  round integer NOT NULL CHECK (round >= 1),
  type text NOT NULL CHECK (type IN ('found', 'round_started', 'round_ended', 'state', 'assignee', 'due', 'title', 'head', 'base', 'draft', 'message', 'access_lost', 'access_back')),
  detail jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 2048),
  observed_at timestamptz NOT NULL,
  FOREIGN KEY (account_id, item_id) REFERENCES today.items (account_id, id),
  FOREIGN KEY (account_id, source_id) REFERENCES today.sources (account_id, id)
);
CREATE INDEX item_events_by_item ON today.item_events (account_id, item_id, seq);
CREATE INDEX item_events_by_account ON today.item_events (account_id, seq);
CREATE INDEX item_events_by_age ON today.item_events (observed_at);
CREATE INDEX item_events_lately ON today.item_events (account_id, observed_at);
CREATE TRIGGER item_events_account_fixed BEFORE UPDATE ON today.item_events FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE today.personal_states (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  -- item:<id>, or a decision inside Orbit by its own key (orbit:<kind>:<id>), which no row here repeats.
  subject text NOT NULL CHECK (length(subject) BETWEEN 3 AND 200),
  item_id uuid,
  -- The round of the item what is planned here is for (0: Orbit's own, which has one): one that came back is planned anew.
  round integer NOT NULL DEFAULT 0 CHECK (round >= 0),
  pinned boolean NOT NULL DEFAULT false,
  -- Its place among the pinned, lowest first.
  position integer CHECK (position >= 1),
  slot_start timestamptz,
  slot_end timestamptz,
  -- Put off until then; and whom the person waits for with it, since when.
  snoozed_until timestamptz,
  waiting_on text CHECK (length(waiting_on) BETWEEN 1 AND 200),
  waiting_since timestamptz,
  -- The last of its events a person has seen.
  read_seq bigint NOT NULL DEFAULT 0 CHECK (read_seq >= 0),
  read_at timestamptz,
  updated_at timestamptz NOT NULL,
  -- How often a person changed what is planned (0: they only saw it).
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  PRIMARY KEY (account_id, subject),
  FOREIGN KEY (account_id, item_id) REFERENCES today.items (account_id, id),
  CHECK ((item_id IS NULL) = (subject NOT LIKE 'item:%')),
  CHECK (pinned = (position IS NOT NULL)),
  CHECK ((slot_start IS NULL) = (slot_end IS NULL) AND slot_end > slot_start),
  CHECK ((waiting_on IS NULL) = (waiting_since IS NULL))
);
CREATE TRIGGER personal_states_account_fixed BEFORE UPDATE ON today.personal_states FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE today.briefings (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  -- The local date it is for, and the instant it was due.
  period text NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  due_at timestamptz NOT NULL,
  timezone text NOT NULL,
  first boolean NOT NULL,
  -- What it says, by reference: subjects, reasons, counts, and how far each source's items had been told of.
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 262144),
  -- The last of the account's events there was when it was made.
  read_upto bigint NOT NULL CHECK (read_upto >= 0),
  made_at timestamptz NOT NULL,
  read_at timestamptz,
  UNIQUE (account_id, id),
  UNIQUE (account_id, period)
);
CREATE TRIGGER briefings_account_fixed BEFORE UPDATE ON today.briefings FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE today.reminders (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  subject text NOT NULL CHECK (length(subject) BETWEEN 3 AND 200),
  item_id uuid,
  round integer NOT NULL CHECK (round >= 0),
  kind text NOT NULL CHECK (kind IN ('snooze', 'slot', 'due_soon', 'overdue', 'review_wait', 'changed', 'message')),
  -- What it marks: the time a person chose, the due date it is about, the event that mattered.
  mark text NOT NULL CHECK (length(mark) BETWEEN 1 AND 120),
  due_at timestamptz NOT NULL,
  -- When what it is about was last asked for at its provider, to know whether it still holds.
  asked_at timestamptz,
  state text NOT NULL CHECK (state IN ('scheduled', 'told', 'cancelled')),
  settled_at timestamptz,
  settled_reason text CHECK (length(settled_reason) <= 200),
  read_at timestamptz,
  created_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  UNIQUE (account_id, subject, round, kind, mark),
  FOREIGN KEY (account_id, item_id) REFERENCES today.items (account_id, id),
  CHECK ((state = 'scheduled') = (settled_at IS NULL))
);
CREATE INDEX reminders_due ON today.reminders (due_at) WHERE state = 'scheduled';
CREATE INDEX reminders_told ON today.reminders (account_id, settled_at DESC) WHERE state = 'told';
CREATE TRIGGER reminders_account_fixed BEFORE UPDATE ON today.reminders FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE today.links (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  item_id uuid NOT NULL,
  round integer NOT NULL CHECK (round >= 1),
  -- delegation: a mission made from it. mission: one that was there already. requirement: a software requirement drafted
  -- from it, and the order its transfer made.
  purpose text NOT NULL CHECK (purpose IN ('delegation', 'mission', 'requirement')),
  mission_id uuid,
  requirement_id uuid,
  order_id uuid,
  -- The item as it was when a person linked it: its revision then, the last that had happened to it, and -- of a
  -- conversation in which something waited -- when the last message was written. What happened later is what they have yet
  -- to look at; that the work goes on as it is moves both on.
  item_revision text NOT NULL CHECK (length(item_revision) <= 200),
  known_seq bigint NOT NULL DEFAULT 0 CHECK (known_seq >= 0),
  known_message_at timestamptz,
  -- Of a delegation, the digest of the preview the person confirmed.
  digest text CHECK (digest ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK (state IN ('active', 'ended')),
  created_at timestamptz NOT NULL,
  created_by text NOT NULL,
  ended_at timestamptz,
  ended_reason text CHECK (length(ended_reason) <= 200),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, item_id) REFERENCES today.items (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, requirement_id) REFERENCES factory.requirements (account_id, id),
  FOREIGN KEY (account_id, order_id) REFERENCES factory.orders (account_id, id),
  CHECK ((purpose = 'requirement') = (requirement_id IS NOT NULL)),
  CHECK (purpose = 'requirement' OR mission_id IS NOT NULL),
  CHECK ((state = 'ended') = (ended_at IS NOT NULL))
);
CREATE UNIQUE INDEX links_one_decision ON today.links (account_id, item_id, round, purpose) WHERE state = 'active' AND purpose <> 'mission';
CREATE UNIQUE INDEX links_one_mission ON today.links (account_id, item_id, mission_id) WHERE state = 'active' AND mission_id IS NOT NULL;
CREATE INDEX links_by_mission ON today.links (account_id, mission_id) WHERE mission_id IS NOT NULL;
CREATE TRIGGER links_account_fixed BEFORE UPDATE ON today.links FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// MICROSOFT (Orbit Web 0.9.0, ADR 0067 F9): the one app a person registered in Microsoft Entra for this installation, and
// the accounts there that sign somebody in to Orbit Web.
//
// - app.microsoft_app: the app's ids and who may sign in through it. The installation's own: one row, the system
//   account's. An app that was removed leaves its row empty, so its version never starts again.
// - app.microsoft_certificates: what Orbit Web proves itself to Microsoft with. The certificate is public; its private key
//   is kept only sealed, and only while the certificate is waiting or in use: a retired one keeps none.
// - app.external_identities: an account at Microsoft its person said signs them in here, by Microsoft's own ids. It signs
//   in to one user of the installation, and never makes one.
const MICROSOFT_APP = String.raw`
CREATE TABLE app.microsoft_app (
  account_id uuid PRIMARY KEY REFERENCES app.accounts (id) CHECK (account_id = '00000000-0000-4000-8000-000000000001'),
  -- Application (client) ID and Directory (tenant) ID, as the app's Overview page shows them.
  client uuid,
  tenant uuid,
  -- Who may sign in through it: people of several organizations, or only that directory's.
  audience text CHECK (audience IN ('organizations', 'tenant')),
  updated_at timestamptz NOT NULL,
  updated_by text NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK ((client IS NULL) = (tenant IS NULL) AND (client IS NULL) = (audience IS NULL))
);
CREATE TRIGGER microsoft_app_account_fixed BEFORE UPDATE ON app.microsoft_app FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE app.microsoft_certificates (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.microsoft_app (account_id),
  state text NOT NULL CHECK (state IN ('waiting', 'in_use', 'retired')),
  -- X.509, DER: what a person uploads to the app. How Entra names it (SHA-1), and how an assertion does (SHA-256).
  certificate bytea NOT NULL CHECK (octet_length(certificate) BETWEEN 1 AND 8192),
  thumbprint text NOT NULL CHECK (thumbprint ~ '^[0-9A-F]{40}$'),
  digest text NOT NULL CHECK (digest ~ '^[A-Za-z0-9_-]{43}$'),
  key_sealed text CHECK (length(key_sealed) <= 8192),
  not_before timestamptz NOT NULL,
  not_after timestamptz NOT NULL CHECK (not_after > not_before),
  -- When Microsoft was last asked whether the app has it, and what stood in the way.
  checked_at timestamptz,
  error_code text CHECK (length(error_code) <= 60),
  last_error text CHECK (length(last_error) <= 500),
  created_at timestamptz NOT NULL,
  created_by text NOT NULL,
  retired_at timestamptz,
  CHECK ((error_code IS NULL) = (last_error IS NULL)),
  CHECK ((state = 'retired') = (key_sealed IS NULL)),
  CHECK ((state = 'retired') = (retired_at IS NOT NULL))
);
CREATE UNIQUE INDEX microsoft_certificates_one_waiting ON app.microsoft_certificates (account_id) WHERE state = 'waiting';
CREATE UNIQUE INDEX microsoft_certificates_one_in_use ON app.microsoft_certificates (account_id) WHERE state = 'in_use';
CREATE TRIGGER microsoft_certificates_account_fixed BEFORE UPDATE ON app.microsoft_certificates FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE app.external_identities (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  user_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('microsoft')),
  -- microsoft:<directory id>:<object id>.
  identity_key text NOT NULL UNIQUE CHECK (length(identity_key) BETWEEN 3 AND 200),
  -- What the provider shows of it. Never compared.
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 320),
  created_at timestamptz NOT NULL,
  last_used_at timestamptz,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, user_id) REFERENCES app.users (account_id, id)
);
CREATE INDEX external_identities_by_user ON app.external_identities (account_id, user_id);
CREATE TRIGGER external_identities_account_fixed BEFORE UPDATE ON app.external_identities FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// THE OWNER'S DAY AND THEIR CEO (Orbit Web 0.9.0, ADR 0067 F6): what of Orbit Today the CEO may be given, and the plans of
// the day it writes.
//
// - executive.day_settings: what the owner allows, one row for an account, made by their first save. Until then the CEO is
//   given nothing.
// - executive.day_plans: a plan of one day. By itself the CEO has one for each briefing, however often it is prepared
//   again; and each answer in CEO Chat that wrote one has its own. It keeps the CEO's checked words by reference: the keys
//   of what they speak of.
// - executive.day_tries: every run of the CEO's AI for such a plan. It is what the owner's limit of runs a day counts.
// - given_items, of a plan, a try and an answer in CEO Chat (executive.messages): the things at a provider whose text went
//   to whoever wrote it. What was written from a thing's text goes when that text does (today.items.emptied_at). Of a
//   message, null: nothing of Orbit Today was given; empty: only what waited inside Orbit itself.
// - workforce.conversation_runs.purpose: what a bounded answer of the CEO is for. Its class says who goes first.
const EXECUTIVE_DAY = String.raw`
ALTER TABLE workforce.conversation_runs
  ADD COLUMN purpose text NOT NULL DEFAULT 'answer' CHECK (purpose IN ('answer', 'day_plan'));

ALTER TABLE executive.messages
  ADD COLUMN given_items uuid[],
  -- When its words went with what they were written from.
  ADD COLUMN emptied_at timestamptz,
  ADD CONSTRAINT message_given_items CHECK (given_items IS NULL OR role = 'ceo');
CREATE INDEX messages_given_items ON executive.messages USING gin (given_items) WHERE emptied_at IS NULL;

CREATE TABLE executive.day_settings (
  account_id uuid PRIMARY KEY REFERENCES app.accounts (id),
  reads_today boolean NOT NULL,
  -- Whose work goes along; what waits inside Orbit always does.
  providers text[] NOT NULL CHECK (providers <@ ARRAY['github', 'azure_devops', 'microsoft_teams']::text[]),
  -- The one AI that may be given it: a runtime, and the connection it answers through. A choice, compared with what the CEO
  -- runs on -- never followed, so a connection that is gone leaves a choice nothing matches.
  receiver_runtime text CHECK (receiver_runtime IN ('claude', 'codex', 'agy')),
  receiver_connection uuid,
  plans_day boolean NOT NULL,
  -- ISO weekdays; and the local time a plan is not made before (null: with the briefing).
  plan_days integer[] NOT NULL CHECK (cardinality(plan_days) BETWEEN 1 AND 7 AND plan_days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]),
  plan_at text CHECK (plan_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  runs_a_day integer NOT NULL CHECK (runs_a_day BETWEEN 1 AND 10),
  language text NOT NULL CHECK (length(language) BETWEEN 2 AND 35),
  -- Since when plans are made by themselves: a briefing made before that is followed by none.
  plans_since timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  updated_by text NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  CONSTRAINT day_settings_receiver CHECK ((receiver_runtime IS NULL) = (receiver_connection IS NULL) AND (NOT reads_today OR receiver_runtime IS NOT NULL)),
  CONSTRAINT day_settings_plans CHECK ((NOT plans_day OR reads_today) AND plans_day = (plans_since IS NOT NULL))
);
CREATE TRIGGER day_settings_account_fixed BEFORE UPDATE ON executive.day_settings FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE executive.day_plans (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  -- The local date it is for, in that time zone.
  period text NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  timezone text NOT NULL,
  -- What it came of: the briefing of the day, or an answer in CEO Chat.
  briefing_id uuid,
  message_id uuid,
  -- The CEO's words, checked; what they were made from, by reference; a digest of the very lines that were given; and the
  -- things at a provider among those. Without words: none came yet, or they went with what they were written from.
  words jsonb CHECK (jsonb_typeof(words) = 'object' AND octet_length(words::text) <= 65536),
  given jsonb CHECK (jsonb_typeof(given) = 'object' AND octet_length(given::text) <= 65536),
  digest text CHECK (digest ~ '^[0-9a-f]{64}$'),
  given_items uuid[] NOT NULL DEFAULT '{}',
  -- Who wrote them, as it was then.
  employee_id uuid,
  author_name text,
  appointment_id uuid,
  appointment_revision integer,
  made_at timestamptz,
  emptied_at timestamptz,
  -- What the owner did with them.
  settled text CHECK (settled IN ('applied', 'dismissed')),
  settled_at timestamptz,
  settled_by text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, briefing_id) REFERENCES today.briefings (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, message_id) REFERENCES executive.messages (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, appointment_id) REFERENCES workforce.appointments (account_id, id),
  CONSTRAINT day_plan_comes_of_one CHECK ((briefing_id IS NULL) <> (message_id IS NULL)),
  CONSTRAINT day_plan_words CHECK (words IS NULL OR (given IS NOT NULL AND digest IS NOT NULL AND employee_id IS NOT NULL AND author_name IS NOT NULL AND appointment_id IS NOT NULL AND appointment_revision IS NOT NULL AND made_at IS NOT NULL)),
  CONSTRAINT day_plan_settled CHECK ((settled IS NULL) = (settled_at IS NULL) AND (settled IS NULL) = (settled_by IS NULL))
);
CREATE UNIQUE INDEX day_plans_one_a_day ON executive.day_plans (account_id, period) WHERE message_id IS NULL;
CREATE UNIQUE INDEX day_plans_one_an_answer ON executive.day_plans (account_id, message_id) WHERE message_id IS NOT NULL;
CREATE INDEX day_plans_of_day ON executive.day_plans (account_id, period, made_at);
CREATE TRIGGER day_plans_account_fixed BEFORE UPDATE ON executive.day_plans FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE executive.day_tries (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  run_id uuid NOT NULL,
  -- By itself, once the day's briefing was made; because the owner asked; or again by itself, after a run that was cut off
  -- without its fault. And under which version of what the owner allows.
  asked_for text NOT NULL CHECK (asked_for IN ('briefing', 'person', 'again')),
  settings_version integer NOT NULL,
  -- The owner's own calendar day it counts in.
  day text NOT NULL CHECK (day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  asked_at timestamptz NOT NULL,
  -- When its AI was started, and the things at a provider it was given.
  began_at timestamptz,
  given_items uuid[] NOT NULL DEFAULT '{}',
  ended_at timestamptz,
  outcome text CHECK (outcome IN ('made', 'failed', 'interrupted', 'cancelled')),
  code text,
  detail text,
  UNIQUE (account_id, id),
  UNIQUE (account_id, run_id),
  FOREIGN KEY (account_id, plan_id) REFERENCES executive.day_plans (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, run_id) REFERENCES workforce.conversation_runs (account_id, id),
  CONSTRAINT day_try_ended CHECK ((ended_at IS NULL) = (outcome IS NULL))
);
-- One plan is prepared at a time.
CREATE UNIQUE INDEX day_tries_one_live ON executive.day_tries (account_id) WHERE ended_at IS NULL;
CREATE INDEX day_tries_of_day ON executive.day_tries (account_id, day);
CREATE INDEX day_tries_of_plan ON executive.day_tries (account_id, plan_id, asked_at);
CREATE TRIGGER day_tries_account_fixed BEFORE UPDATE ON executive.day_tries FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// REVIEWS PREPARED FOR A PERSON (Orbit Web 0.9.0, ADR 0067 F7): which version of a pull request a rule had a department
// prepare a draft for, and what came of it. The rule, its event, its execution and the mission are Automation's and Work's.
//
// - automation.trigger_rule_revisions.review: which reviews a rule is about, and what the work it starts may use.
// - workforce.missions.confined: work on something nobody here has approved, and what it may not have. Set when the mission
//   is made, like its goal.
// - governance.run_bindings.confined: an attempt of such work, whose sandbox reaches nothing outside itself.
// - workforce.run_commands: what an attempt of such work ran in its sandbox, as Orbit saw it.
// - pull_reviews.reviews: one try at one version of one pull request. One is under way for a pull request at a time, and one
//   version has one draft at most, whichever rule asked for it.
// - pull_reviews.files: the change as it was handed to the work, by name and digest. The bytes are the control plane's, and
//   go a while after the work is over.
const PULL_REVIEWS = String.raw`
ALTER TABLE automation.trigger_rule_revisions
  ADD COLUMN review jsonb,
  ADD CONSTRAINT trigger_rule_review CHECK ((review IS NOT NULL) = ('ReviewWaiting' = ANY (event_types)) AND (review IS NULL OR (jsonb_typeof(review) = 'object' AND octet_length(review::text) <= 16384)));

ALTER TABLE workforce.missions
  ADD COLUMN confined jsonb CONSTRAINT mission_confined CHECK (confined IS NULL OR (jsonb_typeof(confined -> 'commands') = 'boolean' AND jsonb_typeof(confined -> 'run') = 'object'));

ALTER TABLE governance.run_bindings
  ADD COLUMN confined boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT run_binding_confined CHECK (NOT confined OR kind = 'assignment');

-- Work kept apart from its employee's own (a mission's confined) lets go of them when it hands in: nothing of it is on the
-- desk their next work starts from, so what its owner takes their time to decide holds nobody. Sent back, it waits for its
-- turn in the queue. Every other assignment holds its employee as before, until it is accepted or ends.
ALTER TABLE workforce.assignments
  ADD COLUMN let_go boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT assignment_let_go CHECK (NOT let_go OR state IN ('AWAITING_ACCEPTANCE', 'PAUSED', 'CANCELLING', 'COMPLETED', 'CANCELLED', 'FAILED_FINAL'));

CREATE OR REPLACE FUNCTION workforce.reservation_matches() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  aid uuid;
  acc uuid;
  a_state text;
  a_employee uuid;
  a_let_go boolean;
  r_employee uuid;
  has_reservation boolean;
  holds boolean;
BEGIN
  IF TG_TABLE_NAME = 'assignments' THEN
    aid := NEW.id; acc := NEW.account_id;
  ELSIF TG_OP = 'DELETE' THEN
    aid := OLD.assignment_id; acc := OLD.account_id;
  ELSE
    aid := NEW.assignment_id; acc := NEW.account_id;
  END IF;
  SELECT state, employee_id, let_go INTO a_state, a_employee, a_let_go FROM workforce.assignments WHERE account_id = acc AND id = aid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT employee_id INTO r_employee FROM workforce.reservations WHERE account_id = acc AND assignment_id = aid;
  has_reservation := FOUND;
  holds := workforce.holds_employee(a_state) AND NOT a_let_go;
  IF holds AND (NOT has_reservation OR r_employee <> a_employee) THEN
    RAISE EXCEPTION 'assignment % is % without the reservation of its employee', aid, a_state USING ERRCODE = 'P0001';
  END IF;
  IF NOT holds AND has_reservation THEN
    RAISE EXCEPTION 'assignment % is % and still holds a reservation', aid, a_state USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER assignment_reservation ON workforce.assignments;
CREATE CONSTRAINT TRIGGER assignment_reservation AFTER INSERT OR UPDATE OF state, employee_id, let_go ON workforce.assignments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION workforce.reservation_matches();

CREATE OR REPLACE FUNCTION workforce.assignment_holder_moves() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.employee_id IS DISTINCT FROM OLD.employee_id THEN
    IF OLD.state NOT IN ('QUEUED', 'ASSIGNED', 'BLOCKED', 'PAUSED', 'WAITING_FOR_SUBORDINATES') THEN
      RAISE EXCEPTION 'assignment % is % and is not handed over', OLD.id, OLD.state USING ERRCODE = 'P0001';
    END IF;
    IF workforce.holds_employee(OLD.state) AND NOT OLD.let_go AND NEW.fence <= OLD.fence THEN
      RAISE EXCEPTION 'handing assignment % over moves its fence', OLD.id USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TABLE workforce.run_commands (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL,
  run_id uuid NOT NULL,
  -- As it was given to the shell, secrets masked and cut to length.
  command text NOT NULL CHECK (length(command) <= 2000),
  -- Null: it did not end by itself.
  exit_code integer,
  timed_out boolean NOT NULL,
  seconds integer NOT NULL CHECK (seconds >= 0),
  ran_at timestamptz NOT NULL,
  CONSTRAINT run_command_run FOREIGN KEY (account_id, run_id) REFERENCES workforce.runs (account_id, id)
);
CREATE INDEX run_commands_by_run ON workforce.run_commands (account_id, run_id, seq);
CREATE TRIGGER run_commands_account_fixed BEFORE UPDATE ON workforce.run_commands FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE SCHEMA pull_reviews;

CREATE TABLE pull_reviews.reviews (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  -- The pull request: the repository as the company registered it, its number there and what it is called; and the thing on
  -- Orbit Today that says it waits for its person, in which round.
  repository_id uuid NOT NULL,
  number bigint NOT NULL CHECK (number >= 1),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 40),
  item_id uuid NOT NULL,
  round integer NOT NULL CHECK (round >= 1),
  -- The version: its last commit; the branch it goes into, the commit that branch was at when the two were last compared, and
  -- where the change left it (null: not found out yet). A branch that moves on leaves that as it is, unless it took part of
  -- the change in: then what the change shows is another.
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40,64}$'),
  base_ref text NOT NULL CHECK (length(base_ref) BETWEEN 1 AND 255),
  base_sha text CHECK (base_sha ~ '^[0-9a-f]{40,64}$'),
  merge_base text CHECK (merge_base ~ '^[0-9a-f]{40,64}$'),
  base_checked_at timestamptz,
  is_fork boolean NOT NULL,
  -- What had it prepared: a rule as it then was, and the event it was asked with (null: not asked yet, or long ago).
  rule_id uuid NOT NULL,
  rule_revision integer NOT NULL,
  event_id uuid,
  -- Whether the work may run commands, and how large the change is.
  commands boolean NOT NULL,
  change jsonb CHECK (jsonb_typeof(change) = 'object' AND octet_length(change::text) <= 1024),
  state text NOT NULL CHECK (state IN ('preparing', 'asked', 'working', 'checking', 'ready', 'outdated', 'stopped', 'let_go')),
  reason_code text CHECK (length(reason_code) <= 80),
  reason text CHECK (length(reason) <= 1000),
  -- Let go: when it may be asked for again by itself (null: not again as things are).
  again_at timestamptz,
  mission_id uuid,
  -- The draft as it was handed in, checked; and the person's own text of it.
  handoff_id uuid,
  draft jsonb CHECK (jsonb_typeof(draft) = 'object' AND octet_length(draft::text) <= 1048576),
  drafted_at timestamptz,
  own_text text CHECK (length(own_text) BETWEEN 1 AND 60000),
  -- When the change's files were removed.
  cleared_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  -- When it was no longer under way.
  settled_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, repository_id) REFERENCES workforce.repository_catalog (account_id, id),
  FOREIGN KEY (account_id, item_id) REFERENCES today.items (account_id, id),
  FOREIGN KEY (account_id, rule_id, rule_revision) REFERENCES automation.trigger_rule_revisions (account_id, rule_id, revision),
  FOREIGN KEY (account_id, event_id) REFERENCES automation.incoming_events (account_id, id) ON DELETE SET NULL (event_id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, handoff_id) REFERENCES workforce.handoffs (account_id, id),
  CONSTRAINT review_change CHECK ((change IS NULL) = (merge_base IS NULL) AND (merge_base IS NULL OR base_sha IS NOT NULL)),
  CONSTRAINT review_mission CHECK ((mission_id IS NULL OR merge_base IS NOT NULL) AND (state NOT IN ('working', 'checking', 'ready') OR mission_id IS NOT NULL)),
  CONSTRAINT review_draft CHECK ((draft IS NULL) = (handoff_id IS NULL) AND (draft IS NULL) = (drafted_at IS NULL) AND (draft IS NULL OR mission_id IS NOT NULL) AND (state NOT IN ('checking', 'ready') OR draft IS NOT NULL)),
  CONSTRAINT review_own_text CHECK (own_text IS NULL OR draft IS NOT NULL),
  CONSTRAINT review_reason CHECK ((reason_code IS NULL) = (reason IS NULL) AND (state NOT IN ('stopped', 'let_go') OR reason_code IS NOT NULL)),
  CONSTRAINT review_again CHECK (again_at IS NULL OR state = 'let_go'),
  CONSTRAINT review_settled CHECK ((settled_at IS NULL) = (state IN ('preparing', 'asked', 'working', 'checking')))
);
CREATE UNIQUE INDEX reviews_one_under_way ON pull_reviews.reviews (account_id, repository_id, number) WHERE settled_at IS NULL;
CREATE UNIQUE INDEX reviews_one_draft ON pull_reviews.reviews (account_id, repository_id, number, head_sha, merge_base) WHERE draft IS NOT NULL;
CREATE UNIQUE INDEX reviews_of_mission ON pull_reviews.reviews (account_id, mission_id) WHERE mission_id IS NOT NULL;
CREATE UNIQUE INDEX reviews_of_event ON pull_reviews.reviews (account_id, event_id) WHERE event_id IS NOT NULL;
CREATE INDEX reviews_of_item ON pull_reviews.reviews (account_id, item_id, created_at DESC);
-- What each look goes over: those under way, and the drafts that stand.
CREATE INDEX reviews_standing ON pull_reviews.reviews (account_id) WHERE state IN ('preparing', 'asked', 'working', 'checking', 'ready');
CREATE TRIGGER reviews_account_fixed BEFORE UPDATE ON pull_reviews.reviews FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE pull_reviews.files (
  account_id uuid NOT NULL,
  review_id uuid NOT NULL,
  -- As it is called in the work's input folder.
  name text NOT NULL CHECK (name ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  position integer NOT NULL CHECK (position >= 0),
  -- diff: the change itself, which a finding is held to.
  kind text NOT NULL CHECK (kind IN ('guide', 'diff', 'list', 'text', 'repository')),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size bigint NOT NULL CHECK (size >= 0),
  -- What the work is told of it.
  about text NOT NULL CHECK (length(about) <= 1200),
  PRIMARY KEY (account_id, review_id, name),
  FOREIGN KEY (account_id, review_id) REFERENCES pull_reviews.reviews (account_id, id)
);
CREATE TRIGGER files_account_fixed BEFORE UPDATE ON pull_reviews.files FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// 0.9.0 (ADR 0067, F9): what the company does with a person's Teams conversations (contexts/teams). The accounts are the
// person's own (today.connections), and connecting one lets nobody read or write anything with it.
//
// - teams.grants: the conversations of one account a department's employees (while they are its members) or one employee may
//   read, and whether they may propose messages to the chats among them. One live grant per holder and account: a change
//   revokes it and writes the next, so the history stays, and removing the account revokes every one. What a grant lets is
//   bounded again, at every use, by the company's ceiling for the account and the employee's own restriction
//   (workforce.access_rules).
// - teams.outbound: one message an employee proposed to one chat, and what became of it. It is written as being sent BEFORE
//   Microsoft is asked, so whatever happens in between leaves it "unknown", which is never sent again by itself. Its text and
//   the names of the people it was for are kept until TEAMS_LIMITS.textDays after it was settled.
// - teams.watches: the one conversation an event source of Automation listens to, fixed when it was made, from which moment on.
// - teams.heard: how far each conversation of a watch was heard -- the chat itself, or each thread of a channel -- and
//   whether Microsoft said since that something was written there. What says how far, by Microsoft's own clock, and the event
//   that was made of it are written together: a message is of one event at most.
const TEAMS = String.raw`
-- A Teams account is a resource like a mailbox: the company's ceiling and an employee's own restriction bound its grants.
ALTER TABLE workforce.access_rules
  DROP CONSTRAINT access_rules_resource_kind_check,
  ADD CONSTRAINT access_rules_resource_kind_check CHECK (resource_kind IN ('repository', 'mcp_server', 'mailbox', 'teams_account', 'database', 'pipeline', 'environment'));

-- What is written in a Teams conversation is an event too, and it comes with no secret: Microsoft says that something was
-- written, and Orbit Web looks itself.
ALTER TABLE automation.event_sources
  DROP CONSTRAINT event_sources_kind_check,
  DROP CONSTRAINT event_sources_check,
  ADD CONSTRAINT event_sources_kind_check CHECK (kind IN ('generic_webhook', 'github', 'azure_devops', 'internal', 'email', 'microsoft_teams')),
  ADD CONSTRAINT event_sources_check CHECK ((kind IN ('internal', 'email', 'microsoft_teams')) = (secret_sealed IS NULL));

ALTER TABLE intelligence.grant_uses
  DROP CONSTRAINT grant_uses_scope_check,
  ADD CONSTRAINT grant_uses_scope_check CHECK (scope ~ '^(connector:(github|azure)|(knowledge|mailbox|teams|share|repository):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');

CREATE SCHEMA teams;

CREATE TABLE teams.grants (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  employee_id uuid,
  department_id uuid,
  connection_id uuid NOT NULL,
  -- [{key, type, name}]: the chats and the channels it is for, and what each was called when it was chosen.
  conversations jsonb NOT NULL CHECK (jsonb_typeof(conversations) = 'array' AND jsonb_array_length(conversations) BETWEEN 1 AND 50 AND octet_length(conversations::text) <= 131072),
  may_propose boolean NOT NULL,
  expires_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  revoked_by text,
  revoked_at timestamptz,
  revoked_reason text CHECK (length(revoked_reason) <= 300),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, department_id) REFERENCES workforce.departments (account_id, id),
  FOREIGN KEY (account_id, connection_id) REFERENCES today.connections (account_id, id),
  CONSTRAINT grant_holder CHECK ((employee_id IS NULL) <> (department_id IS NULL)),
  CHECK ((revoked_by IS NULL) = (revoked_at IS NULL)),
  CHECK (revoked_reason IS NULL OR revoked_at IS NOT NULL),
  CHECK (expires_at IS NULL OR expires_at > created_at)
);
CREATE UNIQUE INDEX grants_one_live ON teams.grants (account_id, employee_id, connection_id) WHERE revoked_at IS NULL AND employee_id IS NOT NULL;
CREATE UNIQUE INDEX grants_one_live_per_department ON teams.grants (account_id, department_id, connection_id) WHERE revoked_at IS NULL AND department_id IS NOT NULL;
CREATE INDEX grants_live_by_connection ON teams.grants (account_id, connection_id) WHERE revoked_at IS NULL;
CREATE TRIGGER grants_account_fixed BEFORE UPDATE ON teams.grants FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE teams.outbound (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  connection_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  -- The grant it was proposed under (before it is sent, the employee's grant AS IT IS THEN must let it go), and the attempt
  -- that proposed it.
  grant_id uuid NOT NULL,
  run_id uuid,
  assignment_id uuid,
  mission_id uuid,
  conversation_key text NOT NULL CHECK (conversation_key LIKE 'teams:chat:%' AND length(conversation_key) <= 240),
  conversation_type text NOT NULL CHECK (conversation_type IN ('oneOnOne', 'group', 'meeting')),
  conversation_name text NOT NULL CHECK (length(conversation_name) BETWEEN 1 AND 200),
  -- [{id, name}]: who else was in the chat when it was last put before a person, or proposed.
  people jsonb CHECK (jsonb_typeof(people) = 'array' AND octet_length(people::text) <= 262144),
  body_text text CHECK (length(body_text) BETWEEN 1 AND 4000),
  -- The text is a person's, not the employee's any more.
  edited boolean NOT NULL DEFAULT false,
  text_digest text NOT NULL CHECK (text_digest ~ '^[0-9a-f]{64}$'),
  -- What the employee wrote, whatever became of the text: work that is done again, and says the same again, is told what
  -- became of it.
  proposed_digest text NOT NULL CHECK (proposed_digest ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK (state IN ('awaiting_approval', 'ready', 'sending', 'sent', 'unknown', 'failed', 'refused', 'rejected', 'expired', 'cancelled')),
  reason text CHECK (length(reason) <= 500),
  approval_id text,
  decision_id text CHECK (length(decision_id) <= 100),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  -- When it was last handed to Microsoft; when Orbit Web last looked in the chat whether it is there, and when it does again
  -- (null: it is not looked for any more, and while nobody knows a person says).
  handed_at timestamptz,
  looked_at timestamptz,
  look_at timestamptz,
  -- Microsoft's own id of it, once it is known, and when it was sent.
  remote_id text CHECK (length(remote_id) BETWEEN 1 AND 150),
  sent_at timestamptz,
  -- When its text and the names were removed.
  cleared_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, connection_id) REFERENCES today.connections (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, grant_id) REFERENCES teams.grants (account_id, id),
  FOREIGN KEY (account_id, run_id) REFERENCES workforce.runs (account_id, id),
  FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, approval_id) REFERENCES governance.approvals (account_id, id),
  CHECK (state <> 'awaiting_approval' OR approval_id IS NOT NULL),
  CHECK (state NOT IN ('sending', 'unknown') OR handed_at IS NOT NULL),
  CHECK (look_at IS NULL OR state = 'unknown'),
  CHECK ((state = 'sent') = (sent_at IS NOT NULL) AND (remote_id IS NULL OR state = 'sent')),
  CHECK ((body_text IS NULL) = (cleared_at IS NOT NULL) AND (people IS NULL) = (cleared_at IS NOT NULL)),
  CHECK (cleared_at IS NULL OR state NOT IN ('awaiting_approval', 'ready', 'sending', 'unknown'))
);
CREATE INDEX outbound_by_account ON teams.outbound (account_id, created_at DESC, id);
-- What removing an account cancels, and what a person settles.
CREATE INDEX outbound_open ON teams.outbound (account_id, connection_id) WHERE state IN ('awaiting_approval', 'ready', 'sending', 'unknown');
CREATE UNIQUE INDEX outbound_by_approval ON teams.outbound (account_id, approval_id) WHERE approval_id IS NOT NULL;
-- One message at Microsoft is one of these.
CREATE UNIQUE INDEX outbound_by_remote ON teams.outbound (account_id, conversation_key, remote_id) WHERE remote_id IS NOT NULL;
-- One piece of work says the same to a chat once.
CREATE UNIQUE INDEX outbound_once ON teams.outbound (account_id, assignment_id, conversation_key, proposed_digest) WHERE state IN ('awaiting_approval', 'ready', 'sending', 'sent', 'unknown');
CREATE INDEX outbound_to_look ON teams.outbound (look_at) WHERE look_at IS NOT NULL;
CREATE INDEX outbound_by_age ON teams.outbound (updated_at) WHERE cleared_at IS NULL;
CREATE TRIGGER outbound_account_fixed BEFORE UPDATE ON teams.outbound FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE teams.watches (
  account_id uuid NOT NULL,
  source_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  conversation_key text NOT NULL CHECK (conversation_key ~ '^teams:(chat|channel):' AND length(conversation_key) <= 240),
  conversation_type text NOT NULL CHECK (conversation_type IN ('oneOnOne', 'group', 'meeting', 'channel')),
  conversation_name text NOT NULL CHECK (length(conversation_name) BETWEEN 1 AND 200),
  -- Of what place Microsoft says that something was written there: the account's chats, or the channel itself (as
  -- today.sources names it).
  scope_key text NOT NULL CHECK (length(scope_key) BETWEEN 3 AND 200),
  -- What was written up to then is no event of it: by Microsoft's clock.
  began_at timestamptz NOT NULL,
  -- When it is looked through next whether or not Microsoft said anything.
  whole_at timestamptz NOT NULL,
  looked_at timestamptz,
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  last_error text CHECK (length(last_error) <= 500),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, source_id),
  FOREIGN KEY (account_id, source_id) REFERENCES automation.event_sources (account_id, id),
  FOREIGN KEY (account_id, connection_id) REFERENCES today.connections (account_id, id)
);
-- What a call of Microsoft's is matched by, and what a look takes.
CREATE INDEX watches_by_place ON teams.watches (scope_key, conversation_key);
CREATE INDEX watches_whole ON teams.watches (whole_at);
CREATE TRIGGER watches_account_fixed BEFORE UPDATE ON teams.watches FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE teams.heard (
  account_id uuid NOT NULL,
  source_id uuid NOT NULL,
  object_key text NOT NULL CHECK (object_key ~ '^teams:(chat|thread):' AND length(object_key) <= 260),
  -- When the last message that was heard there was written (null: none was).
  read_to timestamptz,
  -- How often Microsoft has said that something was written there: a look that finds it went on is not the last. Then since
  -- when nobody has looked, and when somebody does.
  asks bigint NOT NULL DEFAULT 0 CHECK (asks >= 0),
  asked_at timestamptz,
  due_at timestamptz,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, source_id, object_key),
  FOREIGN KEY (account_id, source_id) REFERENCES teams.watches (account_id, source_id),
  CHECK ((asked_at IS NULL) = (due_at IS NULL))
);
CREATE INDEX heard_due ON teams.heard (due_at) WHERE due_at IS NOT NULL;
CREATE INDEX heard_by_age ON teams.heard (updated_at) WHERE due_at IS NULL;
CREATE TRIGGER heard_account_fixed BEFORE UPDATE ON teams.heard FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// (0.9.0) THE FACTORY'S DELIVERIES (ADR 0067, F8): a change is proposed to its repository in two writes, its branch and
// then its pull request, and each of them has three outcomes: done, not done, not known. What 0.8.2 kept of one effect --
// a proposal, an intent, its attempts -- keeps saying it; what these columns add is which of the two is next, when somebody
// looks again, and the one commit everything is about, made before anybody decides.
//
// - factory.project_binding_revisions: a project's binding as it was at each revision. Work already under way is held to
//   the binding as it is now, and what was decided stays readable under the revision it was decided with.
// - factory.pull_requests: a pull request that was read at its provider and is the one an intent asked for: at the pinned
//   commit, onto the branch it was decided for. It stands beside the intent because it goes on changing after it.
const FACTORY_DELIVERIES = String.raw`
CREATE TABLE factory.project_binding_revisions (
  account_id uuid NOT NULL,
  binding_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  name text NOT NULL,
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  config jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, binding_id, revision),
  FOREIGN KEY (account_id, binding_id) REFERENCES factory.project_bindings (account_id, id)
);
CREATE TRIGGER factory_project_binding_revisions_account_fixed BEFORE UPDATE ON factory.project_binding_revisions FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

ALTER TABLE factory.external_proposals
  DROP CONSTRAINT external_proposals_account_id_order_id_operation_digest_key,
  -- Whose attempt proposed it (null: no attempt did), and the project's binding as it was then (null: of no project).
  ADD COLUMN run_id uuid,
  ADD COLUMN binding_id uuid,
  ADD COLUMN binding_revision integer,
  -- Of a pull request: the company's repository, the branch it makes there, and the one commit that branch is made at.
  ADD COLUMN repository_id uuid,
  ADD COLUMN head_branch text,
  ADD COLUMN head_commit text CHECK (head_commit ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  -- Let go without a person's approval; and the policy's decision it stands on.
  ADD COLUMN automatic boolean NOT NULL DEFAULT false,
  ADD COLUMN decision_key text,
  -- Nothing more of it is to be done. What was sent before is still looked for.
  ADD COLUMN cancelled_at timestamptz,
  -- Why it came to nothing, or to no more, in words a person reads; and the proposal that took its place.
  ADD COLUMN ended_reason text CHECK (length(ended_reason) <= 1000),
  ADD COLUMN superseded_by uuid,
  -- Which was kept after which. (created_at is the time its commit carries, taken before it was worked out: of two that
  -- were worked out side by side it says nothing.)
  ADD COLUMN seq bigint GENERATED ALWAYS AS IDENTITY,
  ADD CONSTRAINT external_proposals_run_fk FOREIGN KEY (account_id, run_id) REFERENCES workforce.runs (account_id, id),
  ADD CONSTRAINT external_proposals_binding_fk FOREIGN KEY (account_id, binding_id, binding_revision) REFERENCES factory.project_binding_revisions (account_id, binding_id, revision),
  ADD CONSTRAINT external_proposals_repository_fk FOREIGN KEY (account_id, repository_id) REFERENCES workforce.repository_catalog (account_id, id),
  ADD CONSTRAINT external_proposals_superseded_fk FOREIGN KEY (account_id, superseded_by) REFERENCES factory.external_proposals (account_id, id),
  ADD CONSTRAINT external_proposals_binding_whole CHECK ((binding_id IS NULL) = (binding_revision IS NULL)),
  ADD CONSTRAINT external_proposals_branch_whole CHECK ((repository_id IS NULL) = (head_branch IS NULL) AND (head_branch IS NULL) = (head_commit IS NULL));
-- The same thing is asked for once while it is open or done; one that came to nothing may be asked for again, and so may a
-- deployment that is done: something else may have taken its place since.
CREATE UNIQUE INDEX external_proposals_once ON factory.external_proposals (account_id, order_id, operation_digest)
  WHERE state NOT IN ('failed', 'cancelled', 'superseded') AND NOT (state = 'completed' AND operation_kind IN ('staging_deploy', 'production_deploy', 'rollback'));
-- A verified candidate has one pull request in a repository: open, or on its way.
CREATE UNIQUE INDEX external_proposals_candidate ON factory.external_proposals (account_id, order_id, repository_id, (payload->>'candidateTree')) WHERE repository_id IS NOT NULL AND state NOT IN ('failed', 'cancelled', 'superseded');
-- A branch of a repository is made for one proposal at a time.
CREATE UNIQUE INDEX external_proposals_branch ON factory.external_proposals (account_id, repository_id, head_branch) WHERE head_branch IS NOT NULL AND state IN ('proposed', 'approval_requested', 'dispatched', 'reconciling');

CREATE OR REPLACE FUNCTION factory.external_proposal_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.action_kind <> OLD.action_kind OR NEW.operation_kind <> OLD.operation_kind OR NEW.provider_target <> OLD.provider_target
     OR NEW.operation_digest <> OLD.operation_digest OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.preconditions IS DISTINCT FROM OLD.preconditions OR NEW.fingerprint <> OLD.fingerprint
     OR NEW.run_id IS DISTINCT FROM OLD.run_id OR NEW.binding_id IS DISTINCT FROM OLD.binding_id OR NEW.binding_revision IS DISTINCT FROM OLD.binding_revision
     OR NEW.repository_id IS DISTINCT FROM OLD.repository_id OR NEW.head_branch IS DISTINCT FROM OLD.head_branch OR NEW.head_commit IS DISTINCT FROM OLD.head_commit
     OR NEW.automatic <> OLD.automatic THEN
    RAISE EXCEPTION 'external proposal % is immutable once normalized', OLD.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE factory.dispatch_intents
  -- What is next: of a pull request its branch, then the pull request; of anything else the whole effect.
  ADD COLUMN step text NOT NULL DEFAULT 'effect' CHECK (step IN ('effect', 'branch', 'pull_request')),
  -- When the branch was read at the pinned commit in its repository: from then on it is out there.
  ADD COLUMN branch_at timestamptz,
  -- When Orbit Web takes it up by itself (null: it does not). While an attempt is under way: when that attempt's time is up.
  ADD COLUMN due_at timestamptz,
  -- How often in a row it was taken up and got no further.
  ADD COLUMN tries integer NOT NULL DEFAULT 0 CHECK (tries >= 0),
  ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  ADD CONSTRAINT dispatch_intents_due_open CHECK (due_at IS NULL OR state IN ('pending', 'in_flight', 'unknown'));
CREATE INDEX dispatch_intents_due ON factory.dispatch_intents (due_at) WHERE due_at IS NOT NULL;

ALTER TABLE factory.external_attempts ADD COLUMN step text NOT NULL DEFAULT 'effect' CHECK (step IN ('effect', 'branch', 'pull_request'));

CREATE TABLE factory.pull_requests (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  order_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  intent_id uuid NOT NULL,
  repository_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('github', 'azure_devops')),
  -- The repository as its provider names it for good, whatever it is called; and the pull request in it.
  provider_repository text NOT NULL CHECK (length(provider_repository) BETWEEN 1 AND 120),
  number integer NOT NULL CHECK (number >= 1),
  url text NOT NULL CHECK (url ~ '^https://'),
  head_branch text NOT NULL,
  base_branch text NOT NULL,
  -- What was verified and decided on: the commit it was opened at, that commit's tree, and the base it was made on.
  head_commit text NOT NULL,
  base_commit text NOT NULL,
  tree text NOT NULL,
  draft boolean NOT NULL,
  -- As it was last read at its provider.
  state text NOT NULL CHECK (state IN ('open', 'merged', 'closed')),
  seen_head text,
  seen_at timestamptz NOT NULL,
  opened_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  UNIQUE (account_id, intent_id),
  UNIQUE (account_id, provider, provider_repository, number),
  FOREIGN KEY (account_id, order_id) REFERENCES factory.orders (account_id, id),
  FOREIGN KEY (account_id, proposal_id) REFERENCES factory.external_proposals (account_id, id),
  FOREIGN KEY (account_id, intent_id) REFERENCES factory.dispatch_intents (account_id, id),
  FOREIGN KEY (account_id, repository_id) REFERENCES workforce.repository_catalog (account_id, id)
);
CREATE INDEX pull_requests_by_order ON factory.pull_requests (account_id, order_id, created_at DESC);
CREATE TRIGGER factory_pull_requests_account_fixed BEFORE UPDATE ON factory.pull_requests FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// (0.9.0) WHAT A DELIVERY WAS CHECKED AS (ADR 0067, F8): what the checks a project requires came to on the commit that was
// verified, as Orbit Web read it at their provider.
//
// - factory.check_runs: one try of one run. What it tested is kept with it: the pull request's own commit, or a merge of
//   exactly the commit it was verified on and that one -- or why neither is known. It is of the pull request, and through
//   it of one repository, one order and one account.
// - factory.pull_requests gains when it is read again, and what was read of it: where it goes, and what merged it.
// - factory.orders gains the delivery its owner accepted, as it stood then: nothing that is read later changes it.
// - factory.ci_receipts keeps what a person notes of a check, and only that: nothing in it may say it is to be believed.
const FACTORY_CHECKS = String.raw`
ALTER TABLE factory.pull_requests
  -- The branch it goes onto now, and the commit that merged it as it was verified (null: not read, or none did).
  ADD COLUMN goes_onto text,
  ADD COLUMN merged_as text,
  -- When the reading of its checks that is kept here began (null: they were not read yet), and the checks it asked for, by
  -- their provider's own ids: whether there is a run of any other is not known. An older reading is never written.
  ADD COLUMN checked_at timestamptz,
  ADD COLUMN checked_for text[] NOT NULL DEFAULT '{}',
  -- When it is read again by itself (null: it is not), when a reading last showed something new (null: none did since it was
  -- opened), and when a webhook last said that something happened there: a reading that began before that did not see it.
  ADD COLUMN check_due_at timestamptz,
  ADD COLUMN check_news_at timestamptz,
  ADD COLUMN check_hint_at timestamptz,
  -- When the last try to read it began, whatever came of that (null: nobody tried yet); why it came to nothing (null: it did
  -- not), and whether that may pass by itself or a person has to mend it.
  ADD COLUMN check_tried_at timestamptz,
  ADD COLUMN check_problem text CHECK (length(check_problem) <= 1000),
  ADD COLUMN check_problem_passes boolean,
  ADD CONSTRAINT pull_requests_problem_whole CHECK ((check_problem IS NULL) = (check_problem_passes IS NULL)),
  -- What is kept of its checks is kept of the commit it was opened at, and of no other.
  ADD CONSTRAINT pull_requests_at_their_commit UNIQUE (account_id, id, head_commit);
CREATE INDEX pull_requests_check_due ON factory.pull_requests (check_due_at) WHERE check_due_at IS NOT NULL;
CREATE INDEX pull_requests_followed ON factory.pull_requests (account_id, provider, provider_repository) WHERE check_due_at IS NOT NULL;

CREATE TABLE factory.check_runs (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  pull_request_id uuid NOT NULL,
  -- The workflow or pipeline and the run, by their provider's own ids; of two runs the one with the greater number is the
  -- later one, and of two tries of one run the later has the greater attempt.
  workflow_key text NOT NULL CHECK (length(workflow_key) BETWEEN 1 AND 64),
  run_key text NOT NULL CHECK (length(run_key) BETWEEN 1 AND 64),
  run_number bigint NOT NULL CHECK (run_number >= 0),
  attempt integer NOT NULL CHECK (attempt >= 1),
  -- What started it; how far it is; and, in its provider's own word, how it ended or where it is.
  started_by text NOT NULL CHECK (length(started_by) BETWEEN 1 AND 80),
  outcome text NOT NULL CHECK (outcome IN ('running', 'succeeded', 'failed')),
  said text NOT NULL CHECK (length(said) BETWEEN 1 AND 80),
  -- The commit of the pull request it was started for, and what it tested: that commit itself, a merge of exactly the commit
  -- it was verified on and that one, something else (or nobody can tell any more), or not known yet -- then why. All but the
  -- last is settled for good. Of a merge, tested_commit is the one its provider says it built, or the one GitHub tries the
  -- pull request with (null: it was merged since).
  head_commit text NOT NULL,
  tested text NOT NULL CHECK (tested IN ('head', 'merge', 'other', 'unproven')),
  tested_commit text,
  base_commit text,
  why text CHECK (length(why) <= 500),
  -- The version of its file or definition that ran (null: nobody asks for one).
  revision text CHECK (length(revision) <= 128),
  url text NOT NULL CHECK (url ~ '^https://'),
  started_at timestamptz NOT NULL,
  changed_at timestamptz NOT NULL,
  -- When the reading that saw it so began.
  observed_at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  UNIQUE (account_id, pull_request_id, workflow_key, run_key, attempt),
  FOREIGN KEY (account_id, pull_request_id, head_commit) REFERENCES factory.pull_requests (account_id, id, head_commit),
  CHECK (tested <> 'head' OR tested_commit = head_commit),
  CHECK (tested <> 'merge' OR base_commit IS NOT NULL)
);
CREATE TRIGGER factory_check_runs_account_fixed BEFORE UPDATE ON factory.check_runs FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

ALTER TABLE factory.orders ADD COLUMN accepted_delivery jsonb CHECK (jsonb_typeof(accepted_delivery) = 'object');
CREATE FUNCTION factory.accepted_delivery_stays() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.accepted_delivery IS NOT NULL AND NEW.accepted_delivery IS DISTINCT FROM OLD.accepted_delivery THEN
    RAISE EXCEPTION 'the delivery order % was accepted with does not change', OLD.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orders_accepted_delivery_stays BEFORE UPDATE ON factory.orders FOR EACH ROW EXECUTE FUNCTION factory.accepted_delivery_stays();

ALTER TABLE factory.ci_receipts ADD CONSTRAINT ci_receipts_only_notes CHECK (NOT trusted);
`;

// (0.9.0) WHAT WAS RECORDED TOGETHER (ADR 0067): every record of one request, one reading or one event carries the same
// correlation, and Governance › Audit shows them by it.
const AUDIT_TOGETHER = String.raw`
CREATE INDEX audit_by_correlation ON governance.audit_events (chain_id, correlation_id, seq);
`;

// (0.9.0) WHAT WAS LET GO BEFORE SOMETHING WAS SWITCHED OFF (ADR 0067 F8): how often the Factory was suspended so far, and of
// what was let go how often it had been by then, and at which revision its project's rules were. Where the Factory was
// suspended since, nothing more of it is written until a person says so; and what went without a person's approval goes no
// further once its project let none go so, for however short a while.
const FACTORY_PAUSES = String.raw`
ALTER TABLE factory.positions ADD COLUMN suspended_count integer NOT NULL DEFAULT 0 CHECK (suspended_count >= 0);
ALTER TABLE factory.dispatch_intents
  ADD COLUMN suspended_count integer NOT NULL DEFAULT 0 CHECK (suspended_count >= 0),
  -- (0: its work names no project.)
  ADD COLUMN binding_revision integer NOT NULL DEFAULT 0 CHECK (binding_revision >= 0);
`;

// (0.9.1) THE COMPANY DELETED BY ITS OWNER (ADR 0068): what is being deleted says so on its office, and is never taken
// back. From then on nothing of it begins (company_entered: a command waits for no one, and who stops the company waits
// until every command that began before is over), and what history never lets go of is let go of -- by that deletion
// alone: each of these tables still refuses a DELETE of any other company's, and of any row a person or a program would
// take away by itself. The audit log is not among them: it is the account's, and stays.
const COMPANY_DELETION = String.raw`
ALTER TABLE workforce.offices
  ADD COLUMN deletion_id uuid,
  ADD COLUMN deletion_requested_at timestamptz,
  ADD COLUMN deletion_requested_by text CHECK (length(deletion_requested_by) BETWEEN 1 AND 200),
  -- What is being done now: its work is stopped, its desks are removed, then its files, then its records.
  ADD COLUMN deletion_step text CHECK (deletion_step IN ('stopping', 'volumes', 'files', 'records')),
  -- What the step waits for, or what went wrong the last time it was tried (null: it goes on).
  ADD COLUMN deletion_waiting text CHECK (length(deletion_waiting) BETWEEN 1 AND 500),
  ADD CONSTRAINT office_deletion_whole CHECK (
    (deletion_id IS NULL) = (deletion_requested_at IS NULL) AND (deletion_id IS NULL) = (deletion_requested_by IS NULL)
    AND (deletion_id IS NULL) = (deletion_step IS NULL) AND (deletion_id IS NOT NULL OR deletion_waiting IS NULL));

CREATE FUNCTION workforce.office_deletion_goes_on() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.deletion_id IS NOT NULL AND (NEW.deletion_id IS DISTINCT FROM OLD.deletion_id OR NEW.deletion_requested_at IS DISTINCT FROM OLD.deletion_requested_at
     OR NEW.deletion_requested_by IS DISTINCT FROM OLD.deletion_requested_by) THEN
    RAISE EXCEPTION 'office % is being deleted: that is never taken back', OLD.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER office_deletion_goes_on BEFORE UPDATE ON workforce.offices FOR EACH ROW EXECUTE FUNCTION workforce.office_deletion_goes_on();

-- Whether this account's company is being deleted, as the statement that asks sees it.
CREATE FUNCTION workforce.company_deleting(account uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM workforce.offices o WHERE o.account_id = account AND o.deletion_id IS NOT NULL)
$$;

-- What a command of the company asks first. The lock is shared among them and held until each ends: whoever takes it
-- alone (pg_try_advisory_xact_lock, never waiting) knows that no command which began before the deletion is still at
-- work. The answer is read after the lock, by a statement of its own, so it is never older than the lock.
CREATE FUNCTION workforce.company_entered(account uuid) RETURNS boolean LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('company:' || account::text, 0));
  RETURN NOT EXISTS (SELECT 1 FROM workforce.offices o WHERE o.account_id = account AND o.deletion_id IS NOT NULL);
END $$;

-- Each of these forbade a change and a removal by one trigger (a kept document its removal alone). Now one forbids the
-- change, always, and one the removal, unless the whole company goes.
DO $$
DECLARE
  kept record;
BEGIN
  FOR kept IN SELECT * FROM (VALUES
    ('automation.event_source_revisions', 'event_source_revisions_fixed', 'automation.revision_never_changes', true),
    ('automation.grant_revisions', 'grant_revisions_fixed', 'automation.revision_never_changes', true),
    ('automation.trigger_rule_revisions', 'trigger_rule_revisions_fixed', 'automation.revision_never_changes', true),
    ('delivery.destination_revisions', 'destination_revisions_fixed', 'delivery.revision_never_changes', true),
    ('enterprise.grants', 'grants_fixed', 'enterprise.grant_never_changes', true),
    ('factory.requirement_revisions', 'factory_requirement_revision_immutable', 'factory.requirement_revision_immutable', true),
    ('governance.department_policy_revisions', 'department_policy_revisions_published', 'governance.published_never_changes', true),
    ('intelligence.experience_history', 'experience_history_only_added', 'intelligence.history_only_added', true),
    ('objectives.evaluations', 'evaluations_only_added', 'objectives.evaluations_only_added', true),
    ('records.documents', 'document_kept', 'records.document_kept', false),
    ('records.files', 'file_fixed', 'records.file_fixed', true),
    ('security.incident_actions', 'incident_actions_never_change', 'security.actions_never_change', true),
    ('workforce.appointments', 'appointment_fixed', 'workforce.appointment_fixed', true),
    ('workforce.clarification_routes', 'clarification_route_fixed', 'workforce.route_fixed', true),
    ('workforce.departments', 'system_department_protected', 'workforce.system_department_protected', true),
    ('workforce.mission_inputs', 'mission_inputs_fixed', 'workforce.mission_input_never_changes', true),
    ('workforce.mission_template_revisions', 'mission_template_revisions_fixed', 'workforce.template_revision_never_changes', true)
  ) AS t (place, rule, says, changes)
  LOOP
    EXECUTE format('DROP TRIGGER %I ON %s', kept.rule, kept.place);
    IF kept.changes THEN
      EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION %s()', kept.rule, kept.place, kept.says);
    END IF;
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %s FOR EACH ROW WHEN (NOT workforce.company_deleting(OLD.account_id)) EXECUTE FUNCTION %s()', CASE WHEN kept.changes THEN kept.rule || '_until_deleted' ELSE kept.rule END, kept.place, kept.says);
  END LOOP;
END $$;

-- A row goes only once nothing names it any more, and that is asked of each: where what a company works on has many of both,
-- it is looked up, not searched for among all of the account's (measured: 16,000 missions went in 22 seconds with these, and
-- in 87, 50 of them in one statement, without).
CREATE INDEX consumer_inbox_by_event ON workforce.consumer_inbox (event_id);
CREATE INDEX assignments_by_parent ON workforce.assignments (account_id, parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX decisions_by_mission ON workforce.decisions (account_id, mission_id);
CREATE INDEX records_by_assignment ON records.documents (account_id, assignment_id);
CREATE INDEX records_by_template ON records.documents (account_id, template_id) WHERE template_id IS NOT NULL;
CREATE INDEX record_files_by_artifact ON records.files (account_id, artifact_id);
CREATE INDEX factory_checkpoints_by_assignment ON factory.checkpoints (account_id, assignment_id);
CREATE INDEX factory_evidence_in_conflict ON factory.evidence_records (account_id, conflict_with_id) WHERE conflict_with_id IS NOT NULL;
CREATE INDEX factory_proposals_by_run ON factory.external_proposals (account_id, run_id);
`;

// EMPLOYEE AUTONOMY (Orbit Web 0.9.1, ADR 0069): whether one employee may begin work by itself, what it looks after, and
// what came of it. It owns no execution: once there is a mission, the mission says how the work goes.
//
// Nobody is switched on by this, or by anything that is missing: an employee without a profile is off.
const EMPLOYEE_AUTONOMY = String.raw`
CREATE SCHEMA autonomy;

-- What a revision, a yes or a decision said stays as it was. (Their rows go with the whole company, or -- decisions --
-- once they are old.)
CREATE FUNCTION autonomy.never_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'what %.% says is never changed or removed', TG_TABLE_SCHEMA, TG_TABLE_NAME USING ERRCODE = 'P0001';
END $$;

CREATE TABLE autonomy.profiles (
  account_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  -- On only by a person's act on this employee, by name.
  enabled boolean NOT NULL DEFAULT false,
  mode text NOT NULL DEFAULT 'observe' CHECK (mode IN ('observe', 'recommend', 'internal', 'governed_external')),
  background_allowed boolean NOT NULL DEFAULT false,
  review_first boolean NOT NULL DEFAULT true,
  reads_today boolean NOT NULL DEFAULT false,
  timezone text NOT NULL CHECK (length(timezone) BETWEEN 1 AND 64),
  -- Local days (1 Monday .. 7 Sunday) and local times of day; until before from: over midnight.
  working_days smallint[] NOT NULL CHECK (cardinality(working_days) BETWEEN 1 AND 7 AND working_days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]),
  working_from text CHECK (working_from ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  working_until text CHECK (working_until ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  quiet_from text CHECK (quiet_from ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  quiet_until text CHECK (quiet_until ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  days_off date[] NOT NULL DEFAULT '{}' CHECK (cardinality(days_off) <= 60),
  concurrent_runs integer NOT NULL DEFAULT 1 CHECK (concurrent_runs BETWEEN 1 AND 3),
  hourly_runs integer NOT NULL CHECK (hourly_runs BETWEEN 1 AND 60),
  daily_runs integer NOT NULL CHECK (daily_runs BETWEEN 1 AND 200),
  daily_minutes integer NOT NULL CHECK (daily_minutes BETWEEN 10 AND 1440),
  retry_attempts integer NOT NULL CHECK (retry_attempts BETWEEN 0 AND 5),
  revision_cycles integer NOT NULL CHECK (revision_cycles BETWEEN 0 AND 5),
  effective_from timestamptz,
  expires_at timestamptz,
  paused_at timestamptz,
  -- Null while paused: until somebody resumes it.
  pause_until timestamptz,
  pause_reason text CHECK (length(pause_reason) <= 300),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  updated_by text NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 200),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  PRIMARY KEY (account_id, employee_id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  CONSTRAINT profile_hours CHECK (
    (working_from IS NULL) = (working_until IS NULL) AND (working_from IS NULL OR working_from <> working_until)
    AND (quiet_from IS NULL) = (quiet_until IS NULL) AND (quiet_from IS NULL OR quiet_from <> quiet_until)),
  CONSTRAINT profile_runs CHECK (hourly_runs <= daily_runs),
  CONSTRAINT profile_ends_after_it_begins CHECK (effective_from IS NULL OR expires_at IS NULL OR expires_at > effective_from),
  CONSTRAINT profile_pause CHECK ((paused_at IS NULL) = (pause_reason IS NULL) AND (paused_at IS NOT NULL OR pause_until IS NULL))
);
CREATE TRIGGER profiles_account_fixed BEFORE UPDATE ON autonomy.profiles FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- The profile as each act left it: who did what, and what it was set to then.
CREATE TABLE autonomy.profile_revisions (
  account_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  act text NOT NULL CHECK (act IN ('saved', 'enabled', 'disabled', 'paused', 'resumed', 'left')),
  enabled boolean NOT NULL,
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object' AND octet_length(settings::text) <= 16384),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 300),
  changed_by text NOT NULL CHECK (length(changed_by) BETWEEN 1 AND 200),
  changed_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, employee_id, version),
  FOREIGN KEY (account_id, employee_id) REFERENCES autonomy.profiles (account_id, employee_id)
);

CREATE TABLE autonomy.responsibilities (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  -- Whose it is.
  employee_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('draft', 'disabled', 'enabled', 'paused', 'retired')),
  paused_at timestamptz,
  paused_until timestamptz,
  pause_reason text CHECK (length(pause_reason) <= 300),
  -- Its revision in force, and what of that revision is asked for without reading it.
  revision integer NOT NULL CHECK (revision >= 1),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  kind text NOT NULL CHECK (length(kind) BETWEEN 1 AND 40),
  trigger_kind text NOT NULL CHECK (trigger_kind IN ('time', 'event', 'condition', 'manual')),
  priority smallint NOT NULL CHECK (priority BETWEEN 0 AND 9),
  critical boolean NOT NULL,
  expires_at timestamptz,
  copied_from uuid,
  template text CHECK (length(template) BETWEEN 2 AND 64),
  -- When it is next looked at (null: nothing will by itself), and who is looking now: whoever comes after look_until takes
  -- over from whoever did not come back.
  next_look_at timestamptz,
  looked_at timestamptz,
  look_token uuid,
  look_until timestamptz,
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL,
  updated_by text NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 200),
  updated_at timestamptz NOT NULL,
  retired_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, copied_from) REFERENCES autonomy.responsibilities (account_id, id),
  CONSTRAINT responsibility_pause CHECK ((state = 'paused') = (paused_at IS NOT NULL) AND (paused_at IS NULL) = (pause_reason IS NULL) AND (paused_at IS NOT NULL OR paused_until IS NULL)),
  CONSTRAINT responsibility_retired CHECK ((state = 'retired') = (retired_at IS NOT NULL)),
  -- What is not switched on is never looked at.
  CONSTRAINT responsibility_looks CHECK (next_look_at IS NULL OR state IN ('enabled', 'paused')),
  CONSTRAINT responsibility_looker CHECK ((look_token IS NULL) = (look_until IS NULL))
);
-- What is due, and nothing else: an employee who is off has no row here, and costs nothing.
CREATE INDEX responsibilities_due ON autonomy.responsibilities (next_look_at) WHERE next_look_at IS NOT NULL;
CREATE INDEX responsibilities_by_employee ON autonomy.responsibilities (account_id, employee_id, created_at);
CREATE INDEX responsibilities_copied ON autonomy.responsibilities (account_id, copied_from) WHERE copied_from IS NOT NULL;
CREATE TRIGGER responsibilities_account_fixed BEFORE UPDATE ON autonomy.responsibilities FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

CREATE TABLE autonomy.responsibility_revisions (
  account_id uuid NOT NULL,
  responsibility_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1),
  -- Whose it was then.
  employee_id uuid NOT NULL,
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 65536),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  -- Whether a yes to the one before did not cover it: it changed what may be reached or done, or whose it is.
  material boolean NOT NULL,
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, responsibility_id, revision),
  FOREIGN KEY (account_id, responsibility_id) REFERENCES autonomy.responsibilities (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id)
);

-- A person's yes to one revision of a responsibility of one employee: what its work may use and do, until when. One is in
-- force at a time; it only ever ends.
CREATE TABLE autonomy.authorizations (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  responsibility_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  revision integer NOT NULL,
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  actions text[] NOT NULL,
  scope jsonb NOT NULL CHECK (jsonb_typeof(scope) = 'object' AND octet_length(scope::text) <= 32768),
  granted_by text NOT NULL CHECK (length(granted_by) BETWEEN 1 AND 200),
  granted_at timestamptz NOT NULL,
  expires_at timestamptz CHECK (expires_at > granted_at),
  ended_at timestamptz,
  ended_by text CHECK (length(ended_by) BETWEEN 1 AND 200),
  end_reason text CHECK (length(end_reason) BETWEEN 1 AND 300),
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, responsibility_id, revision) REFERENCES autonomy.responsibility_revisions (account_id, responsibility_id, revision),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL) AND (ended_at IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX authorizations_one_in_force ON autonomy.authorizations (account_id, responsibility_id) WHERE ended_at IS NULL;
CREATE INDEX authorizations_by_responsibility ON autonomy.authorizations (account_id, responsibility_id, granted_at DESC);
CREATE FUNCTION autonomy.authorization_only_ends() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL
     OR (to_jsonb(NEW) - ARRAY['ended_at', 'ended_by', 'end_reason']) <> (to_jsonb(OLD) - ARRAY['ended_at', 'ended_by', 'end_reason']) THEN
    RAISE EXCEPTION 'an authorization never changes: it ends, once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER authorizations_only_end BEFORE UPDATE ON autonomy.authorizations FOR EACH ROW EXECUTE FUNCTION autonomy.authorization_only_ends();

-- One subject in one round of it, as one responsibility found it: the same again is this row.
CREATE TABLE autonomy.occurrences (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  responsibility_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  -- The revision it is looked at by.
  revision integer NOT NULL,
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 300),
  round text NOT NULL CHECK (length(round) BETWEEN 1 AND 120),
  -- What happened (an event of the contract's list), or that a time came, a condition became true, a person asked.
  what text NOT NULL CHECK (length(what) BETWEEN 1 AND 60),
  work_type text CHECK (length(work_type) BETWEEN 1 AND 40),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  url text CHECK (length(url) BETWEEN 1 AND 1000),
  -- The few plain facts its rules read, never what a source said in full.
  facts jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(facts) = 'object' AND octet_length(facts::text) <= 16384),
  -- Where it was found: the source, and the entry of that source's own journal.
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 80),
  entry text CHECK (length(entry) BETWEEN 1 AND 200),
  correlation_id text NOT NULL CHECK (length(correlation_id) BETWEEN 1 AND 200),
  causal_depth integer NOT NULL CHECK (causal_depth BETWEEN 0 AND 100),
  state text NOT NULL CHECK (state IN ('DISCOVERED', 'EVALUATING', 'NO_ACTION', 'DEFERRED', 'WAITING_APPROVAL', 'READY', 'DISPATCHING', 'LINKED', 'BLOCKED', 'SUPERSEDED', 'CANCELLED')),
  decision text CHECK (decision IN ('CREATE_NEW_WORK', 'LINK_EXISTING_WORK', 'JOIN_EXISTING_WORK', 'REQUEST_REVIEW', 'DEFER', 'IGNORE_DUPLICATE', 'ESCALATE_CONFLICT', 'NO_ACTION')),
  reason_code text CHECK (length(reason_code) BETWEEN 1 AND 60),
  reason text CHECK (length(reason) BETWEEN 1 AND 500),
  failure text CHECK (failure IN ('TRANSIENT', 'PERMANENT', 'AUTHORIZATION', 'RESOURCE', 'STALE_INPUT', 'HUMAN_DECISION', 'EXTERNAL_UNKNOWN', 'VERIFICATION')),
  -- When it is taken up next (null: not by itself). While somebody has it in hand, when that ends: whoever comes after
  -- takes over from whoever did not come back.
  due_at timestamptz,
  taken_by uuid,
  tries integer NOT NULL DEFAULT 0 CHECK (tries >= 0),
  authorization_id uuid,
  approval_id text,
  mission_id uuid,
  -- When its own mission was begun (null: none was, or the work was there before): what limits count.
  began_at timestamptz,
  found_at timestamptz NOT NULL,
  settled_at timestamptz,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  CONSTRAINT occurrence_once UNIQUE (account_id, responsibility_id, subject, round),
  FOREIGN KEY (account_id, responsibility_id, revision) REFERENCES autonomy.responsibility_revisions (account_id, responsibility_id, revision),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, authorization_id) REFERENCES autonomy.authorizations (account_id, id),
  FOREIGN KEY (account_id, approval_id) REFERENCES governance.approvals (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  CONSTRAINT occurrence_in_hand CHECK ((state IN ('EVALUATING', 'DISPATCHING')) = (taken_by IS NOT NULL)),
  CONSTRAINT occurrence_settled CHECK ((state IN ('NO_ACTION', 'LINKED', 'SUPERSEDED', 'CANCELLED')) = (settled_at IS NOT NULL) AND (settled_at IS NULL OR due_at IS NULL)),
  CONSTRAINT occurrence_goes_on CHECK (state NOT IN ('DISCOVERED', 'EVALUATING', 'DEFERRED', 'READY', 'DISPATCHING') OR due_at IS NOT NULL),
  CONSTRAINT occurrence_reason CHECK ((reason_code IS NULL) = (reason IS NULL) AND (state NOT IN ('NO_ACTION', 'DEFERRED', 'WAITING_APPROVAL', 'BLOCKED', 'SUPERSEDED', 'CANCELLED') OR reason_code IS NOT NULL)),
  CONSTRAINT occurrence_failure CHECK ((state = 'BLOCKED') = (failure IS NOT NULL)),
  CONSTRAINT occurrence_work CHECK ((state <> 'LINKED' OR mission_id IS NOT NULL) AND (began_at IS NULL OR mission_id IS NOT NULL) AND (state NOT IN ('READY', 'DISPATCHING') OR authorization_id IS NOT NULL)),
  CONSTRAINT occurrence_approval CHECK (state <> 'WAITING_APPROVAL' OR approval_id IS NOT NULL)
);
CREATE INDEX occurrences_due ON autonomy.occurrences (due_at) WHERE due_at IS NOT NULL;
CREATE INDEX occurrences_open ON autonomy.occurrences (account_id, employee_id) WHERE settled_at IS NULL;
CREATE INDEX occurrences_by_employee ON autonomy.occurrences (account_id, employee_id, found_at DESC, id);
CREATE INDEX occurrences_by_responsibility ON autonomy.occurrences (account_id, responsibility_id, found_at DESC, id);
CREATE INDEX occurrences_begun ON autonomy.occurrences (account_id, employee_id, began_at) WHERE began_at IS NOT NULL;
CREATE INDEX occurrences_by_mission ON autonomy.occurrences (account_id, mission_id) WHERE mission_id IS NOT NULL;
CREATE INDEX occurrences_by_approval ON autonomy.occurrences (account_id, approval_id) WHERE approval_id IS NOT NULL;
CREATE TRIGGER occurrences_account_fixed BEFORE UPDATE ON autonomy.occurrences FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

-- Who has the work about one subject, for one purpose: one at a time in the whole company, and once for each round of it.
CREATE TABLE autonomy.claims (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 300),
  purpose text NOT NULL CHECK (length(purpose) BETWEEN 1 AND 120),
  round text NOT NULL CHECK (length(round) BETWEEN 1 AND 120),
  occurrence_id uuid NOT NULL,
  responsibility_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  mission_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('held', 'done', 'let_go')),
  claimed_at timestamptz NOT NULL,
  ended_at timestamptz,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, occurrence_id) REFERENCES autonomy.occurrences (account_id, id),
  FOREIGN KEY (account_id, responsibility_id) REFERENCES autonomy.responsibilities (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  CHECK ((state = 'held') = (ended_at IS NULL))
);
CREATE UNIQUE INDEX claims_one_at_work ON autonomy.claims (account_id, subject, purpose) WHERE state = 'held';
CREATE UNIQUE INDEX claims_once_a_round ON autonomy.claims (account_id, subject, purpose, round) WHERE state IN ('held', 'done');
CREATE INDEX claims_by_mission ON autonomy.claims (account_id, mission_id);
CREATE INDEX claims_by_occurrence ON autonomy.claims (account_id, occurrence_id);

-- What was decided about an occurrence, when, by what, and why: one row for each step it took.
CREATE TABLE autonomy.decisions (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL,
  occurrence_id uuid NOT NULL,
  responsibility_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  revision integer NOT NULL,
  from_state text CHECK (length(from_state) <= 20),
  to_state text NOT NULL CHECK (length(to_state) BETWEEN 1 AND 20),
  decision text CHECK (length(decision) <= 30),
  reason_code text CHECK (length(reason_code) BETWEEN 1 AND 60),
  reason text CHECK (length(reason) BETWEEN 1 AND 500),
  -- What it rests on, by name: a policy decision, an approval, a mission, a number that was over its limit.
  evidence jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(evidence) = 'object' AND octet_length(evidence::text) <= 8192),
  by_kind text NOT NULL CHECK (by_kind IN ('system', 'person', 'employee')),
  by_id text CHECK (length(by_id) BETWEEN 1 AND 200),
  at timestamptz NOT NULL,
  FOREIGN KEY (account_id, occurrence_id) REFERENCES autonomy.occurrences (account_id, id),
  FOREIGN KEY (account_id, responsibility_id) REFERENCES autonomy.responsibilities (account_id, id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id)
);
CREATE INDEX decisions_by_occurrence ON autonomy.decisions (account_id, occurrence_id, seq);
CREATE INDEX decisions_by_employee ON autonomy.decisions (account_id, employee_id, seq DESC);

-- The company's emergency stop: while it holds, nobody looks for work or begins any by itself. No row: it does not.
CREATE TABLE autonomy.stops (
  account_id uuid PRIMARY KEY REFERENCES app.accounts (id),
  stopped_at timestamptz,
  stopped_by text CHECK (length(stopped_by) BETWEEN 1 AND 200),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 300),
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK ((stopped_at IS NULL) = (stopped_by IS NULL))
);

-- A decision is kept for at least as long as anybody asks what happened this month.
DO $$
DECLARE
  kept record;
BEGIN
  FOR kept IN SELECT * FROM (VALUES
    ('profile_revisions', true, 'NOT workforce.company_deleting(OLD.account_id)'),
    ('responsibility_revisions', true, 'NOT workforce.company_deleting(OLD.account_id)'),
    ('authorizations', false, 'NOT workforce.company_deleting(OLD.account_id)'),
    ('decisions', true, 'OLD.at > now() - interval ''30 days'' AND NOT workforce.company_deleting(OLD.account_id)')
  ) AS t (place, fixed, unless)
  LOOP
    IF kept.fixed THEN
      EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON autonomy.%I FOR EACH ROW EXECUTE FUNCTION autonomy.never_changes()', kept.place || '_fixed', kept.place);
    END IF;
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON autonomy.%I FOR EACH ROW WHEN (%s) EXECUTE FUNCTION autonomy.never_changes()', kept.place || '_kept', kept.place, kept.unless);
  END LOOP;
END $$;
`;

// WORK AN EMPLOYEE BEGINS BY ITSELF (Orbit Web 0.9.1, ADR 0069): a mission one of its responsibilities began. It is done on
// a copy of its employee's desk and never comes back to it, so it holds nobody: what waits for its owner keeps its employee
// from nothing, and what its employee was given by hand keeps it from nothing either.
//
// - workforce.assignments.apart: such work, a mission's root. What a manager gives of it to its team is ordinary work of the
//   team, and a root a person hands over to somebody else is ordinary work from then on.
// - workforce.missions: a responsibility is where a mission may have come from (`origin_ref`), and the occurrence it was
//   begun for is unique for it (`external_ref`, missions_external_ref): one occurrence begins one mission. `run_ceiling`:
//   how long an attempt of it may take at most.
// - autonomy.authorizations.once: a person's yes to ONE piece of work -- they had a responsibility run once. It stands beside
//   the one the responsibility looks for work by, and lets it look for nothing.
// - autonomy.occurrences: what was put aside because what it was looked at by is no more may be found again.
const SELF_STARTED_WORK = String.raw`
ALTER TABLE workforce.assignments
  ADD COLUMN apart boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT assignment_apart CHECK (NOT apart OR parent_id IS NULL);

ALTER TABLE workforce.missions
  ADD COLUMN run_ceiling jsonb CONSTRAINT mission_run_ceiling CHECK (run_ceiling IS NULL OR (confined IS NULL AND jsonb_typeof(run_ceiling -> 'timeoutMinutes') = 'number')),
  DROP CONSTRAINT missions_origin_kind_check,
  ADD CONSTRAINT missions_origin_kind_check CHECK (origin_kind IN ('person', 'schedule', 'ceo_chat', 'enterprise', 'trigger', 'objective', 'responsibility')),
  ADD CONSTRAINT mission_of_a_responsibility CHECK (origin_kind IS DISTINCT FROM 'responsibility' OR (origin_ref IS NOT NULL AND external_ref IS NOT NULL));

ALTER TABLE records.documents
  DROP CONSTRAINT record_origin,
  ADD CONSTRAINT record_origin CHECK (origin_kind IN ('person', 'schedule', 'ceo_chat', 'enterprise', 'trigger', 'objective', 'responsibility'));

CREATE OR REPLACE FUNCTION workforce.reservation_matches() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  aid uuid;
  acc uuid;
  a_state text;
  a_employee uuid;
  a_free boolean;
  r_employee uuid;
  has_reservation boolean;
  holds boolean;
BEGIN
  IF TG_TABLE_NAME = 'assignments' THEN
    aid := NEW.id; acc := NEW.account_id;
  ELSIF TG_OP = 'DELETE' THEN
    aid := OLD.assignment_id; acc := OLD.account_id;
  ELSE
    aid := NEW.assignment_id; acc := NEW.account_id;
  END IF;
  SELECT state, employee_id, let_go OR apart INTO a_state, a_employee, a_free FROM workforce.assignments WHERE account_id = acc AND id = aid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT employee_id INTO r_employee FROM workforce.reservations WHERE account_id = acc AND assignment_id = aid;
  has_reservation := FOUND;
  holds := workforce.holds_employee(a_state) AND NOT a_free;
  IF holds AND (NOT has_reservation OR r_employee <> a_employee) THEN
    RAISE EXCEPTION 'assignment % is % without the reservation of its employee', aid, a_state USING ERRCODE = 'P0001';
  END IF;
  IF NOT holds AND has_reservation THEN
    RAISE EXCEPTION 'assignment % is % and still holds a reservation', aid, a_state USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER assignment_reservation ON workforce.assignments;
CREATE CONSTRAINT TRIGGER assignment_reservation AFTER INSERT OR UPDATE OF state, employee_id, let_go, apart ON workforce.assignments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION workforce.reservation_matches();

ALTER TABLE autonomy.authorizations ADD COLUMN once boolean NOT NULL DEFAULT false;
DROP INDEX autonomy.authorizations_one_in_force;
CREATE UNIQUE INDEX authorizations_one_in_force ON autonomy.authorizations (account_id, responsibility_id) WHERE ended_at IS NULL AND NOT once;

-- Why a person gave it to somebody else, in their words.
ALTER TABLE autonomy.responsibility_revisions ADD COLUMN reason text NOT NULL DEFAULT '' CONSTRAINT responsibility_revision_reason CHECK (char_length(reason) <= 300);

ALTER TABLE autonomy.occurrences DROP CONSTRAINT occurrence_once;
CREATE UNIQUE INDEX occurrence_once ON autonomy.occurrences (account_id, responsibility_id, subject, round) WHERE state <> 'SUPERSEDED';
`;

// WHAT MAKES A RESPONSIBILITY LOOK (Orbit Web 0.9.1, ADR 0069): one sweep looks at what is due, and nothing else is ever
// looked at. What has to happen first wakes what listens to it; what comes by the hour has its next time; what has to become
// true is looked at again and again.
//
// - autonomy.responsibilities: what it listens to (`listens`), how often it was woken (`wakes`: whatever came while somebody
//   was looking is looked at next), before when nobody looks whatever comes (`not_before`: its employee rests, it is paused
//   until then), and from when on its times count (`since`).
// - autonomy.source_reads: how far each of its sources was read, and how that is going. A source that cannot be read is no
//   source with nothing in it.
// - autonomy.occurrences: what is called by a name made of nothing but ids (`reference`); what was gathered for a piece of
//   work that is about several things (`items`); and how often it failed since it last went well (`failures`).
// - workforce.events: what happened in Orbit Web itself, found by when it did.
const AUTONOMY_LOOKS = String.raw`
ALTER TABLE autonomy.responsibilities
  ADD COLUMN listens text[] NOT NULL DEFAULT '{}' CONSTRAINT responsibility_listens CHECK (cardinality(listens) <= 40),
  ADD COLUMN wakes bigint NOT NULL DEFAULT 0 CONSTRAINT responsibility_wakes CHECK (wakes >= 0),
  ADD COLUMN not_before timestamptz CONSTRAINT responsibility_not_before CHECK (not_before IS NULL OR next_look_at >= not_before),
  ADD COLUMN since timestamptz;
CREATE INDEX responsibilities_listening ON autonomy.responsibilities (account_id) WHERE listens <> '{}' AND state IN ('enabled', 'paused');

CREATE TABLE autonomy.source_reads (
  account_id uuid NOT NULL,
  responsibility_id uuid NOT NULL,
  -- Which of what it watches: event_source:<its id>, today, orbit.
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 80),
  -- It watches from here on, and everything up to there was read: by when things were written down, whatever the clock says
  -- that tells what is due.
  read_from timestamptz NOT NULL,
  read_until timestamptz NOT NULL,
  -- Whether there was more than one look takes: then the next goes on exactly there.
  cut boolean NOT NULL DEFAULT false,
  -- When it was last read.
  read_at timestamptz,
  failing_since timestamptz,
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  words text CHECK (length(words) BETWEEN 1 AND 300),
  retry_at timestamptz,
  -- Since when a count of Orbit Web's own is over its number (null: it is not).
  true_since timestamptz,
  PRIMARY KEY (account_id, responsibility_id, source),
  FOREIGN KEY (account_id, responsibility_id) REFERENCES autonomy.responsibilities (account_id, id),
  CONSTRAINT source_read_goes_on CHECK (read_until >= read_from),
  CONSTRAINT source_read_failing CHECK ((failing_since IS NULL) = (failures = 0) AND (failing_since IS NULL) = (words IS NULL) AND (failing_since IS NOT NULL OR retry_at IS NULL))
);
CREATE TRIGGER source_reads_account_fixed BEFORE UPDATE ON autonomy.source_reads FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

ALTER TABLE autonomy.occurrences
  ADD COLUMN reference text NOT NULL DEFAULT '' CONSTRAINT occurrence_reference CHECK (char_length(reference) <= 200),
  -- What was there when its time came, where it is about several things: those things, how many more there were, and up to
  -- when that was read.
  ADD COLUMN gathered jsonb CONSTRAINT occurrence_gathered CHECK (jsonb_typeof(gathered) = 'object' AND gathered ?& ARRAY['items', 'leftOut', 'until'] AND octet_length(gathered::text) <= 65536),
  ADD COLUMN failures integer NOT NULL DEFAULT 0 CONSTRAINT occurrence_failures CHECK (failures >= 0);

-- What gave way to something newer about the same thing: read over again, it is no news.
CREATE INDEX occurrences_outdone ON autonomy.occurrences (account_id, responsibility_id, subject) WHERE state = 'SUPERSEDED' AND reason_code = 'newer';

-- A company's work that goes on, however much of it has ended.
CREATE INDEX missions_open ON workforce.missions (account_id, id) WHERE state = 'open';

-- What of Orbit Web's own facts somebody may wait for, by when it happened.
CREATE INDEX events_heard ON workforce.events (account_id, occurred_at, seq) WHERE type IN ('MissionCompleted', 'HandoffSubmitted', 'ClarificationRequested', 'ClarificationEscalated', 'AssignmentBlocked', 'ApprovalGranted', 'ObjectiveChanged', 'FactoryRequirementAccepted', 'FactoryVerificationSettled');
`;

// WHERE RESPONSIBILITIES FIND WORK (0.9.1, ADR 0069).
//
// - automation.incoming_events.news, thing, thing_at, area, says: what a provider's event says of one thing of its, in words that
//   are the same for every provider, and where that is. Read from the event's body as it is taken, since the body is not kept.
//   What somebody wrote goes with the event's fields; which thing it was, when, and what happened (one of a few words) stays as
//   long as the event does: that is how long something fails or is open.
// - autonomy.moments: something that happened to one of those things, told exactly, or as between two moments. Two who tell of
//   the same mean one, and it is called by what was told first.
// - autonomy.occurrences.repositories: which of the company's repositories something found is about (none: that is not known).
// - autonomy.source_reads.missing: what of a source could not be read although the rest of it was.
const AUTONOMY_SOURCES = String.raw`
ALTER TABLE automation.incoming_events
  ADD COLUMN news jsonb CONSTRAINT event_news CHECK (jsonb_typeof(news) = 'object' AND octet_length(news::text) <= 65536),
  ADD COLUMN thing text CONSTRAINT event_thing CHECK (length(thing) BETWEEN 1 AND 300),
  ADD COLUMN thing_at timestamptz,
  ADD COLUMN area text CONSTRAINT event_area CHECK (length(area) BETWEEN 1 AND 500),
  ADD COLUMN says text[] CONSTRAINT event_says CHECK (cardinality(says) <= 10),
  ADD CONSTRAINT event_of_a_thing CHECK (CASE WHEN thing IS NULL THEN thing_at IS NULL AND says IS NULL AND news IS NULL AND area IS NULL ELSE thing_at IS NOT NULL AND says IS NOT NULL END);
CREATE INDEX incoming_events_by_thing ON automation.incoming_events (account_id, source_id, thing, thing_at DESC, received_at DESC, id) INCLUDE (says) WHERE thing IS NOT NULL;
CREATE INDEX incoming_events_failed ON automation.incoming_events (account_id, source_id, thing_at) WHERE says @> '{failed}';

CREATE TABLE autonomy.moments (
  account_id uuid NOT NULL REFERENCES app.accounts (id),
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 300),
  -- What happened: reopened, or state:<the state it came to>.
  what text NOT NULL CHECK (length(what) BETWEEN 1 AND 250),
  -- After the one and not later than the other.
  after timestamptz NOT NULL,
  at timestamptz NOT NULL,
  told_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, subject, what, at),
  CONSTRAINT moment_is_between CHECK (after < at)
);
CREATE TRIGGER moments_account_fixed BEFORE UPDATE ON autonomy.moments FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

ALTER TABLE autonomy.occurrences
  ADD COLUMN repositories uuid[] NOT NULL DEFAULT '{}' CONSTRAINT occurrence_repositories CHECK (cardinality(repositories) <= 50);
-- What was found of a person's own list, by what it is there: it is forgotten here when it is forgotten there.
CREATE INDEX occurrences_of_today ON autonomy.occurrences (account_id, entry) WHERE source = 'today';

ALTER TABLE autonomy.source_reads
  ADD COLUMN missing text CONSTRAINT source_read_missing CHECK (length(missing) BETWEEN 1 AND 300);
`;

// 0.9.1, what an employee's AI says that something found is (ADR 0069):
// - autonomy.readings: one question an employee's AI was asked, and what came of it. What is asked -- what the responsibility is
//   for, and the thing as it stands -- has one digest (key), and is asked once: the same again has its answer here. A thing that
//   says something else has another. One of an employee's is asked at a time.
//   Its answer is advice, kept in the shape Orbit Web checked, naming other records only by their ids. What it was written from
//   of its owner's Orbit Today (today) is let go of there and here at once.
// - autonomy.occurrences.reading_id: the one it was looked at by.
// - workforce.conversation_runs.purpose: it runs as the CEO's answers do, with no tool, after all else that waits to start.
const AUTONOMY_READINGS = String.raw`
ALTER TABLE workforce.conversation_runs
  DROP CONSTRAINT conversation_runs_purpose_check,
  ADD CONSTRAINT conversation_runs_purpose_check CHECK (purpose IN ('answer', 'day_plan', 'triage'));
-- How long an employee's AI was asked about things found, on one day.
CREATE INDEX conversation_runs_triage ON workforce.conversation_runs (account_id, employee_id, started_at) WHERE purpose = 'triage';

CREATE TABLE autonomy.readings (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  responsibility_id uuid NOT NULL,
  key text NOT NULL CHECK (key ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK (state IN ('asked', 'read', 'failed', 'let_go')),
  -- The run it is asked in, or was last, and how often it was asked.
  run_id uuid NOT NULL,
  tries integer NOT NULL DEFAULT 1 CHECK (tries >= 1),
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
  with_text boolean NOT NULL DEFAULT false,
  today uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(today) <= 100),
  answer jsonb CHECK (jsonb_typeof(answer) = 'object' AND octet_length(answer::text) <= 32768),
  -- What of its answer was not taken.
  notes text[] NOT NULL DEFAULT '{}' CHECK (cardinality(notes) <= 20),
  failure text CHECK (length(failure) BETWEEN 1 AND 40),
  words text CHECK (length(words) BETWEEN 1 AND 500),
  -- Its AI failed: until then it is asked nothing else either.
  retry_at timestamptz,
  asked_at timestamptz NOT NULL,
  ended_at timestamptz,
  UNIQUE (account_id, id),
  CONSTRAINT reading_once UNIQUE (account_id, employee_id, key),
  CONSTRAINT reading_of_a_run UNIQUE (account_id, run_id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, responsibility_id) REFERENCES autonomy.responsibilities (account_id, id),
  FOREIGN KEY (account_id, run_id) REFERENCES workforce.conversation_runs (account_id, id),
  CONSTRAINT reading_ended CHECK ((state = 'asked') = (ended_at IS NULL)),
  CONSTRAINT reading_said CHECK ((state = 'read') = (answer IS NOT NULL)),
  CONSTRAINT reading_failed CHECK ((state = 'failed') = (failure IS NOT NULL) AND (failure IS NULL) = (words IS NULL) AND (retry_at IS NULL OR state = 'failed'))
);
CREATE UNIQUE INDEX readings_one_at_a_time ON autonomy.readings (account_id, employee_id) WHERE state = 'asked';
CREATE INDEX readings_resting ON autonomy.readings (account_id, employee_id, retry_at) WHERE retry_at IS NOT NULL;
CREATE INDEX readings_of_today ON autonomy.readings USING gin (today) WHERE today <> '{}';
CREATE TRIGGER readings_account_fixed BEFORE UPDATE ON autonomy.readings FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();

ALTER TABLE autonomy.occurrences
  ADD COLUMN reading_id uuid,
  ADD FOREIGN KEY (account_id, reading_id) REFERENCES autonomy.readings (account_id, id);
CREATE INDEX occurrences_by_reading ON autonomy.occurrences (account_id, reading_id) WHERE reading_id IS NOT NULL;
`;

// THE SAME WORK ONCE, AND NO CIRCLES (Orbit Web 0.9.1, ADR 0069).
//
// - A claim is on the one thing its work is about, or on one of several things it was given (`among`). Those are at work for
//   as long as that work is; when it is over nobody can say of each of them what was done with it, so one of several bars no
//   later work on it in the same round.
// - autonomy.outside_writes: what an employee's work set out to write outside that comes back as an event: a pull request
//   from a branch, a state of a work item. It is kept before it is written, so what a provider says of it is known by then.
//   By it an employee's own doing is told from what others did: it starts nothing of its own again, and what it starts of
//   somebody else's is one step further from anything a person did.
// - What was begun is found by what it came of, and what a person is asked about one thing by that thing.
const AUTONOMY_DUPLICATES = String.raw`
ALTER TABLE autonomy.claims ADD COLUMN among boolean NOT NULL DEFAULT false;
DROP INDEX autonomy.claims_once_a_round;
CREATE UNIQUE INDEX claims_once_a_round ON autonomy.claims (account_id, subject, purpose, round) WHERE state IN ('held', 'done') AND NOT among;
CREATE INDEX claims_of_a_thing ON autonomy.claims (account_id, subject, purpose, claimed_at DESC);

CREATE INDEX occurrences_came_of ON autonomy.occurrences (account_id, correlation_id, began_at) WHERE began_at IS NOT NULL;
CREATE INDEX occurrences_asked_about ON autonomy.occurrences (account_id, subject) WHERE approval_id IS NOT NULL AND settled_at IS NULL;

CREATE TABLE autonomy.outside_writes (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  mission_id uuid NOT NULL,
  what text NOT NULL CHECK (what IN ('pull_request', 'state')),
  -- Of a pull request: the company's repository, the branch it is made from, and its number once it has one.
  repository_id uuid,
  branch text CHECK (length(branch) BETWEEN 1 AND 255),
  number bigint CHECK (number >= 1),
  -- Of a state: the thing, as its events call it, and the state's name.
  thing text CHECK (length(thing) BETWEEN 1 AND 300),
  state text CHECK (length(state) BETWEEN 1 AND 200),
  at timestamptz NOT NULL,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, repository_id) REFERENCES workforce.repository_catalog (account_id, id),
  CONSTRAINT outside_write_of CHECK (CASE what WHEN 'pull_request' THEN repository_id IS NOT NULL AND branch IS NOT NULL AND thing IS NULL AND state IS NULL ELSE thing IS NOT NULL AND state IS NOT NULL AND repository_id IS NULL AND branch IS NULL AND number IS NULL END)
);
CREATE INDEX outside_writes_pulls ON autonomy.outside_writes (account_id, repository_id, at DESC) WHERE what = 'pull_request';
CREATE INDEX outside_writes_states ON autonomy.outside_writes (account_id, thing, at DESC) WHERE what = 'state';
CREATE INDEX outside_writes_by_mission ON autonomy.outside_writes (account_id, mission_id);
CREATE TRIGGER outside_writes_account_fixed BEFORE UPDATE ON autonomy.outside_writes FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// WHAT GOES FIRST (0.9.1, ADR 0069). What a person said of one thing an employee found: its place among the others, and that
// it is put off -- until then, or until they say otherwise. And what is critical: everything of a mission that is, and what an
// employee's AI is asked about something that is, comes before all that does not run yet (a class of its own in admission).
const AUTONOMY_PRECEDENCE = String.raw`
ALTER TABLE autonomy.occurrences
  ADD COLUMN priority integer CONSTRAINT occurrence_priority CHECK (priority BETWEEN 0 AND 9),
  ADD COLUMN put_off_at timestamptz,
  ADD COLUMN put_off_until timestamptz,
  ADD CONSTRAINT occurrence_put_off CHECK (put_off_until IS NULL OR put_off_at IS NOT NULL);

ALTER TABLE workforce.missions
  ADD COLUMN critical boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT mission_critical CHECK (NOT critical OR origin_kind IS NOT DISTINCT FROM 'responsibility');
ALTER TABLE workforce.conversation_runs ADD COLUMN critical boolean NOT NULL DEFAULT false;
ALTER TABLE workforce.runs
  DROP CONSTRAINT runs_scheduling_class_check,
  ADD CONSTRAINT runs_scheduling_class_check CHECK (scheduling_class IN ('SECURITY_RECOVERY', 'CRITICAL_INCIDENT', 'REVIEW', 'REVISION_UNBLOCK', 'FINALIZATION_PUBLICATION', 'EXISTING_WORK_CONTINUATION', 'NEW_WORK', 'BACKGROUND'));
`;

// THE YES A RUN IS HELD TO (Orbit Web 0.9.1, ADR 0069): an attempt at work an employee began by itself -- whoever in the
// company works at it -- and the question one's AI is asked about what was found are bound to the person's yes they run
// under. What that yes says is asked each time such a run asks for anything, so one that was taken back reaches what goes on
// already. A run of work that somebody gave is bound to none.
const AUTONOMY_AUTHORITY = String.raw`
ALTER TABLE governance.run_bindings
  ADD COLUMN authorization_id uuid,
  ADD CONSTRAINT run_binding_of_own_work CHECK (authorization_id IS NULL OR kind IN ('assignment', 'executive')),
  ADD FOREIGN KEY (account_id, authorization_id) REFERENCES autonomy.authorizations (account_id, id);
CREATE INDEX run_bindings_of_own_work ON governance.run_bindings (account_id, authorization_id) WHERE authorization_id IS NOT NULL;
`;

// WHAT OWN WORK LEAVES OTHERS (Orbit Web 0.9.1, ADR 0069): what a company keeps for people, for reviews and for its Software
// Factory, and how much of its employees' own work there may be at once and in a day; what an AI provider said of its limit,
// beside the connection it said it of; and what an AI CLI reported of a run without tools, as it is kept of an attempt.
//
// What own work holds and what it used is kept nowhere: it is read from its runs. So nothing is given back either, when one
// ends, is cut off, or what it may use is changed.
const AUTONOMY_SHARES = String.raw`
-- No row: what is usual holds.
CREATE TABLE autonomy.company_settings (
  account_id uuid PRIMARY KEY REFERENCES app.accounts (id),
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object' AND octet_length(settings::text) <= 65536),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at timestamptz NOT NULL,
  updated_by text NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 200)
);

-- Its provider said that there is no more: when it said so, until when, and how often in a row (a run begun since that ends
-- well starts the count again).
ALTER TABLE app.ai_connections
  ADD COLUMN limited_since timestamptz,
  ADD COLUMN limited_until timestamptz,
  ADD COLUMN limit_hits integer NOT NULL DEFAULT 0 CHECK (limit_hits >= 0),
  ADD CONSTRAINT connection_limited CHECK ((limited_since IS NULL) = (limited_until IS NULL) AND (limited_until IS NULL OR limit_hits > 0));

ALTER TABLE workforce.conversation_runs ADD COLUMN model_usage jsonb;
CREATE INDEX conversation_runs_held ON workforce.conversation_runs (account_id) WHERE reserved_at IS NOT NULL AND released_at IS NULL;

CREATE INDEX missions_of_own_work ON workforce.missions (account_id, updated_at) WHERE origin_kind = 'responsibility';
CREATE INDEX occurrences_begun_lately ON autonomy.occurrences (account_id, began_at) WHERE began_at IS NOT NULL;
`;

// 0.9.1 (ADR 0069), technical work: what goes wrong in a check is one thing for as long as it goes wrong in the same way, and
// nobody mends it for ever.
const TECHNICAL_WORK = String.raw`
-- What went wrong in a run that failed, as it was read where it ran: {mark, words}, the mark being the same for two that failed
-- in the same way (null: nobody has read it).
ALTER TABLE factory.check_runs ADD COLUMN failure jsonb CHECK (failure IS NULL OR (outcome = 'failed' AND jsonb_typeof(failure) = 'object' AND octet_length(failure::text) <= 4096));
-- What was drafted from the result of a mission is found by that mission.
CREATE INDEX requirement_revisions_by_source ON factory.requirement_revisions USING GIN (source_mission_ids);
`;

// WHAT SOMEBODY SAID AN EMPLOYEE IS TO LOOK AFTER (Orbit Web 0.9.1, ADR 0069):
// - autonomy.drafts: what a person said, in order, about one responsibility -- a new one, or one that is there -- and what its
//   employee's AI last made of it, in the shape it was asked for. What of that is taken is worked out whenever it is read, so
//   nothing here is a responsibility, and nothing here may do anything. One of an employee's is read at a time.
// - workforce.conversation_runs.purpose: reading what a person wrote is no work of the employee's whose AI reads it. It is not
//   the one thing they are at, so it stands beside that.
const AUTONOMY_DRAFTS = String.raw`
ALTER TABLE workforce.conversation_runs
  DROP CONSTRAINT conversation_runs_purpose_check,
  ADD CONSTRAINT conversation_runs_purpose_check CHECK (purpose IN ('answer', 'day_plan', 'triage', 'draft'));
DROP INDEX workforce.one_live_conversation_run;
CREATE UNIQUE INDEX one_live_conversation_run ON workforce.conversation_runs (account_id, employee_id) WHERE state IN ('starting', 'running') AND purpose <> 'draft';

CREATE TABLE autonomy.drafts (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  -- What it is to change (null: it is a new one).
  responsibility_id uuid,
  state text NOT NULL CHECK (state IN ('asked', 'ready', 'failed', 'stopped')),
  -- The run it is read in, or was last.
  run_id uuid NOT NULL,
  -- [{words, repositories, at}], the first first.
  said jsonb NOT NULL CHECK (jsonb_typeof(said) = 'array' AND jsonb_array_length(said) BETWEEN 1 AND 10 AND octet_length(said::text) <= 262144),
  -- What its AI made of it the last time it could, and which model that was: what was said since may have come to nothing.
  answer jsonb CHECK (jsonb_typeof(answer) = 'object' AND octet_length(answer::text) <= 131072),
  model text CHECK (length(model) BETWEEN 1 AND 200),
  -- {the key of a question: what is meant, or null where it is left out}.
  settled jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settled) = 'object' AND octet_length(settled::text) <= 65536),
  failure text CHECK (length(failure) BETWEEN 1 AND 40),
  words text CHECK (length(words) BETWEEN 1 AND 500),
  asked_at timestamptz NOT NULL,
  ended_at timestamptz,
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 200),
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  CONSTRAINT draft_of_a_run UNIQUE (account_id, run_id),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, responsibility_id) REFERENCES autonomy.responsibilities (account_id, id),
  FOREIGN KEY (account_id, run_id) REFERENCES workforce.conversation_runs (account_id, id),
  CONSTRAINT draft_ended CHECK ((state = 'asked') = (ended_at IS NULL)),
  CONSTRAINT draft_read CHECK ((answer IS NULL) = (model IS NULL) AND (state <> 'ready' OR answer IS NOT NULL)),
  CONSTRAINT draft_failed CHECK ((state = 'failed') = (failure IS NOT NULL) AND (failure IS NULL) = (words IS NULL))
);
CREATE UNIQUE INDEX drafts_one_at_a_time ON autonomy.drafts (account_id, employee_id) WHERE state = 'asked';
CREATE INDEX drafts_by_employee ON autonomy.drafts (account_id, employee_id, updated_at DESC);
CREATE INDEX drafts_by_responsibility ON autonomy.drafts (account_id, responsibility_id) WHERE responsibility_id IS NOT NULL;
CREATE TRIGGER drafts_account_fixed BEFORE UPDATE ON autonomy.drafts FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// WHETHER WHAT OWN WORK CAME TO IS WHAT WAS ASKED FOR (Orbit Web 0.9.1, ADR 0069):
// - workforce.missions.shows: what its employee has to show with each result, as its responsibility said when it began
//   (contracts/verification.ts; null: nobody looks at it before its owner does). And a mission may be a colleague's check of
//   another one's result (`check`): that mission is its origin_ref, and the look it is for its external_ref.
// - workforce.handoffs.answers: what was said of each criterion with a hand-in, and what its employee does not know.
// - workforce.run_commands.tells: whether how a command line ended says how everything in it did.
// - autonomy.outside_writes: of a change that was proposed, the commit it is and the files it touches. What a provider runs on
//   it is asked for by exactly that commit.
// - autonomy.verifications: one look at one hand-in, from when that was handed in until it came to something. Nothing in it
//   accepts anything: a result is its owner's to accept whatever stands here.
const CHECKED_RESULTS = String.raw`
ALTER TABLE workforce.missions
  ADD COLUMN shows text[] CONSTRAINT mission_shows CHECK (shows IS NULL OR (origin_kind IS NOT DISTINCT FROM 'responsibility' AND shows <@ ARRAY['deliverables', 'criteria', 'sources', 'limits', 'revision', 'commands', 'checks'])),
  DROP CONSTRAINT missions_origin_kind_check,
  ADD CONSTRAINT missions_origin_kind_check CHECK (origin_kind IN ('person', 'schedule', 'ceo_chat', 'enterprise', 'trigger', 'objective', 'responsibility', 'check')),
  ADD CONSTRAINT mission_of_a_check CHECK (origin_kind IS DISTINCT FROM 'check' OR (origin_ref IS NOT NULL AND external_ref IS NOT NULL)),
  DROP CONSTRAINT mission_critical,
  ADD CONSTRAINT mission_critical CHECK (NOT critical OR COALESCE(origin_kind IN ('responsibility', 'check'), false));
-- Every check of one mission's results, whether it goes on or not; and the missions whose results have something to show yet.
CREATE INDEX missions_checking ON workforce.missions (account_id, origin_ref) WHERE origin_kind = 'check';
CREATE INDEX missions_to_show ON workforce.missions (account_id, id) WHERE shows IS NOT NULL AND state = 'open';

ALTER TABLE workforce.handoffs ADD COLUMN answers jsonb CONSTRAINT handoff_answers CHECK (answers IS NULL OR (jsonb_typeof(answers) = 'object' AND octet_length(answers::text) <= 524288));
CREATE OR REPLACE FUNCTION workforce.handoff_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.assignment_id <> OLD.assignment_id OR NEW.revision <> OLD.revision OR NEW.digest <> OLD.digest OR NEW.summary <> OLD.summary OR NEW.claims <> OLD.claims
     OR NEW.missing <> OLD.missing OR NEW.run_id IS DISTINCT FROM OLD.run_id OR NEW.submission_key <> OLD.submission_key OR NEW.submitted_by <> OLD.submitted_by OR NEW.submitted_at <> OLD.submitted_at
     OR NEW.answers IS DISTINCT FROM OLD.answers THEN
    RAISE EXCEPTION 'hand-in % is kept as it was handed in', OLD.id USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status <> OLD.status AND OLD.status <> 'submitted' THEN
    RAISE EXCEPTION 'hand-in % was reviewed: its status stays %', OLD.id, OLD.status USING ERRCODE = 'P0001';
  END IF;
  IF NEW.review IS DISTINCT FROM OLD.review AND OLD.review IS NOT NULL THEN
    RAISE EXCEPTION 'hand-in % keeps the review it was given', OLD.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

-- What its exit code tells: how everything in it ended, how what it ran last did, or nothing (null: it was run before 0.9.1).
ALTER TABLE workforce.run_commands ADD COLUMN tells text CHECK (tells IN ('all', 'last', 'nothing'));
-- What one attempt read from a database.
CREATE INDEX db_intelligence_query_receipts_by_run ON db_intelligence.query_receipts (account_id, run_id) WHERE run_id IS NOT NULL;

-- Of a pull request: the commit it proposes, the files that touches, and how often its mission had handed in by then.
ALTER TABLE autonomy.outside_writes
  ADD COLUMN head_commit text CHECK (head_commit ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  ADD COLUMN files text[] CHECK (cardinality(files) <= 200),
  ADD COLUMN handed_in integer NOT NULL DEFAULT 0 CHECK (handed_in >= 0),
  ADD CONSTRAINT outside_write_change CHECK (what = 'pull_request' OR (head_commit IS NULL AND files IS NULL));

CREATE TABLE autonomy.verifications (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  occurrence_id uuid NOT NULL,
  responsibility_id uuid NOT NULL,
  -- The revision of its responsibility the work was begun under.
  revision integer NOT NULL,
  employee_id uuid NOT NULL,
  mission_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  handoff_id uuid NOT NULL,
  handoff_revision integer NOT NULL CHECK (handoff_revision >= 1),
  state text NOT NULL CHECK (state IN ('looking', 'with_colleague', 'settled', 'let_go')),
  outcome text CHECK (outcome IN ('PASSED', 'FAILED', 'PARTIAL', 'BLOCKED', 'INSUFFICIENT_EVIDENCE')),
  -- What was found, one of each kind, and of everything it names as showing something whether that is there.
  evidence jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(evidence) = 'array' AND octet_length(evidence::text) <= 1048576),
  shown jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(shown) = 'object' AND octet_length(shown::text) <= 524288),
  -- Everything that is wrong with it, in one name: the same again is the same.
  failing text CHECK (length(failing) BETWEEN 1 AND 64),
  -- The colleague who checks it, their work on it, and what they say.
  reviewer_id uuid,
  check_mission_id uuid,
  verdict jsonb CHECK (jsonb_typeof(verdict) = 'object' AND octet_length(verdict::text) <= 262144),
  -- What followed, why that, and what its employee was asked to mend.
  then_to text CHECK (then_to IN ('owner', 'employee')),
  reason_code text CHECK (length(reason_code) BETWEEN 1 AND 40),
  reason text CHECK (length(reason) BETWEEN 1 AND 500),
  corrections text[] NOT NULL DEFAULT '{}' CHECK (cardinality(corrections) <= 40),
  -- When it is looked at next (null: it is over), who is at it, how often in a row it could not be looked at, and since when it
  -- waits for what somebody else runs or says.
  due_at timestamptz,
  taken_by uuid,
  tries integer NOT NULL DEFAULT 0 CHECK (tries >= 0),
  waits_since timestamptz,
  asked_at timestamptz NOT NULL,
  settled_at timestamptz,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (account_id, id),
  CONSTRAINT verification_of_a_hand_in UNIQUE (account_id, handoff_id),
  FOREIGN KEY (account_id, occurrence_id) REFERENCES autonomy.occurrences (account_id, id),
  FOREIGN KEY (account_id, responsibility_id, revision) REFERENCES autonomy.responsibility_revisions (account_id, responsibility_id, revision),
  FOREIGN KEY (account_id, employee_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, reviewer_id) REFERENCES workforce.employees (account_id, id),
  FOREIGN KEY (account_id, mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, check_mission_id) REFERENCES workforce.missions (account_id, id),
  FOREIGN KEY (account_id, assignment_id) REFERENCES workforce.assignments (account_id, id),
  FOREIGN KEY (account_id, handoff_id) REFERENCES workforce.handoffs (account_id, id),
  CONSTRAINT verification_goes_on CHECK ((state IN ('looking', 'with_colleague')) = (due_at IS NOT NULL) AND (due_at IS NULL) = (settled_at IS NOT NULL)),
  CONSTRAINT verification_settled CHECK ((state = 'settled') = (outcome IS NOT NULL) AND (state = 'settled') = (then_to IS NOT NULL) AND (reason_code IS NULL) = (reason IS NULL) AND (then_to IS NULL OR reason_code IS NOT NULL)),
  CONSTRAINT verification_checked_by CHECK (reviewer_id IS DISTINCT FROM employee_id AND (state <> 'with_colleague' OR (reviewer_id IS NOT NULL AND check_mission_id IS NOT NULL)))
);
CREATE INDEX verifications_due ON autonomy.verifications (due_at) WHERE due_at IS NOT NULL;
CREATE INDEX verifications_by_mission ON autonomy.verifications (account_id, mission_id, handoff_revision DESC);
CREATE INDEX verifications_by_occurrence ON autonomy.verifications (account_id, occurrence_id);
CREATE INDEX verifications_by_check ON autonomy.verifications (account_id, check_mission_id) WHERE check_mission_id IS NOT NULL;
CREATE INDEX verifications_by_responsibility ON autonomy.verifications (account_id, responsibility_id, asked_at DESC);
CREATE TRIGGER verifications_account_fixed BEFORE UPDATE ON autonomy.verifications FOR EACH ROW EXECUTE FUNCTION app.account_never_moves();
`;

// 0.8.0 is Orbit Web's first PostgreSQL release: ONE initial migration (the owner's decision -- no database of an earlier
// build is upgraded; `cli/db.js reset` empties one). Later releases add migrations after it. 0.8.2 and 0.9.0 start from an
// empty database too (their owner's decision): each changed the initial migration, so a database of 0.8.2 or before is
// refused. 0.9.1 starts from a database of 0.9.0's, or an empty one.

// The last migration Orbit Web 0.9.0 shipped.
export const V090 = 31;

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "initial",
    sql: `${INITIAL}
${WORKFORCE}
${EXECUTIVE}`,
  },
  {
    version: 2,
    name: "artifact_provenance",
    sql: ARTIFACT_PROVENANCE,
  },
  {
    version: 3,
    name: "runtime_security",
    sql: RUNTIME_SECURITY,
  },
  {
    version: 4,
    name: "antigravity_runs",
    sql: ANTIGRAVITY_RUNS,
  },
  {
    version: 5,
    name: "operational_office",
    sql: OPERATIONAL_OFFICE,
  },
  {
    version: 6,
    name: "durable_work",
    sql: DURABLE_WORK,
  },
  {
    version: 7,
    name: "mission_origins",
    sql: MISSION_ORIGINS,
  },
  {
    version: 8,
    name: "enterprise_api",
    sql: ENTERPRISE_API,
  },
  {
    version: 9,
    name: "engine_liveness",
    sql: ENGINE_LIVENESS,
  },
  {
    version: 10,
    name: "automation_sources",
    sql: AUTOMATION_SOURCES,
  },
  {
    version: 11,
    name: "automation_rules",
    sql: AUTOMATION_RULES,
  },
  {
    version: 12,
    name: "email_connections",
    sql: EMAIL_CONNECTIONS,
  },
  {
    version: 13,
    name: "email_mailbox_grants",
    sql: EMAIL_MAILBOX_GRANTS,
  },
  {
    version: 14,
    name: "email_outbound",
    sql: EMAIL_OUTBOUND,
  },
  {
    version: 15,
    name: "delivery",
    sql: DELIVERY,
  },
  {
    version: 16,
    name: "intelligence",
    sql: INTELLIGENCE,
  },
  {
    version: 17,
    name: "objectives",
    sql: OBJECTIVES,
  },
  {
    version: 18,
    name: "records",
    sql: RECORDS,
  },
  {
    version: 19,
    name: "employee_repositories",
    sql: EMPLOYEE_REPOSITORIES,
  },
  {
    version: 20,
    name: "software_factory",
    sql: SOFTWARE_FACTORY,
  },
  {
    version: 21,
    name: "software_factory_optional",
    sql: `
-- Software Factory is optional: keep DELETE blocked and system_kind immutable, but allow archiving/restoring
-- the SOFTWARE_FACTORY department row so companies can turn Software Factory off and re-enable it later.
ALTER TABLE workforce.departments
  DROP CONSTRAINT IF EXISTS system_department_never_archived;

CREATE OR REPLACE FUNCTION workforce.system_department_protected() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.system_kind IS NOT NULL THEN
      RAISE EXCEPTION 'built-in department % (%) cannot be deleted', OLD.id, OLD.system_kind USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.system_kind IS DISTINCT FROM OLD.system_kind THEN
    RAISE EXCEPTION 'department % system_kind is immutable', OLD.id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
`,
  },
  {
    version: 22,
    name: "assignment_recovered_from",
    sql: `
-- Preserve the pre-recovery acting state (REVIEWING, ANSWERING, ASSIGNED, RUNNING) when an assignment enters RECOVERING
-- so reconciliation and owner retries restore REVIEWING/ANSWERING instead of collapsing leads into ASSIGNED.
ALTER TABLE workforce.assignments
  ADD COLUMN IF NOT EXISTS recovered_from text;
`,
  },
  {
    version: 23,
    name: "orbit_today",
    sql: ORBIT_TODAY,
  },
  {
    version: 24,
    name: "microsoft_app",
    sql: MICROSOFT_APP,
  },
  {
    version: 25,
    name: "executive_day",
    sql: EXECUTIVE_DAY,
  },
  {
    version: 26,
    name: "pull_reviews",
    sql: PULL_REVIEWS,
  },
  {
    version: 27,
    name: "teams",
    sql: TEAMS,
  },
  {
    version: 28,
    name: "factory_deliveries",
    sql: FACTORY_DELIVERIES,
  },
  {
    version: 29,
    name: "factory_checks",
    sql: FACTORY_CHECKS,
  },
  {
    version: 30,
    name: "audit_together",
    sql: AUDIT_TOGETHER,
  },
  {
    version: 31,
    name: "factory_pauses",
    sql: FACTORY_PAUSES,
  },
  {
    version: 32,
    name: "company_deletion",
    sql: COMPANY_DELETION,
  },
  {
    version: 33,
    name: "employee_autonomy",
    sql: EMPLOYEE_AUTONOMY,
  },
  {
    version: 34,
    name: "self_started_work",
    sql: SELF_STARTED_WORK,
  },
  {
    version: 35,
    name: "autonomy_looks",
    sql: AUTONOMY_LOOKS,
  },
  {
    version: 36,
    name: "autonomy_sources",
    sql: AUTONOMY_SOURCES,
  },
  {
    version: 37,
    name: "autonomy_readings",
    sql: AUTONOMY_READINGS,
  },
  {
    version: 38,
    name: "autonomy_duplicates",
    sql: AUTONOMY_DUPLICATES,
  },
  {
    version: 39,
    name: "autonomy_precedence",
    sql: AUTONOMY_PRECEDENCE,
  },
  {
    version: 40,
    name: "autonomy_authority",
    sql: AUTONOMY_AUTHORITY,
  },
  {
    version: 41,
    name: "autonomy_shares",
    sql: AUTONOMY_SHARES,
  },
  {
    version: 42,
    name: "technical_work",
    sql: TECHNICAL_WORK,
  },
  {
    version: 43,
    name: "autonomy_drafts",
    sql: AUTONOMY_DRAFTS,
  },
  {
    version: 44,
    name: "checked_results",
    sql: CHECKED_RESULTS,
  },
];
