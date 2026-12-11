create table public.account_match_results (
  user_id uuid not null references auth.users(id) on delete cascade,
  room_id uuid not null,
  match_number integer not null check (match_number > 0),
  game_id text not null check (length(game_id) > 0),
  finished_at timestamptz not null,
  won boolean not null,
  score bigint not null check (score between 0 and 9007199254740991),
  primary key (user_id, room_id, match_number)
);

create index account_match_results_recent on public.account_match_results
  (user_id, finished_at desc, room_id, match_number desc);

alter table public.account_match_results enable row level security;
revoke all on public.account_match_results from public, anon, authenticated, service_role;
grant select on public.account_match_results to authenticated;

create policy own_match_results on public.account_match_results
  for select to authenticated using (user_id = (select auth.uid()));

-- 전송 대기 중 탈퇴한 계정을 제외하고 남은 참가자의 전적을 한 트랜잭션에 반영한다.
create function public.record_match_results(results jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.account_match_results (user_id, room_id, match_number, game_id, finished_at, won, score)
  select u.id, r.room_id, r.match_number, r.game_id, r.finished_at, r.won, r.score
  from jsonb_to_recordset(results) as r(
    user_id uuid, room_id uuid, match_number integer, game_id text, finished_at timestamptz, won boolean, score bigint
  )
  join auth.users u on u.id = r.user_id
  for key share of u
  on conflict (user_id, room_id, match_number) do nothing;
$$;
revoke all on function public.record_match_results(jsonb) from public, anon, authenticated;
grant execute on function public.record_match_results(jsonb) to service_role;

-- 최근 30경기와 전체 전적을 동일한 스냅샷에서 조회한다. 호출자 권한으로 RLS를 적용한다.
create function public.my_game_history() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'recent', coalesce((
      select jsonb_agg(jsonb_build_object(
        'roomId', room_id, 'matchNumber', match_number, 'gameId', game_id,
        'finishedAt', finished_at, 'won', won, 'score', score
      ) order by finished_at desc, room_id, match_number desc)
      from (
        select room_id, match_number, game_id, finished_at, won, score
        from public.account_match_results where user_id = (select auth.uid())
        order by finished_at desc, room_id, match_number desc limit 30
      ) latest
    ), '[]'::jsonb),
    'byGame', coalesce((
      select jsonb_agg(jsonb_build_object(
        'gameId', game_id, 'played', played, 'wins', wins, 'losses', played - wins
      ) order by game_id)
      from (
        select game_id, count(*) as played, count(*) filter (where won) as wins
        from public.account_match_results where user_id = (select auth.uid()) group by game_id
      ) totals
    ), '[]'::jsonb)
  );
$$;
revoke all on function public.my_game_history() from public, anon, authenticated;
grant execute on function public.my_game_history() to authenticated;
