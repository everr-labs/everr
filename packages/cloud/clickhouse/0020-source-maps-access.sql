-- The default-deny policies come before the grants, as in
-- 0009-create-sql-api-role.sql: per-org policies OR-combine with them, so
-- sql_api_role sees no source map rows until provisioning adds one.
-- app.symbolicate reads both tables with the caller's rights, so these
-- policies scope it too.
CREATE ROW POLICY IF NOT EXISTS sql_api_default_deny_source_maps
  ON app.source_maps FOR SELECT USING 0 TO sql_api_role;
CREATE ROW POLICY IF NOT EXISTS sql_api_default_deny_source_map_segments
  ON app.source_map_segments FOR SELECT USING 0 TO sql_api_role;

GRANT SELECT ON app.source_maps TO sql_api_role;
GRANT SELECT ON app.source_map_segments TO sql_api_role;
GRANT SELECT ON app.symbolicate TO sql_api_role;

CREATE ROW POLICY OR REPLACE tenant_filter_source_maps
ON app.source_maps
FOR SELECT
USING tenant_id = getSetting('SQL_everr_tenant_id')
TO app_ro;

CREATE ROW POLICY OR REPLACE tenant_filter_source_map_segments
ON app.source_map_segments
FOR SELECT
USING tenant_id = getSetting('SQL_everr_tenant_id')
TO app_ro;
