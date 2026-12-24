import { createClient, type SupabaseClient } from '@supabase/supabase-js'

let browserClient: SupabaseClient | undefined

/** The publishable key identifies the app; authorization is enforced by RLS. */
export function getCloudClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  if (!url || !key) throw new Error('Облачное хранилище не настроено')
  return browserClient ??= createClient(url, key)
}

const pendingSessions = new WeakMap<SupabaseClient, Promise<void>>()
export async function ensureAnonymousSession(client = getCloudClient()): Promise<void> {
  const existing = pendingSessions.get(client)
  if (existing) return existing
  const pending = (async () => {
    const signIn = async () => {
      const { data, error } = await client.auth.getSession()
      if (error) throw error
      if (data.session) return
      const result = await client.auth.signInAnonymously()
      if (result.error?.status === 429) throw new Error('Слишком много новых участников из одной сети. Попробуйте позже или подключитесь через другую сеть.')
      if (result.error) throw new Error('Не удалось войти в комнату. Проверьте, включён ли анонимный вход в Supabase.')
    }
    // Tabs share the stored session. Two first sign-ins at once would replace
    // one account with the other and lose the rights of its owner.
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
    await (locks ? locks.request('physics-board-sign-in', signIn) : signIn())
  })().finally(() => { pendingSessions.delete(client) })
  pendingSessions.set(client, pending)
  return pending
}
