CREATE TABLE profile_mcp_read_access (
  child_id TEXT NOT NULL REFERENCES child(id),
  actor_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES "oauthClient"("clientId") ON DELETE CASCADE,
  PRIMARY KEY(child_id,actor_id,client_id)
);
