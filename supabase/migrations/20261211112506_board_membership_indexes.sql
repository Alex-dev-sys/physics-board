-- Cover user lookups during account cleanup and combine equivalent SELECT paths.
create index board_rooms_owner_idx on public.board_rooms(owner_id);
create index board_update_parts_user_idx on public.board_update_parts(user_id);

alter policy "members see own membership" on public.board_members
  using (user_id = (select auth.uid()) or (select board_private.is_board_owner(room_id)));
drop policy "owners see members" on public.board_members;
alter policy "members see own membership" on public.board_members
  rename to "members see self and owners see their room";
