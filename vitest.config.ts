import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";

// Two tests call every compatibility operation from a specification that is not
// part of the repository (packages/server/tests/compat.test.ts), so CI covers less.
const hasSpec = existsSync(new URL("./tmp/compat-openapi.json", import.meta.url));

export default defineConfig({
  test: {
    projects: ["packages/*"],
    // `pnpm test:coverage` (CI) fails when coverage of the engine drops below these.
    coverage: {
      provider: "v8",
      include: ["packages/server/src/**/*.ts", "packages/core/src/**/*.ts", "packages/i18n/src/**/*.ts"],
      reporter: ["text-summary"],
      thresholds: hasSpec
        ? { statements: 77, branches: 61, functions: 80, lines: 81 }
        : { statements: 75, branches: 60, functions: 74, lines: 78 },
    },
  },
});
