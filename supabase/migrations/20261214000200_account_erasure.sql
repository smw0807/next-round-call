-- 운영자가 본인 확인 후 전적만 삭제했을 때 같은 경기가 대기열에서 다시 들어오는 것을 막는다.
create table public.history_erasure_cutoffs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  erased_through timestamptz not null
);
alter table public.history_erasure_cutoffs enable row level security;
revoke all on public.history_erasure_cutoffs from public, anon, authenticated, service_role;

create function public.erase_account_history(account_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare cutoff timestamptz;
begin
  perform 1 from auth.users where id = account_id for update;
  if not found then raise exception '계정을 확인할 수 없습니다.'; end if;
  -- API와 DB 시계가 어긋나도 지금 지우는 경기의 재전송을 모두 막는다.
  select greatest(clock_timestamp(), max(finished_at)) into cutoff
    from public.account_match_results where user_id = account_id;
  insert into public.history_erasure_cutoffs values (account_id, cutoff)
    on conflict (user_id) do update set erased_through =
      greatest(public.history_erasure_cutoffs.erased_through, excluded.erased_through);
  delete from public.account_match_results where user_id = account_id;
end;
$$;
revoke all on function public.erase_account_history(uuid) from public, anon, authenticated, service_role;

create or replace function public.record_match_results(results jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- 같은 계정의 삭제와 정산을 직렬화한 뒤 새 스냅샷으로 삭제 기준을 읽는다.
  perform u.id from auth.users u
    where u.id in (select r.user_id from jsonb_to_recordset(results) as r(user_id uuid))
    order by u.id for key share;
  insert into public.account_match_results (user_id, room_id, match_number, game_id, finished_at, won, score)
    select u.id, r.room_id, r.match_number, r.game_id, r.finished_at, r.won, r.score
    from jsonb_to_recordset(results) as r(
      user_id uuid, room_id uuid, match_number integer, game_id text, finished_at timestamptz, won boolean, score bigint
    )
    join auth.users u on u.id = r.user_id
    left join public.history_erasure_cutoffs c on c.user_id = u.id
    where c.user_id is null or r.finished_at > c.erased_through
    on conflict (user_id, room_id, match_number) do nothing;
end;
$$;

-- 좌석 순서와 참가자 ID는 보존하고 탈퇴한 계정과의 연결만 끊는다.
create function public.unlink_room_account(board jsonb, account_id text) returns jsonb
language plpgsql immutable strict set search_path = '' as $$
declare field text;
begin
  foreach field in array array['roundAccounts', 'completedSeats'] loop
    if exists (select from jsonb_array_elements(board -> field) pair where pair ->> 1 = account_id) then
      board := jsonb_set(board, array[field], (
        select jsonb_agg(case when pair ->> 1 = account_id then jsonb_build_array(pair -> 0, null)
                              else pair end order by ord)
        from jsonb_array_elements(board -> field) with ordinality entries(pair, ord)
      ));
    end if;
  end loop;
  return board;
end;
$$;
revoke all on function public.unlink_room_account(jsonb,text) from public, anon, authenticated, service_role;

create function public.unlink_deleted_room_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.stored_rooms set state = public.unlink_room_account(state::jsonb, old.id::text)::text,
    version = version + 1
    where strpos(state, old.id::text) > 0
      and public.unlink_room_account(state::jsonb, old.id::text) <> state::jsonb;
  return old;
end;
$$;
revoke all on function public.unlink_deleted_room_account() from public, anon, authenticated, service_role;
create trigger unlink_deleted_room_account after delete on auth.users
  for each row execute function public.unlink_deleted_room_account();

-- 인증 캐시가 남아 있거나 이전 판의 저장이 늦어져도 삭제된 계정을 새로 연결하지 않는다.
create function public.validate_room_accounts() returns trigger
language plpgsql security definer set search_path = '' as $$
declare board jsonb := new.state::jsonb; account_id text;
begin
  if tg_op = 'UPDATE' and old.state::jsonb -> 'roundAccounts' is not distinct from board -> 'roundAccounts'
     and old.state::jsonb -> 'completedSeats' is not distinct from board -> 'completedSeats' then
    return new;
  end if;
  for account_id in
    select distinct pair ->> 1 from jsonb_array_elements(
      coalesce(board -> 'roundAccounts', '[]') || coalesce(board -> 'completedSeats', '[]')
    ) pair where pair ->> 1 is not null order by 1
  loop
    perform 1 from auth.users where id = account_id::uuid for key share;
    if not found then
      board := public.unlink_room_account(board, account_id);
      new.state := board::text;
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.validate_room_accounts() from public, anon, authenticated, service_role;
create trigger validate_room_accounts before insert or update of state on public.stored_rooms
  for each row execute function public.validate_room_accounts();

-- 적용 전에 탈퇴한 계정의 옛 연결도 버전 변경과 함께 정리한다.
do $$
declare room record; prior jsonb; cleaned jsonb; account_id text;
begin
  for room in select id, state from public.stored_rooms for update loop
    prior := room.state::jsonb;
    cleaned := prior;
    for account_id in
      select distinct pair ->> 1 from jsonb_array_elements(
        coalesce(prior -> 'roundAccounts', '[]') || coalesce(prior -> 'completedSeats', '[]')
      ) pair where pair ->> 1 is not null
        and not exists (select from auth.users u where u.id::text = pair ->> 1)
    loop
      cleaned := public.unlink_room_account(cleaned, account_id);
    end loop;
    if prior <> cleaned then
      update public.stored_rooms set state = cleaned::text, version = version + 1 where id = room.id;
    end if;
  end loop;
end;
$$;
