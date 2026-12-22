CREATE TABLE mcp_grants (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope = 'scoresheets:read'),
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  code_fingerprint TEXT UNIQUE,
  code_expires_at INTEGER NOT NULL,
  access_fingerprint TEXT UNIQUE,
  access_expires_at INTEGER,
  refresh_fingerprint TEXT UNIQUE,
  refresh_expires_at INTEGER NOT NULL
);

CREATE INDEX mcp_grants_by_user ON mcp_grants(user_id);
CREATE INDEX mcp_grants_by_expiry ON mcp_grants(refresh_expires_at);

-- Replacing a login code invalidates every outstanding MCP connection and
-- authorization code in the same transaction as the credential change.
CREATE TRIGGER revoke_mcp_on_code_rotation
AFTER UPDATE OF code_fingerprint ON users
WHEN OLD.code_fingerprint IS NOT NEW.code_fingerprint
BEGIN
  DELETE FROM mcp_grants WHERE user_id = NEW.id;
END;
