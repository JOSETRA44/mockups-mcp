import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  timeout: 180_000,
  // Every test drives real GPU rendering and headless renderers; more parallelism only adds contention.
  // CI runners have no GPU: WebGL falls back to SwiftShader on the CPU, so two workers just split the
  // same cores and make every frame 2-4× slower and erratic (0.2-1.1 s per 540×960 frame measured).
  // One worker there gives each test the whole machine for about the same total time.
  workers: process.env.CI ? 1 : 2,
  use: {
    baseURL: 'http://localhost:5199',
    channel: 'chrome', // real Chrome: GPU WebGL + proprietary H.264 encoder
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  },
  webServer: {
    command: 'npx vite --port 5199 --strictPort',
    url: 'http://localhost:5199',
    // Local-mode tests must never talk to a real Unicali server that happens to be running.
    env: { UNICALI_API: 'off' },
    reuseExistingServer: false,
  },
})
