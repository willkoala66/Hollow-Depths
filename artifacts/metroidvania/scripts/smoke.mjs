import assert from "node:assert/strict";

const configuredBaseUrl = new URL(
  process.env.SMOKE_BASE_URL ?? "http://localhost:80",
);

assert.ok(
  ["http:", "https:"].includes(configuredBaseUrl.protocol),
  "SMOKE_BASE_URL must use HTTP or HTTPS.",
);
assert.equal(
  configuredBaseUrl.pathname,
  "/",
  "SMOKE_BASE_URL must be an origin without a path.",
);
assert.equal(
  configuredBaseUrl.search,
  "",
  "SMOKE_BASE_URL must not include a query.",
);
assert.equal(
  configuredBaseUrl.hash,
  "",
  "SMOKE_BASE_URL must not include a fragment.",
);

const origin = configuredBaseUrl.origin;

async function request(path, init = {}) {
  return fetch(new URL(path, origin), {
    ...init,
    signal: AbortSignal.timeout(10_000),
  });
}

const gameResponse = await request("/");
assert.equal(
  gameResponse.status,
  200,
  "the game root should respond with HTTP 200",
);
assert.match(
  gameResponse.headers.get("content-type") ?? "",
  /text\/html/i,
  "the game root should serve HTML",
);
assert.match(
  await gameResponse.text(),
  /<title>\s*Hollow Depths\s*<\/title>/i,
  "the game root should contain the Hollow Depths page",
);

const healthResponse = await request("/api/healthz");
assert.equal(
  healthResponse.status,
  200,
  "the API health route should respond with HTTP 200",
);
const health = await healthResponse.json();
assert.equal(health.status, "ok", "the API health route should report ok");

const leaderboardResponse = await request("/api/leaderboard");
assert.equal(
  leaderboardResponse.status,
  200,
  "the leaderboard route should respond with HTTP 200",
);
assert.ok(
  Array.isArray(await leaderboardResponse.json()),
  "the leaderboard route should return a JSON array",
);

const invalidSubmissionResponse = await request("/api/leaderboard", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "" }),
});
assert.equal(
  invalidSubmissionResponse.status,
  400,
  "an invalid leaderboard submission should be rejected with HTTP 400",
);
const invalidSubmission = await invalidSubmissionResponse.json();
assert.equal(
  invalidSubmission.error,
  "Invalid data",
  "the invalid submission should be rejected by request validation",
);

console.log(
  `Smoke check passed through ${origin}: game root, API health, leaderboard read, and invalid submission rejection.`,
);
