-- Show Tracker: one row per user holding their synced list (show ids + watched ticks).
create table public.profiles (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data       jsonb not null check (octet_length(data::text) <= 1000000),
  rev        integer not null default 1 check (rev > 0),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- Signed-out requests get nothing; a signed-in user reaches only their own row.
revoke all on table public.profiles from anon, authenticated, public;
grant select, insert, update, delete on table public.profiles to authenticated;

create policy "read own row"   on public.profiles for select to authenticated using ((select auth.uid()) = user_id);
create policy "insert own row" on public.profiles for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "update own row" on public.profiles for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "delete own row" on public.profiles for delete to authenticated using ((select auth.uid()) = user_id);

-- Server clock stamps every change.
create function public.touch_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;
create trigger profiles_touch before insert or update on public.profiles for each row execute function public.touch_updated_at();
