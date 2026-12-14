import assert from "node:assert/strict";
import test from "node:test";
import { CONV_THREAD_SLUG_MAX, CONV_THREAD_STATES, convDispatcherDir, convIsDispatcher, convIsThreadSlug, convThreadDir, convThreadNeedsYou, convThreadSection, convThreadSlug, convWorktreesDir } from "../thread.js";

test("a title becomes a slug that fits an hc terminal name", () => {
  assert.equal(convThreadSlug("Fix the iOS build!"), "fix-the-ios-build");
  assert.equal(convThreadSlug("Réécrire l'écran d'accueil"), "reecrire-l-ecran-d-accueil");
  const long = convThreadSlug("migrate every remaining screen of the settings flow to the new router");
  assert.ok(long.length <= CONV_THREAD_SLUG_MAX && !long.endsWith("-"), long);
  assert.equal(long, "migrate-every-remaining-screen");
  assert.equal(convThreadSlug("x".repeat(40)), "x".repeat(32));
  assert.equal(convThreadSlug("!!!"), "thread");
  for (const t of ["Fix the iOS build!", "!!!", "a ".repeat(30)]) assert.ok(convIsThreadSlug(convThreadSlug(t)), t);
  assert.ok(!convIsThreadSlug("Fix") && !convIsThreadSlug("a--b") && !convIsThreadSlug("x".repeat(33)));
});

test("Herdr's folders", () => {
  assert.equal(convDispatcherDir("/Users/a/"), "/Users/a/.herdr/dispatcher");
  assert.equal(convThreadDir("/Users/a", "notes"), "/Users/a/.herdr/threads/notes");
  assert.equal(convWorktreesDir("/Users/a"), "/Users/a/.herdr/worktrees");
});

test("the dispatcher's session is a pane in its folder", () => {
  assert.ok(convIsDispatcher("/h/.herdr/dispatcher", "/h"));
  assert.ok(convIsDispatcher("/h/.herdr/dispatcher/", "/h/"));
  assert.ok(convIsDispatcher("/h/.herdr/dispatcher/sub", "/h"));
  assert.ok(!convIsDispatcher("/h/.herdr/dispatcher-x", "/h"));
  assert.ok(!convIsDispatcher("/h/.herdr/threads/notes", "/h"));
  assert.ok(!convIsDispatcher(undefined, "/h") && !convIsDispatcher("", "/h"));
});

test("states and their sections", () => {
  assert.deepEqual([...CONV_THREAD_STATES], ["backlog", "up-next", "running", "needs-you", "review", "done"]);
  assert.equal(convThreadSection("running"), "in-progress");
  assert.equal(convThreadSection("needs-you"), "in-progress");
  assert.equal(convThreadSection("review"), "review");
  assert.equal(convThreadSection("nope"), null);
  assert.ok(convThreadNeedsYou("needs-you") && !convThreadNeedsYou("running"));
});
