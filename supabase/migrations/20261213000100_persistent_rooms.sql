create table public.guest_sessions (
  digest text primary key check (digest ~ '^[0-9a-f]{64}$')
);

-- 참가자는 입장 순서로 저장한다. 같은 방에 한 세션의 자리가 두 개 생기거나 원본 토큰이 들어오는 것을 막는다.
create function public.valid_room_members(members jsonb) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select case when jsonb_typeof(members) = 'array' then (
    select count(*) > 0
      and count(*) = count(distinct member ->> 'session')
      and count(*) = count(*) filter (where jsonb_typeof(member -> 'session') = 'string'
        and member ->> 'session' ~ '^[0-9a-f]{64}$')
    from jsonb_array_elements(members) as member
  ) else false end;
$$;
revoke all on function public.valid_room_members(jsonb) from public, anon, authenticated, service_role;

create table public.stored_rooms (
  id uuid primary key,
  version integer not null check (version > 0),
  state text not null check (public.valid_room_members(state::jsonb -> 'members'))
);

-- 방 안에서의 권한은 NestJS가 판정한다. Supabase Data API로는 방과 세션을 직접 읽거나 바꿀 수 없다.
alter table public.guest_sessions enable row level security;
alter table public.stored_rooms enable row level security;
revoke all on public.guest_sessions, public.stored_rooms from public, anon, authenticated, service_role;
