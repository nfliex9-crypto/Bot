-- Isolated MetaQuotes research. No authorization or order changes.
CREATE TABLE IF NOT EXISTS sentinel_stream.meta_m1_cycles (LIKE sentinel_stream.m1_cycles INCLUDING ALL);
CREATE TABLE IF NOT EXISTS sentinel_stream.meta_m1_state (LIKE sentinel_stream.m1_state INCLUDING ALL);
CREATE TABLE IF NOT EXISTS sentinel_stream.meta_m1_observations (LIKE sentinel_stream.m1_observations INCLUDING ALL);
CREATE TABLE IF NOT EXISTS sentinel_stream.meta_m5_parity (LIKE sentinel_stream.m5_parity INCLUDING ALL);
CREATE TABLE IF NOT EXISTS sentinel_stream.meta_forecasts (LIKE sentinel_stream.lab_forecasts INCLUDING ALL);
REVOKE ALL ON sentinel_stream.meta_m1_cycles,sentinel_stream.meta_m1_state,sentinel_stream.meta_m1_observations,sentinel_stream.meta_m5_parity,sentinel_stream.meta_forecasts FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON sentinel_stream.meta_m1_cycles,sentinel_stream.meta_m1_state,sentinel_stream.meta_m1_observations,sentinel_stream.meta_m5_parity,sentinel_stream.meta_forecasts TO sentinel_stream_worker;
