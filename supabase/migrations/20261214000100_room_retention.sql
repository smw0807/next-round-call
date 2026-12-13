-- 기존 자료에는 활동 시각이 없으므로 마이그레이션 시각부터 첫 보유 기간을 센다.
alter table public.stored_rooms add column last_activity_at timestamptz not null default now();
create index stored_rooms_last_activity on public.stored_rooms (last_activity_at);

-- 아직 방에 들어가지 않은 세션만 발급 시각 기준으로 만료한다.
alter table public.guest_sessions add column unused_expires_at timestamptz default (now() + interval '24 hours');
create table public.room_guest_sessions (
  room_id uuid not null references public.stored_rooms(id) on delete cascade,
  digest text not null references public.guest_sessions(digest),
  primary key (room_id, digest)
);
create index room_guest_sessions_digest on public.room_guest_sessions (digest);
alter table public.room_guest_sessions enable row level security;
revoke all on public.room_guest_sessions from public, anon, authenticated, service_role;

insert into public.room_guest_sessions (room_id, digest)
select r.id, s.digest from public.stored_rooms r
cross join lateral jsonb_array_elements(r.state::jsonb -> 'members') m
join public.guest_sessions s on s.digest = m ->> 'session';
update public.guest_sessions s set unused_expires_at = null
where exists (select from public.room_guest_sessions m where m.digest = s.digest);

-- 미사용 기간 또는 적어도 한 방의 복귀 기간이 남은 세션만 사용할 수 있다.
create function public.active_guest_session(session_digest text) returns boolean
language sql stable security invoker set search_path = '' as $$
  select exists (
    select from public.guest_sessions s
    where s.digest = session_digest and (
      s.unused_expires_at > statement_timestamp() or exists (
        select from public.room_guest_sessions m join public.stored_rooms r on r.id = m.room_id
        where m.digest = s.digest and r.last_activity_at > statement_timestamp() - interval '7 days'
      )
    )
  );
$$;
revoke all on function public.active_guest_session(text) from public, anon, authenticated, service_role;

-- 새 자리를 만드는 트랜잭션에서 세션 유효성 및 마지막 방과의 연결을 함께 확정한다.
create function public.sync_room_guest_sessions() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  member_digest text;
  old_digests text[] := '{}';
  new_digests text[];
begin
  if tg_op = 'UPDATE' then
    select array(select member ->> 'session' from jsonb_array_elements(old.state::jsonb -> 'members') member) into old_digests;
  end if;
  select array(select member ->> 'session' from jsonb_array_elements(new.state::jsonb -> 'members') member) into new_digests;
  if old_digests = new_digests then return new; end if;

  for member_digest in select d from unnest(new_digests) d where not (d = any(old_digests)) order by d loop
    update public.guest_sessions set unused_expires_at = null
    where digest = member_digest and public.active_guest_session(member_digest);
    if not found then
      raise exception using errcode = '23503', message = 'Expired guest session', constraint = 'room_requires_active_guest';
    end if;
    insert into public.room_guest_sessions (room_id, digest) values (new.id, member_digest);
  end loop;
  delete from public.room_guest_sessions where room_id = new.id and not (digest = any(new_digests));
  return new;
end;
$$;
revoke all on function public.sync_room_guest_sessions() from public, anon, authenticated, service_role;
create trigger sync_room_guest_sessions after insert or update of state on public.stored_rooms
for each row execute function public.sync_room_guest_sessions();
