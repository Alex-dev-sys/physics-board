import { appendFileSync } from 'node:fs'
import type { Page } from '@playwright/test'

export function cloudTestConfig() {
 const url = process.env.CLOUD_TEST_URL?.replace(/\/$/, '')
 const key = process.env.CLOUD_TEST_KEY
 if (process.env.RUN_CLOUD_INTEGRATION !== '1' || !url || !key ||
     url !== process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, '') ||
     key !== process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || !process.env.SUPABASE_SECRET_KEY ||
     process.env.TEST_BASE_URL || key.startsWith('sb_secret_')) {
  throw new Error('Set matching test-only Supabase variables in the terminal and unset TEST_BASE_URL.')
 }
 const target = new URL(url)
 if (target.origin !== url || target.hostname.replace(/\.+$/, '') === 'kiqgwzigmubtcyuxojyh.supabase.co' ||
     (target.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(target.hostname))) {
  throw new Error('Cloud tests require a separate test project or a local Supabase instance.')
 }
 return { url, key }
}

const recorded = new Set<string>()
export function recordCloudUser(id: string) {
 const { url } = cloudTestConfig()
 if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Invalid test user ID')
 if (recorded.has(id)) return
 appendFileSync('.cloud-test-users.jsonl', JSON.stringify({ project: new URL(url).host, id, created: new Date().toISOString() }) + '\n')
 recorded.add(id)
}

export async function watchCloudSignups(page: Page) {
 const { url, key } = cloudTestConfig()
 await page.route('**/auth/v1/signup*', async route => {
  const request = route.request()
  if (new URL(request.url()).origin !== url || request.headers().apikey !== key) {
   await route.abort()
   throw new Error('Unexpected Supabase signup target')
  }
  const response = await route.fetch({ maxRedirects: 0 })
  if (response.ok()) recordCloudUser((await response.json()).user.id)
  await route.fulfill({ response })
 })
}
