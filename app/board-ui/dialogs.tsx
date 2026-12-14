'use client'
import { X } from 'lucide-react'
import type { CloudProblem } from '../cloud/update-log'

export function ShareDialog({ link, roleKnown = false, close, notify }: { link: string; roleKnown?: boolean; close: () => void; notify: (message: string) => void }) {
 return <div className="modal-backdrop" onClick={close}>
  <section className="share-dialog" role="dialog" aria-modal="true" aria-label="Пригласить на доску" onClick={e => e.stopPropagation()}>
   <div className="formula-heading"><h2>Пригласить на доску</h2><button aria-label="Закрыть" onClick={close}><X size={18}/></button></div>
   <p>{roleKnown ? 'Это ссылка, по которой вошли вы. Что смогут участники, решает преподаватель — владелец доски.' : 'Любой, у кого есть ссылка, сможет открыть эту доску.'}</p>
   <input aria-label="Ссылка на доску" readOnly value={link} onFocus={e => e.currentTarget.select()}/>
   {['localhost', '127.0.0.1'].includes(location.hostname) && <p>Сейчас адрес ведёт на этот компьютер. Для доступа с других устройств нужно опубликовать приложение.</p>}
   <div className="formula-actions">
    <button onClick={close}>Закрыть</button>
    <button className="primary" onClick={() => { void navigator.clipboard?.writeText(link).then(() => notify('Ссылка скопирована')).catch(() => notify('Скопируйте ссылку из поля')) }}>Копировать ссылку</button>
   </div>
  </section>
 </div>
}

export type LeaveTarget = 'workspace' | 'personal'
export type LeaveState = { target: LeaveTarget; phase: 'saving' | 'problem'; problem?: CloudProblem | 'uploads'; files: string[]; localSaved: boolean; localFailed?: boolean }

const leaveProblems: Record<CloudProblem | 'uploads', { title: string; text: string }> = {
 offline: { title: 'Нет соединения с облаком', text: 'Последние изменения ещё не отправлены. Для синхронизации откройте комнату снова с подключением к сети.' },
 denied: { title: 'Комната не принимает изменения', text: 'Доступ к комнате закрыт или вход в этом браузере устарел.' },
 'too-large': { title: 'Доска больше облачного лимита', text: 'Облако не может сохранить доску такого размера. Сохраните копию на устройстве и продолжите занятие в новой доске.' },
 invalid: { title: 'Облако не приняло изменения', text: 'Сервер отклонил последние правки. Сохраните копию на устройстве, чтобы ничего не потерять.' },
 uploads: { title: 'Не все файлы загружены', text: 'После выхода эти файлы могут оказаться недоступны. Останьтесь на доске, чтобы завершить загрузку или добавить их заново.' },
}

export function LeaveDialog({ state, copying, stay, retry, leave, saveCopy }: {
 state: LeaveState; copying: boolean; stay: () => void; retry: () => void; leave: () => void; saveCopy: () => void
}) {
 if (state.phase === 'saving') return <div className="room-creating" role="status">Сохраняем последние изменения…</div>
 const problem = leaveProblems[state.problem ?? 'offline']
 const canCopy = state.problem === 'too-large' || state.problem === 'invalid'
 return <div className="modal-backdrop" onClick={stay}>
  <section className="share-dialog leave-dialog" role="alertdialog" aria-modal="true" aria-label={problem.title} onClick={e => e.stopPropagation()}>
   <div className="formula-heading"><h2>{problem.title}</h2><button aria-label="Закрыть" onClick={stay}><X size={18}/></button></div>
   <p>{problem.text}</p>
   {state.files.length > 0 && <>
    <p>{state.problem === 'uploads' ? 'Не загружены:' : 'Эти файлы не сохранены и пропадут после выхода:'}</p>
    <ul className="leave-files">{state.files.map((name, index) => <li key={index}>{name}</li>)}</ul>
   </>}
   {state.localFailed ? <p role="alert">Не удалось записать локальную копию. Оставьте вкладку открытой, проверьте свободное место и повторите попытку.</p>
    : state.problem !== 'uploads' && <p role="status">{state.localSaved ? 'Копия сохранена в этом браузере.' : 'Сохраняем копию в этом браузере…'}</p>}
   <div className="formula-actions">
    <button autoFocus onClick={stay}>Остаться</button>
    {state.problem !== 'uploads' && <button onClick={retry}>Повторить</button>}
    {canCopy && <button disabled={copying} onClick={saveCopy}>{copying ? 'Сохранение…' : 'Сохранить копию'}</button>}
    <button className="primary" disabled={!state.localSaved} onClick={leave}>{state.problem === 'uploads' ? 'Выйти без этих файлов' : 'Выйти с локальной копией'}</button>
   </div>
  </section>
 </div>
}

/** The server rebuilt the board while this browser had edits that clashed with someone else's. */
export function ConflictDialog({ count, copying, close, saveCopy }: { count: number; copying: boolean; close: () => void; saveCopy: () => void }) {
 return <div className="modal-backdrop" onClick={close}>
  <section className="share-dialog" role="alertdialog" aria-modal="true" aria-label="Правки не совпали" onClick={e => e.stopPropagation()}>
   <div className="formula-heading"><h2>Правки не совпали</h2><button aria-label="Закрыть" onClick={close}><X size={18}/></button></div>
   <p>Пока ваши изменения ждали отправки, другой участник изменил те же объекты ({count}). На доске оставлен вариант из облака.</p>
   <p>Ваш вариант можно сохранить в отдельной личной доске на этом устройстве. Облачная доска при этом не изменится.</p>
   <div className="formula-actions">
    <button onClick={close}>Оставить как есть</button>
    <button className="primary" disabled={copying} onClick={saveCopy}>{copying ? 'Сохранение…' : 'Сохранить мой вариант'}</button>
   </div>
  </section>
 </div>
}
