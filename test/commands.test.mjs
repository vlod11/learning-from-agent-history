// What the command says when it is used in the wrong place or in the wrong way.
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { world } from "./world.mjs";

test("collect names the project it may write to, and suggests the repository it runs in", async (t) => {
  const w = world(t);
  w.put("work/shop/src/a.js", "");
  w.put("work/shop/.git/HEAD", "ref: refs/heads/main\n");
  const collect = async (...args) => {
    const { out, err } = await w.run(["collect", ...args], {}, join(w.home, "work", "shop", "src"));
    return out + err;
  };
  assert.match(
    await collect(),
    /not to any project\. For rules in this repository, run: collect --project ".*shop"/,
  );
  assert.match(await collect("--project", ".."), /Drafts may also write to the project ~\/work\/shop\n/);
  assert.match(await collect("--project", "nowhere"), /No such folder: .*nowhere/);
});

test("mistakes in the command line are explained", async (t) => {
  const w = world(t);
  assert.match((await w.run([])).out, /lfah <command>/);
  const mistakes = [
    ["frob", /Unknown command/],
    ["cards", /Start with "collect"/],
    ["apply nope", /No such idea/],
    ["apply", /Say which idea/],
    ["collect --days x", /positive number/],
    ["collect --days", /--days needs a value/],
    ["collect --agents nobody", /Unknown agent: nobody/],
    ["test", /No run yet/],
    ["review --run nowhere", /No such run: nowhere/],
  ];
  await Promise.all(
    mistakes.map(async ([line, message]) => {
      const { err, code } = await w.run(line.split(" "));
      assert.match(err, message, line);
      assert.equal(code, 2, line);
    }),
  );
});
