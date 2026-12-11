-- Named versions of a cloud board, such as «До урока» and «После урока».
-- Each holds a confirmed checkpoint, its author, time, revision, generation,
-- schema and the files it uses. Only the application server writes them;
-- only the room owner reads them.
create table public.board_versions (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.board_rooms(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  author_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  revision bigint not null check (revision > 0),
  generation bigint not null check (generation > 0),
  schema jsonb not null,
  material_paths text[] not null default '{}',
  payload text not null check (octet_length(payload) between 4 and 33554432)
);
create index board_versions_room_idx on public.board_versions (room_id, created_at desc);
create index board_versions_author_idx on public.board_versions (author_id);

alter table public.board_versions enable row level security;
revoke all on public.board_versions from public, anon, authenticated;
grant select (id, room_id, name, author_id, created_at, revision, generation, material_paths) on public.board_versions to authenticated;
grant select, insert, delete on public.board_versions to service_role;
grant select on public.board_checkpoints to service_role;
create policy "owners read board versions" on public.board_versions for select to authenticated
  using ((select board_private.is_board_owner(room_id)));

-- A file used by a saved version cannot be deleted while the version exists.
create function board_private.material_in_version(p_path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.board_versions v where p_path = any(v.material_paths))
$$;
revoke all on function board_private.material_in_version(text) from public, anon;
grant execute on function board_private.material_in_version(text) to authenticated;

drop policy "board owners delete materials" on storage.objects;
create policy "board owners delete materials" on storage.objects for delete to authenticated
 using (bucket_id = 'board-materials' and not board_private.material_in_version(name) and exists (
   select 1 from public.board_rooms r where r.owner_id = (select auth.uid()) and r.id::text = (storage.foldername(name))[1]
 ));
drop policy "board uploaders delete own materials" on storage.objects;
create policy "board uploaders delete own materials" on storage.objects for delete to authenticated
 using (bucket_id = 'board-materials' and owner_id = (select auth.uid())::text and not board_private.material_in_version(name) and exists (
   select 1 from public.board_members m where m.user_id = (select auth.uid()) and m.room_id::text = (storage.foldername(name))[1]
 ));
