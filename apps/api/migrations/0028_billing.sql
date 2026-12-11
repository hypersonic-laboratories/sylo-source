SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- Paying for Sylo through Stripe (docs/specs/backend-api/v1.md, the billing routes). Content-free beside the Stripe customer's id: no amount history,
-- no card data. The plan itself stays `api.users.plan`, which only `apps/api/src/billing/sync.ts` writes, from Stripe's own state.

-- A user's Stripe customer, ever: made only by the checkout route, from the authenticated session, so an event maps to a user through this table alone.
-- The summary columns are what the Plan screen shows of the subscription Stripe last reported; `first_paid_at` is the first paid invoice, which
-- locks the held code. The open Checkout Session is kept so a second tab is answered the same page instead of a second subscription.
CREATE TABLE api.billing_accounts (
  user_id TEXT PRIMARY KEY REFERENCES api.users (id),
  customer_id TEXT NOT NULL UNIQUE CHECK (customer_id ~ '^cus_[A-Za-z0-9]{1,255}$'),
  created BIGINT NOT NULL CHECK (created >= 0),
  synced_at BIGINT CHECK (synced_at >= 0),
  status TEXT CHECK (status IN ('active', 'past_due')),
  current_period_end BIGINT CHECK (current_period_end >= 0),
  cancel_at_period_end BOOLEAN NOT NULL DEFAULT false,
  first_paid_at BIGINT CHECK (first_paid_at >= 0),
  checkout_session TEXT CHECK (checkout_session ~ '^cs_[A-Za-z0-9_]{1,255}$'),
  checkout_offer TEXT CHECK (checkout_offer IN ('plus_month', 'pro_month')),
  checkout_code TEXT,
  checkout_expires BIGINT CHECK (checkout_expires >= 0)
);

-- The creator code a user holds: typed in the app or seen on a first paid invoice. Once `locked_at` is set (the first paid invoice) it never changes.
CREATE TABLE api.billing_codes (
  user_id TEXT PRIMARY KEY REFERENCES api.users (id),
  code TEXT NOT NULL CHECK (code ~ '^[A-Z0-9]{3,20}$'),
  promotion_code TEXT NOT NULL CHECK (promotion_code ~ '^promo_[A-Za-z0-9]{1,255}$'),
  source TEXT NOT NULL CHECK (source IN ('typed_app', 'checkout')),
  added_at BIGINT NOT NULL CHECK (added_at >= 0),
  locked_at BIGINT CHECK (locked_at >= added_at)
);

-- The Stripe events applied, so a redelivery is answered and not applied twice. A row exists only if the transaction that applied it committed.
CREATE TABLE api.stripe_events (
  id TEXT PRIMARY KEY CHECK (id ~ '^evt_[A-Za-z0-9]{1,255}$'),
  type TEXT NOT NULL CHECK (char_length(type) BETWEEN 1 AND 100),
  received_at BIGINT NOT NULL CHECK (received_at >= 0)
);

-- The sweep forgets events by age. The table is new and empty, so the index needs no concurrent build.
CREATE INDEX stripe_events_received ON api.stripe_events (received_at);
