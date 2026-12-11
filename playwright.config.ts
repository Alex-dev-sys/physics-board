import { defineConfig } from '@playwright/test'
import { cloudTestConfig } from './tests/cloud-test-config'
const cloud = process.env.RUN_CLOUD_INTEGRATION === '1'
if (cloud) cloudTestConfig()
const port = cloud ? 3107 : 3000
export default defineConfig({
  testDir: './tests',
  ...(cloud ? { testMatch: '**/*.integration.spec.ts', workers: 1 } : {}),
  use: { baseURL: 'http://localhost:' + port, viewport: { width: 1500, height: 1100 } },
  webServer: [
    { command: 'npm run dev -- --port ' + port, url: 'http://localhost:' + port, timeout: 120000, reuseExistingServer: !cloud },
    { command: 'npm run sync:dev', url: 'http://127.0.0.1:5858/health', timeout: 30000, reuseExistingServer: true },
  ],
})


