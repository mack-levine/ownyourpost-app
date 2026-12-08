-- Migration 0025 (2026-11-12): the read-only schedule feed lists posts scheduled inside a platform's own app.
--
-- Migration 0023 brought them back onto SentStamp's calendars (post_targets.scheduled_in_app on a cancelled
-- row). The feed the owner's Grok agent reads (feed_schedule, migration 0017) still skipped every cancelled row,
-- so it saw a thinner plan than the owner does. Now such a row is listed with status "scheduled_in_app" and the
-- app's name. Plain cancelled rows stay out.
--
-- Done as a text replacement of the stored definition so the rest of the function stays as written.
do $do$
declare
  d text := pg_get_functiondef('public.feed_schedule(text,timestamptz,timestamptz)'::regprocedure);
  s_a constant text := 't.status::text as status,';
  s_b constant text := 'case when t.status = ''cancelled'' then ''scheduled_in_app'' else t.status::text end as status,
        t.scheduled_in_app,';
  w_a constant text := 'and t.status <> ''cancelled''';
  w_b constant text := 'and (t.status <> ''cancelled'' or t.scheduled_in_app is not null)';
begin
  if (length(d) - length(replace(d, s_a, ''))) / length(s_a) <> 1
     or (length(d) - length(replace(d, w_a, ''))) / length(w_a) <> 1 then
    raise exception 'feed_schedule is not as migration 0017 left it';
  end if;
  execute replace(replace(d, s_a, s_b), w_a, w_b);
end $do$;
