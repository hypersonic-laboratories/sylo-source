SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Buying Plus or Pro in the iPhone app through Apple (docs/specs/backend-api/v1.md, the billing routes). The plan itself stays `api.users.plan`,
-- which one function writes, from Stripe's and Apple's own answers and never from a message.

-- Each account's app account token: the UUID the iPhone app hands StoreKit with a purchase, so Apple's signed transaction names the account it was
-- bought from. A check on the first binding, never the binding. Made once, by POST /billing/apple/begin or GET /billing, whichever asks first.
CREATE TABLE api.apple_accounts (
  user_id TEXT PRIMARY KEY REFERENCES api.users (id),
  app_account_token UUID NOT NULL UNIQUE,
  created BIGINT NOT NULL CHECK (created >= 0)
);

-- An Apple subscription, bound to one account by the first verified transaction it posted, and Apple's last answer about it. Content-free beside
-- Apple's id for the subscription: no price, currency, storefront, Apple account, transaction other than the original, or signed data.
CREATE TABLE api.apple_subscriptions (
  original_transaction_id TEXT PRIMARY KEY CHECK (original_transaction_id ~ '^[0-9]{1,64}$'),
  user_id TEXT NOT NULL REFERENCES api.users (id),
  environment TEXT NOT NULL CHECK (environment IN ('Production', 'Sandbox')),
  bound_at BIGINT NOT NULL CHECK (bound_at >= 0),
  state TEXT NOT NULL CHECK (state IN ('active', 'grace', 'retry', 'expired', 'revoked', 'unknown')),
  product TEXT CHECK (product IN ('plus', 'pro')),
  period_end BIGINT CHECK (period_end >= 0),
  grace_end BIGINT CHECK (grace_end >= 0),
  renews BOOLEAN NOT NULL,
  renews_to TEXT CHECK (renews_to IN ('plus', 'pro')),
  synced_at BIGINT NOT NULL CHECK (synced_at >= bound_at),
  reconciled_at BIGINT CHECK (reconciled_at >= 0),
  failing_since BIGINT CHECK (failing_since >= 0)
);
-- The tables are new and empty, so the indexes need no concurrent build.
CREATE INDEX apple_subscriptions_user ON api.apple_subscriptions (user_id);

-- Apple's notifications taken, by Apple's id, so a redelivery is answered and not applied twice. A row exists only if the transaction that applied it
-- committed. The core's sweep forgets them after 30 days.
CREATE TABLE api.apple_notifications (
  id UUID PRIMARY KEY,
  type TEXT NOT NULL CHECK (type ~ '^[A-Z_]{1,40}$'),
  received_at BIGINT NOT NULL CHECK (received_at >= 0)
);
CREATE INDEX apple_notifications_received ON api.apple_notifications (received_at);
