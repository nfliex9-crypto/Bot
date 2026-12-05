CREATE TABLE IF NOT EXISTS sentinel_stream.meta_lab_cycles (LIKE sentinel_stream.lab_cycles INCLUDING ALL);
CREATE TABLE IF NOT EXISTS sentinel_stream.meta_lab_trials (LIKE sentinel_stream.lab_trials INCLUDING ALL);
CREATE TABLE IF NOT EXISTS sentinel_stream.meta_lab_summary (LIKE sentinel_stream.lab_summary INCLUDING ALL);
CREATE TABLE IF NOT EXISTS sentinel_stream.meta_external_context (LIKE sentinel_stream.external_context INCLUDING ALL);
GRANT SELECT,INSERT,UPDATE,DELETE ON sentinel_stream.meta_lab_cycles,sentinel_stream.meta_lab_trials,sentinel_stream.meta_lab_summary,sentinel_stream.meta_external_context TO sentinel_stream_worker;
