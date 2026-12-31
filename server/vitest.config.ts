import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globalSetup: ['./test/temporary-root.ts'],
    setupFiles: ['./test/isolated-home.ts'],
    include: ['test/**/*.test.ts'],
    testTimeout: 15000,
  },
})
