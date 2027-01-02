import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    reporters: ["default", "./test/skip-summary.ts"],
    globalSetup: ['./test/temporary-root.ts'],
    setupFiles: ['./test/isolated-home.ts'],
    include: ['test/**/*.test.ts'],
    testTimeout: 15000,
  },
})
