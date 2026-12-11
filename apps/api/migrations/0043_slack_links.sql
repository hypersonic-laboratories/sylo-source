SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The Slack gateway's links (the Slack agent gateway spec, 2.6): the one way from a Slack identity to a Sylo account. A row is the person's own act: it
-- is written only when the signed-in device confirms the Slack half the edge read from Slack's verified ID token, for the same unused state. One Slack
-- identity maps to exactly one account, and an account links one identity in each workspace. Nothing here is matched by email or name.
CREATE TABLE api.slack_links (
  team_id TEXT NOT NULL CHECK (team_id ~ '^T[A-Z0-9]{2,20}$'),
  slack_user_id TEXT NOT NULL CHECK (slack_user_id ~ '^[UW][A-Z0-9]{2,20}$'),
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  slack_name TEXT NOT NULL CHECK (char_length(slack_name) BETWEEN 1 AND 80),
  linked_at BIGINT NOT NULL CHECK (linked_at >= 0),
  PRIMARY KEY (team_id, slack_user_id),
  UNIQUE (team_id, user_id)
);
CREATE INDEX slack_links_user ON api.slack_links (user_id);

-- A link's single-use states, by their SHA-256, each good for ten minutes and bound to the account whose device asked for it. The Slack half is
-- set once, by the edge; the confirm takes the row (a delete), so a state links once.
CREATE TABLE api.slack_link_states (
  state_hash TEXT PRIMARY KEY CHECK (char_length(state_hash) = 43),
  user_id TEXT NOT NULL REFERENCES api.users (id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL CHECK (expires_at >= 0),
  -- The one-time code the device shows (only there): its hash, how many wrong tries it has had (five burn the state) and whether it was typed right.
  -- The Slack half is stored only for a verified state, so a link forwarded to someone else cannot attach their Slack identity to this account.
  code_hash TEXT NOT NULL CHECK (char_length(code_hash) = 43),
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  team_id TEXT CHECK (team_id ~ '^T[A-Z0-9]{2,20}$'),
  slack_user_id TEXT CHECK (slack_user_id ~ '^[UW][A-Z0-9]{2,20}$'),
  slack_name TEXT CHECK (char_length(slack_name) BETWEEN 1 AND 80),
  team_name TEXT CHECK (char_length(team_name) <= 200),
  CHECK ((team_id IS NULL) = (slack_user_id IS NULL) AND (team_id IS NULL) = (slack_name IS NULL) AND (team_id IS NULL) = (team_name IS NULL))
);
CREATE INDEX slack_link_states_expires ON api.slack_link_states (expires_at);
CREATE INDEX slack_link_states_user ON api.slack_link_states (user_id);
