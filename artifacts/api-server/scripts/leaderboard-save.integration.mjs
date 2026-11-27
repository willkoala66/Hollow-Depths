import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Pool } = pg;
const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = path.join(apiRoot, "dist", "index.mjs");

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required to run the isolated leaderboard test.");
}

const schemaName = `leaderboard_test_${process.pid}_${randomUUID().replaceAll("-", "")}`;
const quotedSchema = `"${schemaName}"`;
const adminPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
let schemaCreated = false;
let apiProcess;
let apiOutput = "";
let testPassed = false;

function captureOutput(chunk) {
  apiOutput = `${apiOutput}${chunk}`.slice(-4000);
}

async function getAvailablePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

async function waitForApi(origin) {
  const deadline = Date.now() + 15_000;
  let spawnError;
  apiProcess.once("error", (error) => {
    spawnError = error;
  });

  while (Date.now() < deadline) {
    if (spawnError) throw spawnError;
    if (apiProcess.exitCode !== null) {
      throw new Error(`API exited before becoming ready.\n${apiOutput}`);
    }
    try {
      const response = await fetch(`${origin}/api/healthz`, {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) return;
    } catch {
      // Keep polling while the child process starts.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(`API did not become ready in time.\n${apiOutput}`);
}

async function stopApi() {
  if (!apiProcess || apiProcess.exitCode !== null) return;
  await new Promise((resolve) => {
    const timeout = setTimeout(() => {
      apiProcess.kill("SIGKILL");
      resolve();
    }, 3000);
    apiProcess.once("exit", () => {
      clearTimeout(timeout);
      resolve();
    });
    apiProcess.kill("SIGTERM");
  });
}

async function countLeaderboardRows() {
  const result = await adminPool.query(
    `SELECT COUNT(*)::int AS count FROM ${quotedSchema}.leaderboard`,
  );
  return result.rows[0].count;
}

async function submitRun(origin, run) {
  return fetch(`${origin}/api/leaderboard`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(run),
  });
}

try {
  await adminPool.query(`CREATE SCHEMA ${quotedSchema}`);
  schemaCreated = true;
  await adminPool.query(`
    CREATE TABLE ${quotedSchema}.leaderboard (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      total_frames INTEGER NOT NULL,
      deaths INTEGER NOT NULL,
      hollow_frames INTEGER,
      sovereign_frames INTEGER,
      player_hp_at_hollow INTEGER,
      player_hp_at_sovereign INTEGER,
      player_hp_at_hunter INTEGER,
      hunter_frames INTEGER,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `);
  await adminPool.query(
    `INSERT INTO ${quotedSchema}.leaderboard (name, total_frames, deaths)
     VALUES ('Ahead', 100000, 0), ('Behind', 300000, 0)`,
  );

  const scopedDatabaseUrl = new URL(process.env.DATABASE_URL);
  scopedDatabaseUrl.searchParams.set("options", `-c search_path=${schemaName}`);
  const port = await getAvailablePort();
  const origin = `http://127.0.0.1:${port}`;

  apiProcess = spawn(process.execPath, [serverPath], {
    cwd: apiRoot,
    env: {
      ...process.env,
      DATABASE_URL: scopedDatabaseUrl.toString(),
      LOG_LEVEL: "silent",
      NODE_ENV: "production",
      PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  apiProcess.stdout.on("data", captureOutput);
  apiProcess.stderr.on("data", captureOutput);
  await waitForApi(origin);

  const submission = {
    name: "  Test Run  ",
    totalFrames: 200_000,
    deaths: 1,
    hollowFrames: 45_000,
    sovereignFrames: 70_000,
    playerHpAtHollow: 6,
    playerHpAtSovereign: 5,
    playerHpAtHunter: 4,
    hunterFrames: 90_000,
  };
  const saveResponse = await submitRun(origin, submission);
  assert.equal(saveResponse.status, 201, "a valid run should be saved");
  const savedEntry = await saveResponse.json();
  assert.deepEqual(
    {
      name: savedEntry.name,
      totalFrames: savedEntry.totalFrames,
      deaths: savedEntry.deaths,
      hollowFrames: savedEntry.hollowFrames,
      sovereignFrames: savedEntry.sovereignFrames,
      playerHpAtHollow: savedEntry.playerHpAtHollow,
      playerHpAtSovereign: savedEntry.playerHpAtSovereign,
      playerHpAtHunter: savedEntry.playerHpAtHunter,
      hunterFrames: savedEntry.hunterFrames,
    },
    {
      name: "Test Run",
      totalFrames: submission.totalFrames,
      deaths: submission.deaths,
      hollowFrames: submission.hollowFrames,
      sovereignFrames: submission.sovereignFrames,
      playerHpAtHollow: submission.playerHpAtHollow,
      playerHpAtSovereign: submission.playerHpAtSovereign,
      playerHpAtHunter: submission.playerHpAtHunter,
      hunterFrames: submission.hunterFrames,
    },
    "the response should contain the normalized saved run data",
  );
  assert.equal(savedEntry.rank, 2, "the run should rank between the fixtures");
  assert.equal(savedEntry.total, 3, "the total should include both fixtures");
  assert.ok(savedEntry.id, "the response should include the saved row id");

  const leaderboardResponse = await fetch(`${origin}/api/leaderboard`);
  assert.equal(leaderboardResponse.status, 200);
  const leaderboard = await leaderboardResponse.json();
  const persistedEntry = leaderboard.find((entry) => entry.id === savedEntry.id);
  assert.ok(persistedEntry, "a later leaderboard read should include the saved run");
  assert.equal(persistedEntry.totalFrames, submission.totalFrames);
  assert.equal(persistedEntry.name, "Test Run");

  const legacySubmission = {
    name: "Legacy Run",
    totalFrames: 120_000,
    deaths: 2,
  };
  const legacyResponse = await submitRun(origin, legacySubmission);
  assert.equal(
    legacyResponse.status,
    201,
    "a run omitting optional milestone fields should remain accepted",
  );

  const invalidRuns = [
    {
      ...submission,
      name: "Milestone After Finish",
      hollowFrames: submission.totalFrames + 1,
    },
    {
      ...submission,
      name: "Milestones Out Of Order",
      sovereignFrames: submission.hollowFrames - 1,
    },
    {
      ...submission,
      name: "Impossible HP",
      playerHpAtHollow: 8,
    },
    {
      ...submission,
      name: "HP Without Milestone",
      hollowFrames: null,
    },
    {
      ...submission,
      name: "Too Many Deaths",
      deaths: Math.floor(submission.totalFrames / 90) + 1,
    },
    {
      ...submission,
      name: "Frames Outside Database Range",
      totalFrames: 2_147_483_648,
    },
  ];

  for (const invalidRun of invalidRuns) {
    const beforeCount = await countLeaderboardRows();
    const response = await submitRun(origin, invalidRun);
    assert.equal(response.status, 400, `${invalidRun.name} should be rejected`);
    const body = await response.json();
    assert.equal(body.error, "Invalid run statistics");
    assert.equal(
      await countLeaderboardRows(),
      beforeCount,
      `${invalidRun.name} must not be persisted`,
    );
  }

  testPassed = true;
} finally {
  try {
    await stopApi();
  } finally {
    try {
      if (schemaCreated) {
        await adminPool.query(`DROP SCHEMA ${quotedSchema} CASCADE`);
      }
    } finally {
      await adminPool.end();
    }
  }
}

if (testPassed) console.log("Leaderboard save integration test passed in an isolated schema.");
