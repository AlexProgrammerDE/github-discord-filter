# GitHub Discord Filter

Send GitHub events to Discord through a stateless Rust Worker. Each GitHub webhook supplies its own URL-encoded Discord destination. The Worker forwards the original JSON to Discord's GitHub endpoint, so Discord still formats the messages.

The Worker ignores these events and returns HTTP 204.

- GitHub ping events
- Check runs and suites before completion, or with a success, skipped, neutral, or cancelled result
- Branch creation, deletion, and force pushes by `renovate[bot]`
- Ordinary pushes by `renovate[bot]` to `renovate/*` branches

Failures, timeouts, human force pushes, and Renovate pull requests pass through. Subscribe only to [events Discord supports](https://docs.discord.com/developers/resources/webhook#execute-githubcompatible-webhook). For CI, select **Check runs** or **Check suites**. Select only suites for fewer alerts.

## Test locally

Install Rust with rustup, Bun, and Node.js 24. Run these commands from the repository root.

```sh
rustup target add wasm32-unknown-unknown
cargo install worker-build --version "$(bun -p 'require("./Cargo.toml").dependencies.worker')" --locked
bun install --frozen-lockfile
cargo fmt --check
cargo clippy --locked --target wasm32-unknown-unknown -- -D warnings
bun run test
```

The same checks run on pull requests and pushes to `main`. The tests build the Worker and run it in Miniflare. A local handler intercepts outbound requests. Use sample events in [the delivery tests](tests/worker.mjs) when changing a filter or the forwarded payload. No Cloudflare credentials or Discord webhook are required.

## Deploy

Run `bun run deploy` to build and publish the Worker with `cf deploy --prebuilt`.

Set the Worker secret `GITHUB_WEBHOOK_SECRET` to a random value in the Cloudflare dashboard. Use the same value for each GitHub webhook that calls this deployment. The Worker rejects requests if the secret is missing. For local development, set it in `.dev.vars` and run `bun run dev`.

## Connect a repository or organization

1. Copy the Discord webhook URL. Use the standard `https://discord.com/api/webhooks/ID/TOKEN` format. A final `/github` is optional. Query parameters are unsupported.
2. URL-encode the Discord URL locally. Append it to the Worker URL as the `target` parameter.
3. In GitHub, open **Settings → Webhooks → Add webhook**. Paste the complete URL into **Payload URL**.
4. Choose `application/json`, enter the shared secret, and select events.
5. Check **Recent Deliveries** for a 204 response to the ping. Redeliver a failed check to test Discord delivery.

Example with a fake token

```text
https://github-discord-filter.example.workers.dev/github?target=https%3A%2F%2Fdiscord.com%2Fapi%2Fwebhooks%2F123%2Ffake_token
```

Keep the entire payload URL private. URL encoding leaves the Discord token readable. The project disables Worker observability, but other systems can still record URLs. GitHub signs the request body only. Use separate deployments for organizations that cannot share a secret.

The Worker returns 502 if Discord rejects a delivery or redirects the request. It does not store or retry deliveries.
