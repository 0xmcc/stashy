create table if not exists public.bookmark_sync_checkpoints (
  user_id text primary key,
  newest_tweet_id text not null,
  synced_at timestamptz not null default now()
);

alter table public.bookmark_sync_checkpoints enable row level security;

revoke all on public.bookmark_sync_checkpoints from anon, authenticated;

drop policy if exists "service_role_full_bookmark_sync_checkpoints" on public.bookmark_sync_checkpoints;
create policy "service_role_full_bookmark_sync_checkpoints"
  on public.bookmark_sync_checkpoints
  for all
  to service_role
  using (true)
  with check (true);
