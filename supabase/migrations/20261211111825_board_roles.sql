-- Teacher mode. The owner is board_rooms.owner_id. Other members are editors or
-- viewers. Links created before roles keep edit rights; new invitations are
-- issued per role, viewer by default, and the owner can revoke them.
alter table public.board_members
  add column role text not null default 'editor' check (role in ('editor', 'viewer'));

create table board_private.room_invites (
  room_id uuid not null references public.board_rooms(id) on delete cascade,
  role text not null check (role in ('editor', 'viewer')),
  token_hash bytea not null unique,
  created_at timestamptz not null default now(),
  primary key (room_id, role)
);
revoke all on board_private.room_invites from public, anon, authenticated;

-- Membership removal and invitation rotation are independent. A previously
-- removed account must not be silently re-added on reload.
create table board_private.removed_board_members (
  room_id uuid not null references public.board_rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (room_id, user_id)
);
revoke all on board_private.removed_board_members from public, anon, authenticated;

-- These tables are internal to the room functions owned by postgres.
-- No direct client policy: future table grants must not expose invite hashes.
alter table board_private.room_secrets enable row level security;
alter table board_private.room_clocks enable row level security;
alter table board_private.room_invites enable row level security;
alter table board_private.removed_board_members enable row level security;
create index removed_board_members_user_idx on board_private.removed_board_members(user_id);

create function board_private.is_board_owner(p_room uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.board_rooms r where r.id = p_room and r.owner_id = (select auth.uid()))
$$;
create function board_private.can_edit_board(p_room uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select board_private.is_board_owner(p_room) or exists (
    select 1 from public.board_members m where m.room_id = p_room and m.user_id = (select auth.uid()) and m.role = 'editor'
  )
$$;
revoke all on function board_private.is_board_owner(uuid), board_private.can_edit_board(uuid) from public, anon;
grant execute on function board_private.is_board_owner(uuid), board_private.can_edit_board(uuid) to authenticated;

-- Joining keeps an existing member's role: only the owner changes roles.
create or replace function board_private.join_board_room(p_token text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_room uuid; v_role text := 'editor'; v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then raise exception 'invalid invitation'; end if;
  select room_id into v_room from board_private.room_secrets where token_hash = extensions.digest(p_token, 'sha256') for share;
  if v_room is null then
    select room_id, role into v_room, v_role from board_private.room_invites where token_hash = extensions.digest(p_token, 'sha256') for share;
  end if;
  if v_room is null then raise exception 'room not found' using errcode = 'P0002'; end if;
  perform 1 from public.board_rooms where id = v_room for update;
  if exists (select 1 from board_private.removed_board_members where room_id = v_room and user_id = v_uid) then
    raise exception 'membership revoked' using errcode = '42501';
  end if;
  insert into public.board_members(room_id, user_id, role) values (v_room, v_uid, v_role) on conflict do nothing;
  return v_room;
end $$;

-- A new link for a role replaces the previous link for that role.
create function board_private.create_board_invite(p_room uuid, p_token text, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not board_private.is_board_owner(p_room) then raise exception 'owner only' using errcode = '42501'; end if;
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' or p_role not in ('editor', 'viewer') then raise exception 'invalid invitation'; end if;
  if p_role = 'editor' then delete from board_private.room_secrets where room_id = p_room; end if;
  insert into board_private.room_invites(room_id, role, token_hash) values (p_room, p_role, extensions.digest(p_token, 'sha256'))
    on conflict (room_id, role) do update set token_hash = excluded.token_hash, created_at = now();
end $$;

-- Revoking a link stops new joins; members who joined keep access until removed.
create function board_private.revoke_board_invite(p_room uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not board_private.is_board_owner(p_room) then raise exception 'owner only' using errcode = '42501'; end if;
  delete from board_private.room_invites where room_id = p_room and role = p_role;
  if p_role = 'editor' then delete from board_private.room_secrets where room_id = p_room; end if;
end $$;

create function board_private.set_board_member_role(p_room uuid, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not board_private.is_board_owner(p_room) then raise exception 'owner only' using errcode = '42501'; end if;
  if p_role not in ('editor', 'viewer') or p_user = (select auth.uid()) then raise exception 'invalid role'; end if;
  update public.board_members set role = p_role where room_id = p_room and user_id = p_user;
end $$;

create function board_private.remove_board_member(p_room uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not board_private.is_board_owner(p_room) or p_user = (select auth.uid()) then raise exception 'owner only' using errcode = '42501'; end if;
  perform 1 from public.board_rooms where id = p_room for update;
  with removed as (
    delete from public.board_members where room_id = p_room and user_id = p_user returning room_id, user_id
  )
  insert into board_private.removed_board_members select room_id, user_id from removed on conflict do nothing;
end $$;

-- The API validates Yjs. Recheck the actor in the same transaction as the
-- compare-and-swap, so demotion during validation cannot publish a stale edit.
grant update(role) on public.board_members to service_role;
create function public.commit_board_checkpoint(p_room uuid, p_actor uuid, p_revision bigint,
  p_generation bigint, p_next bigint, p_payload text) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.board_members where room_id = p_room and user_id = p_actor and role = 'editor' for share;
  if not found then raise exception 'membership revoked' using errcode = '42501'; end if;
  if p_revision = 0 then
    insert into public.board_checkpoints(room_id, revision, generation, payload)
      values(p_room, 1, p_next, p_payload) on conflict do nothing;
  else
    update public.board_checkpoints set revision = p_revision + 1, generation = p_next, payload = p_payload
      where room_id = p_room and revision = p_revision and generation = p_generation;
  end if;
  return found;
end $$;
revoke all on function public.commit_board_checkpoint(uuid,uuid,bigint,bigint,bigint,text) from public, anon, authenticated;
grant execute on function public.commit_board_checkpoint(uuid,uuid,bigint,bigint,bigint,text) to service_role;

revoke all on function board_private.create_board_invite(uuid, text, text), board_private.revoke_board_invite(uuid, text),
  board_private.set_board_member_role(uuid, uuid, text), board_private.remove_board_member(uuid, uuid) from public, anon;
grant execute on function board_private.create_board_invite(uuid, text, text), board_private.revoke_board_invite(uuid, text),
  board_private.set_board_member_role(uuid, uuid, text), board_private.remove_board_member(uuid, uuid) to authenticated;

create function public.create_board_invite(p_room uuid, p_token text, p_role text) returns void
language sql security invoker set search_path = '' as $$ select board_private.create_board_invite(p_room, p_token, p_role) $$;
create function public.revoke_board_invite(p_room uuid, p_role text) returns void
language sql security invoker set search_path = '' as $$ select board_private.revoke_board_invite(p_room, p_role) $$;
create function public.set_board_member_role(p_room uuid, p_user uuid, p_role text) returns void
language sql security invoker set search_path = '' as $$ select board_private.set_board_member_role(p_room, p_user, p_role) $$;
create function public.remove_board_member(p_room uuid, p_user uuid) returns void
language sql security invoker set search_path = '' as $$ select board_private.remove_board_member(p_room, p_user) $$;
revoke all on function public.create_board_invite(uuid, text, text), public.revoke_board_invite(uuid, text),
  public.set_board_member_role(uuid, uuid, text), public.remove_board_member(uuid, uuid) from public, anon;
grant execute on function public.create_board_invite(uuid, text, text), public.revoke_board_invite(uuid, text),
  public.set_board_member_role(uuid, uuid, text), public.remove_board_member(uuid, uuid) to authenticated;

-- The owner sees every member, to change roles.
create policy "owners see members" on public.board_members for select to authenticated
  using ((select board_private.is_board_owner(room_id)));

-- Writes: only editors and the owner stage updates and upload files.
drop policy "members stage their own board updates" on public.board_update_parts;
create policy "editors stage their own board updates" on public.board_update_parts
  for all to authenticated
  using (user_id = (select auth.uid()) and (select board_private.can_edit_board(room_id)))
  with check (user_id = (select auth.uid()) and (select board_private.can_edit_board(room_id)));

drop policy "board members upload materials" on storage.objects;
create policy "board editors upload materials" on storage.objects for insert to authenticated
  with check (bucket_id = 'board-materials' and case
    when (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then board_private.can_edit_board(((storage.foldername(name))[1])::uuid)
    else false end);

-- Camera following uses its own channel. Only the owner sends on it, and it
-- never touches the board document, so following creates no versions.
create policy "board members follow the teacher" on realtime.messages for select to authenticated
  using (extension = 'broadcast' and exists (
    select 1 from public.board_members m where m.user_id = (select auth.uid()) and 'board-camera:' || m.room_id::text = (select realtime.topic())
  ));
create policy "board owners lead the camera" on realtime.messages for insert to authenticated
  with check (extension = 'broadcast' and exists (
    select 1 from public.board_rooms r where r.owner_id = (select auth.uid()) and 'board-camera:' || r.id::text = (select realtime.topic())
  ));
