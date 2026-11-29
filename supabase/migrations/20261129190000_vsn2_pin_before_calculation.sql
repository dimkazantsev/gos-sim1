-- PostgreSQL fires same-kind triggers in name order. Pin before the existing
-- trg_vsn_stage_status AFTER UPDATE trigger invokes run_vsn_game.
alter trigger vsn2_pin_stage_version on public.game_stages rename to aa_vsn2_pin_stage_version;
