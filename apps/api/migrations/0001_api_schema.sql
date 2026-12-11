SET lock_timeout = '2s';
SET statement_timeout = '1min';

COMMENT ON SCHEMA api IS 'The backend: accounts, devices and sealed records. What a person writes is stored only as ciphertext.';
