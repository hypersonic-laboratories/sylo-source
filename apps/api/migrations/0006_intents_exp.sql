-- sylo:no-transaction
SET lock_timeout = '2s';
SET statement_timeout = '5min';

-- The hourly sweep finds intents a day past their `exp` by this, rather than reading the whole table. Built without blocking writes; a build cut
-- short leaves an invalid index that stops the next deploy until it's dropped, hence more time than a table change gets.
CREATE INDEX CONCURRENTLY IF NOT EXISTS intents_exp ON api.intents (exp);
