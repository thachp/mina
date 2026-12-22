-- Permit existing refresh-capable MCP public clients to REQUEST offline_access.
-- No existing consent, account, resource links, or token is changed. The OAuth
-- authorization flow must obtain fresh user consent before issuing refresh tokens.
UPDATE "oauthClient"
SET "scopes" = '["mcp:access","offline_access"]'
WHERE "scopes" = '["mcp:access"]'
  AND "tokenEndpointAuthMethod" = 'none'
  AND ("disabled" IS NULL OR "disabled" = 0)
  AND EXISTS (SELECT 1 FROM json_each("oauthClient"."grantTypes") WHERE value = 'authorization_code')
  AND EXISTS (SELECT 1 FROM json_each("oauthClient"."grantTypes") WHERE value = 'refresh_token');
