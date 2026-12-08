-- Instagram sign-in moves to Meta's Unified login (2026-12-03, docs/platforms/instagram.md). Meta no longer
-- offers Instagram Login to new apps. Unified login is Facebook Login for Business with a configuration made in
-- Meta's dashboard, and the sign-in names that configuration by its ID instead of listing permissions.
-- Meta says the ID is not a secret. It is kept beside the app's ID and secret.
--
-- 1. platform_apps gets config_id.
-- 2. set_instagram_app saves Instagram's app ID, secret and configuration ID together, in one go, so the app
--    can never be paired with another app's configuration. Operators only. set_platform_app no longer takes
--    Instagram.
-- 3. engine_platform_app returns config_id.

alter table platform_apps add column config_id text check (config_id is null or config_id ~ '^[0-9]{5,25}$');

create function set_instagram_app(p_actor uuid, p_app_id text, p_ciphertext text, p_config_id text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_operator(p_actor) then raise exception 'not_allowed'; end if;
  if coalesce(p_app_id, '') !~ '^[0-9]{5,25}$' then raise exception 'bad_app_id'; end if;
  if coalesce(p_ciphertext, '') = '' then raise exception 'no_secret'; end if;
  if coalesce(p_config_id, '') !~ '^[0-9]{5,25}$' then raise exception 'bad_config_id'; end if;
  insert into platform_apps (provider, app_id, secret_ciphertext, config_id, updated_by, updated_at)
    values ('instagram', p_app_id, p_ciphertext, p_config_id, p_actor, engine_now())
    on conflict (provider) do update set app_id = excluded.app_id, secret_ciphertext = excluded.secret_ciphertext,
      config_id = excluded.config_id, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
end $$;

-- Instagram is saved only through set_instagram_app from now on.
do $do$
declare
  fn text := 'public.set_platform_app(uuid,text,text,text)';
  d text := pg_get_functiondef(fn::regprocedure);
begin
  if position($x$p_provider not in ('threads', 'instagram', 'facebook')$x$ in d) = 0 then raise exception '% is not as migration 0038 left it', fn; end if;
  execute replace(d, $x$p_provider not in ('threads', 'instagram', 'facebook')$x$, $x$p_provider not in ('threads', 'facebook')$x$);
end $do$;

create or replace function engine_platform_app(p_provider text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('app_id', app_id, 'secret_ciphertext', secret_ciphertext, 'config_id', config_id) from platform_apps where provider = p_provider
$$;

revoke all on function set_instagram_app(uuid, text, text, text) from public, anon, authenticated;
grant execute on function set_instagram_app(uuid, text, text, text) to service_role;
revoke all on function engine_platform_app(text) from public, anon, authenticated;
grant execute on function engine_platform_app(text) to service_role;
