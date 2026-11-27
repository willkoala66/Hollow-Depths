import { Router, type IRouter } from "express";
import { db, leaderboardTable } from "@workspace/db";
import { asc, count, desc, sql, type SQL } from "drizzle-orm";
import { z } from "zod";

const router: IRouter = Router();

const leaderboardSort = [
  { key: "totalFrames", column: leaderboardTable.totalFrames, direction: "asc" },
  { key: "deaths", column: leaderboardTable.deaths, direction: "asc" },
  { key: "playerHpAtHunter", column: leaderboardTable.playerHpAtHunter, direction: "desc" },
  { key: "playerHpAtSovereign", column: leaderboardTable.playerHpAtSovereign, direction: "desc" },
  { key: "playerHpAtHollow", column: leaderboardTable.playerHpAtHollow, direction: "desc" },
  { key: "hollowFrames", column: leaderboardTable.hollowFrames, direction: "asc" },
  { key: "sovereignFrames", column: leaderboardTable.sovereignFrames, direction: "asc" },
  { key: "createdAt", column: leaderboardTable.createdAt, direction: "asc" },
] as const;

const MAX_DATABASE_INTEGER = 2_147_483_647;
const MAX_PLAYER_HP = 7; // Five base HP plus the two Heart Vessels in the game world.
const DEATH_RESPAWN_FRAMES = 90;

function entriesAheadOf(entry: typeof leaderboardTable.$inferSelect): SQL {
  const conditions: SQL[] = [];
  const equalPrefix: SQL[] = [];

  for (const { key, column, direction } of leaderboardSort) {
    const value = entry[key];
    const precedes =
      direction === "asc"
        ? value === null
          ? sql`${column} IS NOT NULL`
          : sql`${column} < ${value}`
        : value === null
          ? undefined
          : sql`(${column} IS NULL OR ${column} > ${value})`;

    if (precedes) {
      conditions.push(
        sql`(${sql.join([...equalPrefix, precedes], sql` AND `)})`,
      );
    }
    equalPrefix.push(sql`${column} IS NOT DISTINCT FROM ${value}`);
  }

  return sql.join(conditions, sql` OR `);
}

const insertSchema = z.object({
  name: z.string().min(1).max(32).trim(),
  totalFrames: z.number().int().positive().max(MAX_DATABASE_INTEGER),
  deaths: z.number().int().min(0).max(MAX_DATABASE_INTEGER),
  hollowFrames: z.number().int().positive().max(MAX_DATABASE_INTEGER).nullable().optional(),
  sovereignFrames: z.number().int().positive().max(MAX_DATABASE_INTEGER).nullable().optional(),
  playerHpAtHollow: z.number().int().min(0).max(MAX_PLAYER_HP).nullable().optional(),
  playerHpAtSovereign: z.number().int().min(0).max(MAX_PLAYER_HP).nullable().optional(),
  playerHpAtHunter: z.number().int().min(0).max(MAX_PLAYER_HP).nullable().optional(),
  hunterFrames: z.number().int().positive().max(MAX_DATABASE_INTEGER).nullable().optional(),
}).superRefine((run, context) => {
  // These checks reject contradictions, but client-submitted browser gameplay
  // stats cannot prove that a run actually happened.
  const milestones = [
    {
      name: "Hollow",
      frame: run.hollowFrames,
      frameField: "hollowFrames",
      hp: run.playerHpAtHollow,
      hpField: "playerHpAtHollow",
    },
    {
      name: "Sovereign",
      frame: run.sovereignFrames,
      frameField: "sovereignFrames",
      hp: run.playerHpAtSovereign,
      hpField: "playerHpAtSovereign",
    },
    {
      name: "Hunter",
      frame: run.hunterFrames,
      frameField: "hunterFrames",
      hp: run.playerHpAtHunter,
      hpField: "playerHpAtHunter",
    },
  ] as const;

  let previousMilestone: { name: string; frame: number } | undefined;
  for (const milestone of milestones) {
    if (milestone.frame != null) {
      if (milestone.frame > run.totalFrames) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [milestone.frameField],
          message: `${milestone.name} must occur no later than the final run time.`,
        });
      }
      if (previousMilestone && milestone.frame <= previousMilestone.frame) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [milestone.frameField],
          message: `${milestone.name} must occur after ${previousMilestone.name}.`,
        });
      }
      previousMilestone = { name: milestone.name, frame: milestone.frame };
    }

    if (milestone.hp != null && milestone.frame == null) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [milestone.hpField],
        message: `${milestone.name} HP requires its milestone time.`,
      });
    }
  }

  if (run.deaths > Math.floor(run.totalFrames / DEATH_RESPAWN_FRAMES)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["deaths"],
      message: "Death count is too high for the recorded run time.",
    });
  }
});

router.get("/leaderboard", async (req, res) => {
  try {
    const entries = await db
      .select()
      .from(leaderboardTable)
      .orderBy(
        ...leaderboardSort.map(({ column, direction }) =>
          direction === "asc" ? asc(column) : desc(column),
        ),
      )
      .limit(10);
    res.json(entries);
  } catch (err) {
    req.log.error({ err }, "Failed to fetch leaderboard");
    res.status(500).json({ error: "Failed to fetch leaderboard" });
  }
});

router.post("/leaderboard", async (req, res) => {
  const result = insertSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({
      error: "Invalid run statistics",
      issues: result.error.issues,
    });
    return;
  }
  try {
    const [entry] = await db
      .insert(leaderboardTable)
      .values(result.data)
      .returning();
    const [{ rankAbove, total }] = await db
      .select({
        rankAbove: sql<number>`count(*) filter (where ${entriesAheadOf(entry)})`.mapWith(Number),
        total: count(),
      })
      .from(leaderboardTable);
    res.status(201).json({ ...entry, rank: rankAbove + 1, total: Number(total) });
  } catch (err) {
    req.log.error({ err }, "Failed to insert leaderboard entry");
    res.status(500).json({ error: "Failed to save entry" });
  }
});

export default router;
