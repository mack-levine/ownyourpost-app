-- A waitlist instead of open sign-up (2026-12-16).
--
-- Whether new accounts may be made lives in data, not here, like demo_workspace_id (0048):
--   engine_config 'signups' = 'waitlist'  -> no new accounts, except addresses in 'signup_allow'
--   no row, or any other value            -> open, as before (so a copy someone else runs is not closed by this file)
--   engine_config 'signup_allow'          -> comma-separated email addresses that may still make an account
--
-- The block sits on auth.users itself, so it holds for every way an account can be made: the sign-in link form,
-- a direct call to Supabase Auth with the public key, OAuth, phone or anonymous sign-in, and the admin API.
-- People who already have an account are never touched: signing in does not insert a row.

create function signups_closed() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from engine_config where key = 'signups' and value = 'waitlist')
$$;

create function may_create_account(p_email text) returns boolean
language sql stable security definer set search_path = public as $$
  select not signups_closed() or (
    coalesce(trim(p_email), '') <> '' and lower(trim(p_email)) = any(
      select lower(trim(x)) from engine_config, unnest(string_to_array(value, ',')) x where key = 'signup_allow'
    )
  )
$$;

create function block_closed_signups() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not may_create_account(new.email) then
    raise exception 'signups_closed' using errcode = 'P0001', hint = 'Own Your Post has a waitlist. Join it at /waitlist.';
  end if;
  return new;
end $$;

create trigger block_closed_signups before insert on auth.users
  for each row execute function block_closed_signups();

-- Lets one address in while sign-ups are closed. Adds it to signup_allow once.
create function allow_signup(p_actor uuid, p_email text) returns void
language plpgsql security definer set search_path = public as $$
declare v_email text := lower(trim(coalesce(p_email, '')));
begin
  if not is_operator(p_actor) then raise exception 'not_allowed'; end if;
  if v_email !~ '^[^@\s,]+@[^@\s,]+\.[^@\s,]+$' or length(v_email) > 254 then raise exception 'bad_email'; end if;
  if v_email = any(select lower(trim(x)) from engine_config, unnest(string_to_array(value, ',')) x where key = 'signup_allow') then return; end if;
  insert into engine_config (key, value) values ('signup_allow', v_email)
    on conflict (key) do update set value = case when trim(engine_config.value) = '' then v_email else engine_config.value || ',' || v_email end;
  update waitlist set let_in_at = coalesce(let_in_at, now()) where lower(email) = v_email;
end $$;

-- People who asked to be told when Own Your Post opens. Service role only: no policy, so the public key reads and
-- writes nothing here, and RLS is forced so even the table owner goes through the functions below.
create table waitlist (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 100),
  email text not null check (length(email) between 3 and 254 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  platforms text[] not null default '{}' check (cardinality(platforms) <= 20),
  businesses text check (businesses is null or length(businesses) <= 500),
  created_at timestamptz not null default now(),
  let_in_at timestamptz
);
create unique index waitlist_email on waitlist (lower(email));
alter table waitlist enable row level security;
alter table waitlist force row level security;
revoke all on waitlist from public, anon, authenticated;

-- Adds a person. Returns 'added', 'already' (that address is on the list; nothing changes, so no one can
-- overwrite another person's entry), or 'busy' (more than 60 joins in the last hour from everyone together).
create function join_waitlist(p_name text, p_email text, p_platforms text[], p_businesses text) returns text
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if (engine_take_tokens(jsonb_build_array(jsonb_build_object('key', 'waitlist', 'capacity', 60, 'refillPerMs', 60.0 / 3600000))) ->> 'ok')::boolean is not true then
    return 'busy';
  end if;
  insert into waitlist (name, email, platforms, businesses)
    values (trim(p_name), lower(trim(p_email)), coalesce(p_platforms, '{}'), nullif(trim(coalesce(p_businesses, '')), ''))
    on conflict (lower(email)) do nothing
    returning id into v_id;
  return case when v_id is null then 'already' else 'added' end;
end $$;

do $$
declare f text;
begin
  -- block_closed_signups() is left alone: a trigger function cannot be called directly anyway.
  foreach f in array array['signups_closed()', 'may_create_account(text)', 'allow_signup(uuid,text)',
    'join_waitlist(text,text,text[],text)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
