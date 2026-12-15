-- Lobby Ready · squad finder database
--
-- Run this whole file once in your Supabase project:
-- SQL Editor → New query → paste everything → Run.
--
-- Every table has row level security on. Signed-in players can only read and
-- change what the policies below allow, and the triggers apply the rules
-- (who can join, rank range, rate limits) on the server, where a modified
-- client can't skip them.
--
-- What other players can see about you:
--   · always: the name part of your Riot ID (no #tag), rank, region, role,
--     languages, mic, today's warmup state and your drill stats;
--   · only once you've teamed up (your request was accepted, or you accepted
--     theirs): your full Riot ID and, if you chose to share it, your Discord name.

-- ------------------------------------------------------------ tables

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 3 and 16),
  rank smallint not null check (rank between 0 and 24),
  region text not null check (region in ('EU', 'NA', 'AP', 'KR', 'LATAM', 'BR')),
  role text not null check (role in ('Duelist', 'Initiator', 'Controller', 'Sentinel')),
  langs text[] not null check (cardinality(langs) between 1 and 9),
  mic boolean not null default true,
  ready_level smallint not null default 0 check (ready_level between 0 and 3),
  ready_at timestamptz,
  hs real check (hs between 0 and 1),
  ttk real check (ttk between 0 and 5000),
  updated_at timestamptz not null default now()
);

-- Private: only you and players you've teamed up with can read this.
create table public.contacts (
  id uuid primary key references public.profiles (id) on delete cascade,
  riot_id text not null check (riot_id ~ '^[^#]{3,16}#[A-Za-z0-9]{3,5}$'),
  discord text check (char_length(discord) <= 40)
);

create table public.lobbies (
  id uuid primary key default gen_random_uuid(),
  host uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  size smallint not null check (size between 1 and 4),           -- players already in the party
  taken smallint not null default 0,                              -- players accepted through the app
  need text[] not null default '{}' check (need <@ array['Duelist', 'Initiator', 'Controller', 'Sentinel']),
  min_rank smallint not null check (min_rank between 0 and 24),
  max_rank smallint not null check (max_rank between 0 and 24),
  region text not null check (region in ('EU', 'NA', 'AP', 'KR', 'LATAM', 'BR')),
  langs text[] not null check (cardinality(langs) between 1 and 9),
  mic boolean not null default true,
  note text not null default '' check (char_length(note) <= 60),
  status text not null default 'open' check (status in ('open', 'full', 'closed')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '20 minutes',
  check (min_rank <= max_rank)
);
create index lobbies_live on public.lobbies (expires_at) where status <> 'closed';
create index lobbies_by_host on public.lobbies (host, created_at);

create table public.requests (
  id uuid primary key default gen_random_uuid(),
  lobby_id uuid not null references public.lobbies (id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'cancelled')),
  created_at timestamptz not null default now(),
  unique (lobby_id, user_id)
);
create index requests_by_user on public.requests (user_id, created_at);

create table public.blocks (
  blocker uuid not null default auth.uid() references auth.users (id) on delete cascade,
  blocked uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);

-- Write-only for players. Read them in the dashboard: Table Editor → reports.
create table public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter uuid not null default auth.uid() references auth.users (id) on delete cascade,
  reported uuid not null references auth.users (id) on delete cascade,
  reason text not null check (char_length(reason) between 1 and 300),
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------ helpers

-- True if either player blocked the other.
create function public.blocked_between(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.blocks
    where (blocker = a and blocked = b) or (blocker = b and blocked = a)
  );
$$;

-- True if you and `other` teamed up: one of you accepted the other.
create function public.connected(other uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.requests r join public.lobbies l on l.id = r.lobby_id
    where r.status = 'accepted'
      and ((l.host = auth.uid() and r.user_id = other) or (r.user_id = auth.uid() and l.host = other))
  );
$$;

-- ------------------------------------------------------------ rules

create function public.profile_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;
create trigger profile_touch before insert or update on public.profiles
  for each row execute function public.profile_touch();

-- Posting: the server sets host, times and status. One open lobby per host
-- (posting again closes the old one), and at most 10 lobbies an hour.
create function public.lobby_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.host := coalesce(auth.uid(), new.host);
  new.taken := 0;
  new.status := 'open';
  new.created_at := now();
  new.expires_at := now() + interval '20 minutes';
  if not exists (select 1 from public.contacts where id = new.host) then
    raise exception 'Add your Riot ID first, so players can add you.';
  end if;
  if (select count(*) from public.lobbies where host = new.host and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'You posted a lot of lobbies this hour. Try again a bit later.';
  end if;
  update public.lobbies set status = 'closed' where host = new.host and status <> 'closed';
  return new;
end $$;
create trigger lobby_before_insert before insert on public.lobbies
  for each row execute function public.lobby_before_insert();

-- Players can only close their lobby. "full" and "open" are set by the server.
create function public.lobby_before_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated' and new.status is distinct from old.status and new.status <> 'closed' then
    raise exception 'You can only close a lobby.';
  end if;
  return new;
end $$;
create trigger lobby_before_update before update on public.lobbies
  for each row execute function public.lobby_before_update();

-- Asking to join: the lobby must be open, your rank in its range, no block
-- between you, a Riot ID on file, at most 3 waiting requests and 30 an hour.
create function public.request_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  l public.lobbies;
  p public.profiles;
begin
  new.user_id := coalesce(auth.uid(), new.user_id);
  new.status := 'pending';
  new.created_at := now();
  select * into l from public.lobbies where id = new.lobby_id;
  select * into p from public.profiles where id = new.user_id;
  if l.id is null or l.status <> 'open' or l.expires_at <= now() or public.blocked_between(l.host, new.user_id) then
    raise exception 'This lobby is no longer open.';
  end if;
  if l.host = new.user_id then
    raise exception 'That''s your own lobby.';
  end if;
  if p.id is null or not exists (select 1 from public.contacts where id = new.user_id) then
    raise exception 'Add your Riot ID first, so the host can add you.';
  end if;
  if p.rank < l.min_rank or p.rank > l.max_rank then
    raise exception 'Your rank is outside the range this lobby accepts.';
  end if;
  if (select count(*) from public.requests r join public.lobbies x on x.id = r.lobby_id
      where r.user_id = new.user_id and r.status = 'pending' and x.status = 'open' and x.expires_at > now()) >= 3 then
    raise exception 'You already have 3 requests waiting. Cancel one first.';
  end if;
  if (select count(*) from public.requests where user_id = new.user_id and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'That''s a lot of requests this hour. Try again a bit later.';
  end if;
  return new;
end $$;
create trigger request_before_insert before insert on public.requests
  for each row execute function public.request_before_insert();

-- Answering: the host accepts or declines (and can remove someone already
-- accepted); the player can cancel their own request or leave.
create function public.request_before_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  l public.lobbies;
  me uuid := auth.uid();
begin
  if new.status = old.status then
    return new;
  end if;
  -- Locks the lobby so two accepts at once can't overfill it.
  select * into l from public.lobbies where id = new.lobby_id for update;
  if me = l.host and old.status = 'pending' and new.status = 'accepted' then
    if l.status <> 'open' or l.expires_at <= now() then
      raise exception 'This lobby is full or closed.';
    end if;
  elsif me = l.host and old.status in ('pending', 'accepted') and new.status = 'declined' then
    null;
  elsif me = old.user_id and old.status in ('pending', 'accepted') and new.status = 'cancelled' then
    null;
  else
    raise exception 'You can''t change this request.';
  end if;
  return new;
end $$;
create trigger request_before_update before update on public.requests
  for each row execute function public.request_before_update();

-- Keeps the lobby's count and status in step: full at 5 players (the
-- requests still waiting are declined), open again if someone leaves.
create function public.request_after_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  l public.lobbies;
begin
  if new.status = old.status or not (new.status = 'accepted' or old.status = 'accepted') then
    return null;
  end if;
  update public.lobbies
    set taken = (select count(*) from public.requests where lobby_id = new.lobby_id and status = 'accepted')
    where id = new.lobby_id
    returning * into l;
  if l.size + l.taken >= 5 and l.status = 'open' then
    update public.lobbies set status = 'full' where id = l.id;
    update public.requests set status = 'declined' where lobby_id = l.id and status = 'pending';
  elsif l.size + l.taken < 5 and l.status = 'full' then
    update public.lobbies set status = 'open' where id = l.id;
  end if;
  return null;
end $$;
create trigger request_after_update after update on public.requests
  for each row execute function public.request_after_update();

-- Blocking someone also ends any request between you.
create function public.block_after_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.requests r set status = 'declined'
    from public.lobbies l
    where l.id = r.lobby_id and l.host = new.blocker and r.user_id = new.blocked and r.status in ('pending', 'accepted');
  update public.requests r set status = 'cancelled'
    from public.lobbies l
    where l.id = r.lobby_id and l.host = new.blocked and r.user_id = new.blocker and r.status in ('pending', 'accepted');
  return null;
end $$;
create trigger block_after_insert after insert on public.blocks
  for each row execute function public.block_after_insert();

create function public.report_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.reporter := coalesce(auth.uid(), new.reporter);
  new.created_at := now();
  if (select count(*) from public.reports where reporter = new.reporter and created_at > now() - interval '1 day') >= 20 then
    raise exception 'You sent a lot of reports today. Try again tomorrow.';
  end if;
  return new;
end $$;
create trigger report_before_insert before insert on public.reports
  for each row execute function public.report_before_insert();

-- ------------------------------------------------------------ access

alter table public.profiles enable row level security;
alter table public.contacts enable row level security;
alter table public.lobbies enable row level security;
alter table public.requests enable row level security;
alter table public.blocks enable row level security;
alter table public.reports enable row level security;

create policy "Signed-in players can read profiles" on public.profiles
  for select to authenticated using (true);
create policy "You can create your profile" on public.profiles
  for insert to authenticated with check (id = (select auth.uid()));
create policy "You can update your profile" on public.profiles
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "You and your teammates can read your contact" on public.contacts
  for select to authenticated using (id = (select auth.uid()) or public.connected(id));
create policy "You can create your contact" on public.contacts
  for insert to authenticated with check (id = (select auth.uid()));
create policy "You can update your contact" on public.contacts
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "Lobbies are visible unless one of you blocked the other" on public.lobbies
  for select to authenticated using (not public.blocked_between((select auth.uid()), host));
create policy "You can post your lobby" on public.lobbies
  for insert to authenticated with check (host = (select auth.uid()));
create policy "You can close your lobby" on public.lobbies
  for update to authenticated using (host = (select auth.uid())) with check (host = (select auth.uid()));

create policy "You see your requests and the ones to your lobby" on public.requests
  for select to authenticated using (
    user_id = (select auth.uid())
    or exists (select 1 from public.lobbies l where l.id = lobby_id and l.host = (select auth.uid()))
  );
create policy "You can ask to join" on public.requests
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "You can answer or cancel requests" on public.requests
  for update to authenticated using (
    user_id = (select auth.uid())
    or exists (select 1 from public.lobbies l where l.id = lobby_id and l.host = (select auth.uid()))
  );

create policy "You manage your blocks" on public.blocks
  for all to authenticated using (blocker = (select auth.uid())) with check (blocker = (select auth.uid()));

create policy "You can send reports" on public.reports
  for insert to authenticated with check (reporter = (select auth.uid()));

-- Table privileges: nothing for signed-out visitors, and players can only
-- change the columns they need to.
revoke all on public.profiles, public.contacts, public.lobbies, public.requests, public.blocks, public.reports from anon, authenticated;
grant select, insert, update on public.profiles, public.contacts to authenticated;
grant select, insert on public.lobbies, public.requests to authenticated;
grant update (status) on public.lobbies, public.requests to authenticated;
grant select, insert, delete on public.blocks to authenticated;
grant insert on public.reports to authenticated;
revoke execute on function public.blocked_between(uuid, uuid), public.connected(uuid) from anon, public;
grant execute on function public.blocked_between(uuid, uuid), public.connected(uuid) to authenticated;

-- ------------------------------------------------------------ live updates

alter publication supabase_realtime add table public.lobbies, public.requests;
