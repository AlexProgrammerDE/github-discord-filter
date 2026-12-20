import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./build/index.js" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "github-discord-filter",
    compatibilityDate: "2026-07-23",
    entrypoint,
    env: { GITHUB_WEBHOOK_SECRET: bindings.secret() },
    // The request URL contains the Discord webhook token.
    observability: { enabled: false },
  },
});
