-- NestJS가 Supabase Auth에서 본인과 최근 로그인을 확인한 뒤 서버 DB 연결로만 호출한다.
begin;

create function public.withdraw_account(account_id uuid) returns void
language sql security definer set search_path = '' as $$
  delete from auth.users where id = account_id;
$$;
revoke all on function public.withdraw_account(uuid) from public, anon, authenticated, service_role;

commit;
