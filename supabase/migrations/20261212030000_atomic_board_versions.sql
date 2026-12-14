-- Only the server may call this function. Lock the same checkpoint row as
-- board-sync so a backup and its restore either commit together or roll back.
create function public.commit_board_version(
  p_room uuid, p_actor uuid, p_revision bigint, p_generation bigint,
  p_name text, p_schema jsonb, p_paths text[], p_restore uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  current_board public.board_checkpoints%rowtype;
  restored_payload text;
begin
  perform 1 from public.board_rooms
    where id = p_room and owner_id = p_actor for share;
  if not found then raise exception 'owner only' using errcode = '42501'; end if;

  select * into current_board from public.board_checkpoints
    where room_id = p_room for update;
  if not found or current_board.revision is distinct from p_revision
      or current_board.generation is distinct from p_generation then
    return jsonb_build_object('reason', 'revision', 'revision', current_board.revision);
  end if;
  if p_restore is not null then
    select payload into restored_payload from public.board_versions
      where room_id = p_room and id = p_restore for share;
    if not found then return jsonb_build_object('reason', 'missing'); end if;
  end if;
  if (select count(*) from public.board_versions where room_id = p_room) >= 30 then
    return jsonb_build_object('reason', 'limit');
  end if;

  insert into public.board_versions(room_id, name, author_id, revision, generation, schema, material_paths, payload)
    values (p_room, p_name, p_actor, p_revision, p_generation, p_schema, p_paths, current_board.payload);
  if p_restore is null then return jsonb_build_object('revision', p_revision); end if;

  update public.board_checkpoints set revision = p_revision + 1,
    generation = p_generation + 1, payload = restored_payload where room_id = p_room;
  return jsonb_build_object('revision', p_revision + 1, 'generation', p_generation + 1);
end $$;

revoke all on function public.commit_board_version(uuid,uuid,bigint,bigint,text,jsonb,text[],uuid) from public, anon, authenticated;
grant execute on function public.commit_board_version(uuid,uuid,bigint,bigint,text,jsonb,text[],uuid) to service_role;
