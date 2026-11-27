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
  totalFrames: z.number().int().positive(),
  deaths: z.number().int().min(0),
  hollowFrames: z.number().int().positive().nullable().optional(),
  sovereignFrames: z.number().int().positive().nullable().optional(),
  playerHpAtHollow: z.number().int().min(0).nullable().optional(),
  playerHpAtSovereign: z.number().int().min(0).nullable().optional(),
  playerHpAtHunter: z.number().int().min(0).nullable().optional(),
  hunterFrames: z.number().int().positive().nullable().optional(),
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
    res.status(400).json({ error: "Invalid data", issues: result.error.issues });
    return;
  }
  try {
    const [entry] = await db
      .insert(leaderboardTable)
      .values(result.data)
      .returning();
    const [{ rankAbove }] = await db
      .select({ rankAbove: count() })
      .from(leaderboardTable)
      .where(entriesAheadOf(entry));
    const [{ total }] = await db
      .select({ total: count() })
      .from(leaderboardTable);
    res.status(201).json({ ...entry, rank: Number(rankAbove) + 1, total: Number(total) });
  } catch (err) {
    req.log.error({ err }, "Failed to insert leaderboard entry");
    res.status(500).json({ error: "Failed to save entry" });
  }
});

export default router;
