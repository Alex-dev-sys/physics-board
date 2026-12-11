'use client'
import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { createCloudInvite, listCloudMembers, removeCloudMember, revokeCloudInvite, setCloudMemberRole, type CloudMember } from '../cloud/rooms'

type InviteRole = 'viewer' | 'editor'
type Links = Partial<Record<InviteRole, string>>

const linksKey = (room: string) => 'physics-board-invites-' + room
function savedLinks(room: string, editorToken: string): Links {
 try {
  const value = JSON.parse(localStorage.getItem(linksKey(room)) ?? '{}') as Links
  // The link the room was created with gives edit rights, as before roles existed.
  return { editor: editorToken, ...value }
 } catch {
  return { editor: editorToken }
 }
}
function storeLinks(room: string, links: Links) {
 try { localStorage.setItem(linksKey(room), JSON.stringify(links)) } catch { /* Storage may be unavailable. */ }
}

/** The owner picks the role first, then copies the link for it; members can be changed or removed. */
export function OwnerShareDialog({ room, editorToken, linkFor, close, notify }: {
 room: string; editorToken: string; linkFor: (token: string) => string; close: () => void; notify: (message: string) => void
}) {
 const [role, setRole] = useState<InviteRole>('viewer')
 const [links, setLinks] = useState<Links>(() => savedLinks(room, editorToken))
 const [members, setMembers] = useState<CloudMember[] | null>(null)
 const [busy, setBusy] = useState(false)
 const [problem, setProblem] = useState('')
 const token = links[role]
 const link = token ? linkFor(token) : ''

 const loadMembers = () => { void listCloudMembers(room).then(setMembers).catch(() => setProblem('Не удалось загрузить участников')) }
 useEffect(loadMembers, [room])

 const run = async (action: () => Promise<void>) => {
  setBusy(true)
  setProblem('')
  try { await action() } catch (error) { setProblem(error instanceof Error ? error.message : 'Не получилось') } finally { setBusy(false) }
 }
 const update = (next: Links) => { setLinks(next); storeLinks(room, next) }
 const create = () => run(async () => update({ ...links, [role]: await createCloudInvite(room, role) }))
 const revoke = () => run(async () => {
  await revokeCloudInvite(room, role)
  // An empty value survives JSON serialization and suppresses the legacy fallback.
  update({ ...links, [role]: '' })
  notify('Ссылка отозвана: по ней больше нельзя войти')
 })

 return <div className="modal-backdrop" onClick={close}>
  <section className="share-dialog owner-share" role="dialog" aria-modal="true" aria-label="Пригласить на доску" onClick={e => e.stopPropagation()}>
   <div className="formula-heading"><h2>Пригласить на доску</h2><button aria-label="Закрыть" onClick={close}><X size={18}/></button></div>
   <fieldset className="role-choice">
    <legend>Что смогут участники по ссылке</legend>
    <label><input type="radio" name="invite-role" checked={role === 'viewer'} onChange={() => setRole('viewer')}/> Только смотреть</label>
    <label><input type="radio" name="invite-role" checked={role === 'editor'} onChange={() => setRole('editor')}/> Рисовать и добавлять файлы</label>
   </fieldset>
   {link
    ? <input aria-label={role === 'viewer' ? 'Ссылка для просмотра' : 'Ссылка для редактирования'} readOnly value={link} onFocus={e => e.currentTarget.select()}/>
    : <p>Ссылки для этой роли пока нет или она отозвана.</p>}
   <div className="formula-actions">
    {link && <button disabled={busy} onClick={() => void revoke()}>Отозвать ссылку</button>}
    <button disabled={busy} onClick={() => void create()}>{link ? 'Новая ссылка' : 'Создать ссылку'}</button>
    <button className="primary" disabled={!link} onClick={() => { void navigator.clipboard?.writeText(link).then(() => notify('Ссылка скопирована')).catch(() => notify('Скопируйте ссылку из поля')) }}>Копировать ссылку</button>
   </div>
   <h3 className="members-title">Участники</h3>
   {members === null ? <p role="status">Загрузка…</p> : <ul className="member-list">
    {members.map((member, index) => <li key={member.userId}>
     <span>{member.you ? 'Вы (владелец)' : `Участник ${index + 1}`}</span>
     {!member.you && <>
      <select aria-label={`Права участника ${index + 1}`} value={member.role} disabled={busy} onChange={event => void run(async () => { await setCloudMemberRole(room, member.userId, event.target.value as InviteRole); loadMembers() })}>
       <option value="viewer">Просмотр</option>
       <option value="editor">Редактирование</option>
      </select>
      <button disabled={busy} onClick={() => void run(async () => { await removeCloudMember(room, member.userId); loadMembers() })}>Закрыть доступ</button>
     </>}
    </li>)}
   </ul>}
   {problem && <p role="alert">{problem}</p>}
   <p className="owner-note">Права владельца привязаны к анонимному входу в этом браузере. После очистки данных ссылка их не вернёт. Отзыв ссылки запрещает новые входы. Кнопка «Закрыть доступ» блокирует текущую учётную запись участника. Чтобы он не вошёл из другого браузера, смените ссылки. Скачанные файлы останутся на его устройстве.</p>
  </section>
 </div>
}
