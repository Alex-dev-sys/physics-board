-- Edits in progress are shown to other participants through their own channel
-- before the server has saved them. Only editors may send on it; every member
-- receives. The board document is still written by the server alone.
create policy "board members see live edits" on realtime.messages for select to authenticated
  using (extension = 'broadcast' and exists (
    select 1 from public.board_members m where m.user_id = (select auth.uid()) and 'board-edits:' || m.room_id::text = (select realtime.topic())
  ));
create policy "board editors send live edits" on realtime.messages for insert to authenticated
  with check (extension = 'broadcast' and exists (
    select 1 from public.board_members m where m.user_id = (select auth.uid()) and m.role = 'editor' and 'board-edits:' || m.room_id::text = (select realtime.topic())
  ));
