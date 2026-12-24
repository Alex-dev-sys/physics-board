-- An uploader may cancel an upload only while it can edit the board. Before
-- this, an editor lowered to viewer could still delete files used on the board.
drop policy "board uploaders delete own materials" on storage.objects;
create policy "board uploaders delete own materials" on storage.objects for delete to authenticated
 using (bucket_id = 'board-materials' and owner_id = (select auth.uid())::text and not board_private.material_in_version(name) and exists (
   select 1 from public.board_members m where m.user_id = (select auth.uid()) and m.role = 'editor' and m.room_id::text = (storage.foldername(name))[1]
 ));
