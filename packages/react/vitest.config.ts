import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

// The tests import the built packages, like an app would, so run `pnpm build` (core and react) first
export default defineConfig({
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({ launchOptions: { args: ['--js-flags=--expose-gc'] } }),
      instances: [{ browser: 'chromium' }],
    },
  },
})
