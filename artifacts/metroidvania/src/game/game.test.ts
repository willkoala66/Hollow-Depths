import assert from "node:assert/strict";
import test from "node:test";
import { TILE } from "./constants";
import { createGame, updateGame, type GameState } from "./game";
import { createInputState } from "./input";

function transitionTo(g: GameState, roomId: string) {
  g.transition = {
    to: roomId,
    toX: 2 * TILE,
    toY: 13 * TILE,
    facing: "right",
    progress: 0,
    phase: "out",
  };

  // Run the fade-out, room change, and fade-in through the regular update path.
  for (let frame = 0; frame < 26; frame++) {
    updateGame(g, createInputState());
  }
  assert.equal(g.currentRoomId, roomId);
  assert.equal(g.transition, null);
}

test("the hunter appears on the first entry into Sublayer 2", () => {
  const g = createGame();

  transitionTo(g, "sl2_entry");

  assert.ok(g.hunter);
  assert.equal(g.hunter.roomId, "sl2_pierce_shrine");
  assert.ok(g.hunterAppearTimer > 0);
});

test("a fresh game can meet the hunter again after the previous run's defeat", () => {
  const previousRun = createGame();
  transitionTo(previousRun, "sl2_entry");
  previousRun.hunterDefeated = true;
  previousRun.hunter = null;

  const freshRun = createGame();
  assert.equal(freshRun.hunterDefeated, false);

  transitionTo(freshRun, "sl2_entry");

  assert.ok(freshRun.hunter);
  assert.equal(freshRun.hunter.roomId, "sl2_pierce_shrine");
  assert.ok(freshRun.hunterAppearTimer > 0);
});

test("the defeated hunter stays gone after leaving and re-entering Sublayer 2", () => {
  const g = createGame();
  transitionTo(g, "sl2_entry");

  // Match the state left by the hunter's defeat handler.
  g.hunterDefeated = true;
  g.hunter = null;

  transitionTo(g, "antechamber");
  transitionTo(g, "sl2_entry");

  assert.equal(g.hunterDefeated, true);
  assert.equal(g.hunter, null);
});

test("the hunter stays gone after player death and respawn", () => {
  const g = createGame();
  transitionTo(g, "sl2_entry");
  g.hunterDefeated = true;
  g.hunter = null;
  g.player.alive = false;
  g.player.deathTimer = 1;

  updateGame(g, createInputState());

  assert.equal(g.player.alive, true);
  assert.equal(g.deaths, 1);
  assert.equal(g.hunterDefeated, true);
  assert.equal(g.hunter, null);

  transitionTo(g, "sl2_entry");

  assert.equal(g.hunterDefeated, true);
  assert.equal(g.hunter, null);
});
