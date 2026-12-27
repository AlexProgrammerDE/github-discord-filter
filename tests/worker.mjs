import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { Miniflare, Response } from "miniflare";

const secret = randomUUID();
const webhook = "https://discord.com/api/webhooks/123/fake_token-1";
const deliveries = [];
let status = 204;
const root = resolve(".cloudflare/output/v1/workers/default");
const { name, compatibilityDate, manifest } = JSON.parse(
  readFileSync(root + "/worker.config.json"),
);
const modules = { [manifest.mainModule]: { type: "esm" }, ...manifest.modules };
for (const [file, spec] of Object.entries(modules))
  spec.contents = readFileSync(root + "/bundle/" + file, spec.type === "esm" ? "utf8" : null);
const worker = new Miniflare({
  cf: false,
  logRequests: false,
  workers: [
    {
      config: {
        name,
        compatibilityDate,
        manifest: { mainModule: manifest.mainModule, modulesRoot: root + "/bundle", modules },
        env: { GITHUB_WEBHOOK_SECRET: { type: "text", value: secret } },
      },
      dev: {
        outboundService: {
          type: "fetcher",
          async handler(request) {
            deliveries.push({
              url: request.url,
              method: request.method,
              event: request.headers.get("X-GitHub-Event"),
              signature: request.headers.get("X-Hub-Signature-256"),
              body: await request.text(),
            });
            return new Response(null, { status });
          },
        },
      },
    },
  ],
});

async function send(event, data, target = webhook, key = secret) {
  const body = JSON.stringify(data, null, 2);
  const digest = createHmac("sha256", key).update(body).digest("hex");
  const url = new URL("https://worker.example/github");
  url.searchParams.set("target", target);
  const response = await worker.dispatchFetch(url, {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/json",
      "X-GitHub-Event": event,
      "X-Hub-Signature-256": "sha256=" + digest,
    },
  });
  return response.status;
}

test("GitHub deliveries", async (t) => {
  t.after(() => worker.dispose());
  const renovate = { sender: { login: "renovate[bot]" } };
  const branch = { ...renovate, ref: "refs/heads/renovate/example" };
  await t.test("rejects invalid signatures and destinations", async () => {
    assert.equal(await send("issues", {}, webhook, "wrong"), 401);
    for (const url of [
      "https://discord.com.evil.example/api/webhooks/123/token",
      webhook + "/messages/123",
      webhook + "?wait=true",
      webhook + "%2Ffoo",
    ]) {
      assert.equal(await send("issues", {}, url), 400);
    }
    assert.equal(deliveries.length, 0);
  });
  await t.test("acknowledges noise without contacting Discord", async () => {
    assert.equal(await send("ping", {}), 204);
    for (const event of ["check_run", "check_suite"]) {
      for (const action of ["requested", "in_progress", "rerequested"]) {
        assert.equal(await send(event, { action, [event]: { conclusion: null } }), 204);
      }
      for (const conclusion of ["success", "skipped", "cancelled", "neutral"]) {
        assert.equal(await send(event, { action: "completed", [event]: { conclusion } }), 204);
      }
    }
    assert.equal(await send("push", branch), 204);
    for (const flag of ["created", "deleted", "forced"]) {
      assert.equal(await send("push", { ...renovate, ref: "refs/heads/deps", [flag]: true }), 204);
    }
    for (const event of ["create", "delete"]) {
      assert.equal(await send(event, { ...renovate, ref_type: "branch" }), 204);
    }
    assert.equal(deliveries.length, 0);
  });
  await t.test("preserves accepted payloads and omits the signature", async () => {
    for (const [event, data] of [
      ["check_run", { action: "completed", check_run: { conclusion: "failure" } }],
      ["check_suite", { action: "completed", check_suite: { conclusion: "timed_out" } }],
      ["push", { forced: true, ref: branch.ref, sender: { login: "human" } }],
      ["push", { ...renovate, ref: "refs/heads/main" }],
      ["push", { ...renovate, ref: "refs/tags/renovate/example", created: true }],
      ["create", { ...renovate, ref_type: "tag" }],
      ["pull_request", { ...renovate, action: "opened" }],
      ["issues", { title: "Test 🦀" }],
    ]) {
      const destination = event === "issues" ? webhook : webhook + "/github";
      assert.equal(await send(event, data, destination), 204);
      assert.equal(deliveries.length, 1);
      assert.deepEqual(deliveries.shift(), {
        url: webhook + "/github",
        method: "POST",
        event,
        signature: null,
        body: JSON.stringify(data, null, 2),
      });
    }
  });
  await t.test("reports failed deliveries", async () => {
    status = 429;
    assert.equal(await send("issues", {}), 502);
    assert.equal(deliveries.shift().url, webhook + "/github");
  });
});
