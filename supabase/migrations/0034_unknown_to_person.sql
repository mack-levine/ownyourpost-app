-- Migration 0034 (2026-11-29): a post that may be up on a platform SentStamp cannot search goes to a person.
--
-- TikTok's API cannot list a creator's posts, so when its answer to a publish is lost SentStamp cannot look
-- for the post. Until now the engine would send it again after the check window, which could post it twice.
-- Such a target now moves from outcome_unknown to failed with a message asking the owner to look on TikTok
-- and press Retry only if it is not there. Nothing else changes.

-- A copy of TRANSITIONS in packages/engine/src/states.ts (states.test.ts checks they match).
create or replace function engine_transitions() returns table (from_status target_status, to_status target_status)
language sql immutable set search_path = public as $$ values
  ('draft'::target_status,'pending_approval'::target_status), ('draft','scheduled'), ('draft','cancelled'),
  ('pending_approval','approved'), ('pending_approval','draft'), ('pending_approval','cancelled'),
  ('approved','scheduled'), ('approved','draft'), ('approved','cancelled'),
  ('scheduled','at_risk'), ('scheduled','awaiting_owner'), ('scheduled','publishing'), ('scheduled','draft'), ('scheduled','cancelled'),
  ('awaiting_owner','published'), ('awaiting_owner','scheduled'), ('awaiting_owner','draft'), ('awaiting_owner','cancelled'),
  ('at_risk','scheduled'), ('at_risk','draft'), ('at_risk','cancelled'),
  ('publishing','published'), ('publishing','platform_processing'), ('publishing','outcome_unknown'), ('publishing','scheduled'), ('publishing','failed'),
  ('platform_processing','published'), ('platform_processing','failed'), ('platform_processing','outcome_unknown'), ('platform_processing','scheduled'),
  ('outcome_unknown','published'), ('outcome_unknown','platform_processing'), ('outcome_unknown','scheduled'), ('outcome_unknown','failed'),
  ('failed','scheduled'), ('failed','cancelled')
$$;
