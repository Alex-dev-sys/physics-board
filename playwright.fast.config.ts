import { defineConfig } from '@playwright/test'

// Only specs that run in Node with fixtures. Keep browser and live cloud tests in the main config.
export default defineConfig({
  testDir: './tests',
  testMatch: [
    '**/physics-math.spec.ts',
    '**/release-review.spec.ts',
    '**/live-edits.spec.ts',
    '**/camera-follow.spec.ts',
    '**/cloud-file-upload.spec.ts',
    '**/cloud-generation.spec.ts',
    '**/cloud-leave.spec.ts',
    '**/cloud-merge.spec.ts',
    '**/cloud-roles.spec.ts',
    '**/cloud-versions.spec.ts',
  ],
  outputDir: './test-results/fast',
  workers: 2,
})
