SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The Slack gateway's installs (the Slack agent gateway spec, 2.2): one row per workspace that added the Sylo app, keyed by the workspace's own id.
-- `bot_token_ct` is the bot token sealed by the edge with AES-GCM under an edge-only key, the team id as associated data, so this table holds no
-- usable token and a row copied under another team id does not open. An install belongs to no Sylo account. Both tables are new and empty.
CREATE TABLE api.slack_installs (
  team_id TEXT PRIMARY KEY CHECK (team_id ~ '^T[A-Z0-9]{2,20}$'),
  team_name TEXT NOT NULL CHECK (char_length(team_name) <= 200),
  app_id TEXT NOT NULL CHECK (app_id ~ '^A[A-Z0-9]{2,20}$'),
  bot_user_id TEXT NOT NULL CHECK (bot_user_id ~ '^[UW][A-Z0-9]{2,20}$'),
  bot_token_ct TEXT NOT NULL CHECK (char_length(bot_token_ct) BETWEEN 40 AND 2048),
  scopes TEXT[] NOT NULL CHECK (cardinality(scopes) <= 64),
  installed_at BIGINT NOT NULL CHECK (installed_at >= 0)
);

-- The install flow's single-use states, by their SHA-256, each good for ten minutes: taking one deletes it, so a state works once. The sweep drops the
-- ones nobody came back with.
CREATE TABLE api.slack_install_states (
  state_hash TEXT PRIMARY KEY CHECK (char_length(state_hash) = 43),
  expires_at BIGINT NOT NULL CHECK (expires_at >= 0)
);
CREATE INDEX slack_install_states_expires ON api.slack_install_states (expires_at);
