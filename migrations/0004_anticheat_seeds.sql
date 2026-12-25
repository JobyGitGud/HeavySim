ALTER TABLE run_sessions ADD COLUMN run_seed INTEGER;
ALTER TABLE run_sessions ADD COLUMN sim_version TEXT;
ALTER TABLE run_sessions ADD COLUMN map_version TEXT;

ALTER TABLE runs ADD COLUMN run_seed INTEGER;
ALTER TABLE runs ADD COLUMN sim_version TEXT;
ALTER TABLE runs ADD COLUMN map_version TEXT;
ALTER TABLE runs ADD COLUMN anticheat_signals_json TEXT;
