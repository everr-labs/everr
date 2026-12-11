-- The SQL API resolves stack frames through app.symbolicate, which reads both
-- tables with the caller's rights.
GRANT SELECT ON app.source_maps TO sql_api_role;
GRANT SELECT ON app.source_map_segments TO sql_api_role;
GRANT SELECT ON app.symbolicate TO sql_api_role;
