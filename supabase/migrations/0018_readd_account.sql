-- Migration 0018 (2026-11-12): an account taken off a post can be put back on it.
--
-- Until now a post held exactly one row per account (unique (post_id, account_id)), and a cancelled row is
-- final in the engine's state rules, so an account skipped or taken off could never return to that post.
-- The state rules are unchanged. Instead a post may hold one LIVE row per account: putting an account back
-- adds a fresh row, and the cancelled one stays as history.

alter table post_targets drop constraint post_targets_post_id_account_id_key;
create unique index post_targets_one_live_per_account on post_targets (post_id, account_id) where status <> 'cancelled';

-- revise_post (migration 0017) refused the account with 'account_was_removed'. That one line is replaced
-- with a no-op, so the function goes on to add the fresh row. Done as a text replacement of the stored
-- definition so the rest of the function stays exactly as migration 0017 wrote it.
do $do$
declare
  d text := pg_get_functiondef('public.revise_post(uuid,uuid,uuid,text,timestamptz,jsonb,uuid[],boolean)'::regprocedure);
  a constant text := 'raise exception ''account_was_removed'';';
begin
  if (length(d) - length(replace(d, a, ''))) / length(a) <> 1 then raise exception 'revise_post is not as migration 0017 left it'; end if;
  execute replace(d, a, 'null; -- 0018: a fresh row is added below; the cancelled one stays as history');
end $do$;
