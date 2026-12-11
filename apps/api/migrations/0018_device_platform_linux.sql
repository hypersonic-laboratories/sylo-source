SET lock_timeout = '2s';
SET statement_timeout = '1min';

-- The desktop app on Linux registers as `linux` (docs/specs/backend-api/v1.md, rule 24), as the one on Windows or macOS registers as its system.
ALTER TABLE api.devices DROP CONSTRAINT devices_platform_check;
ALTER TABLE api.devices
  ADD CONSTRAINT devices_platform_check CHECK (platform IN ('ios', 'android', 'windows', 'macos', 'linux', 'web', 'terminal'));
