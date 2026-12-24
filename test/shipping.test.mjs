// What other people get: the instructions, the manifests and the command have to agree with each other.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { SKILL, world } from "./world.mjs";

const inRepo = (...path) => readFileSync(join(SKILL, "..", "..", ...path), "utf8");
const inSkill = (name) => readFileSync(join(SKILL, name), "utf8");

test("the skill and both manifests carry the same version", () => {
  const { version } = JSON.parse(inRepo(".claude-plugin", "plugin.json"));
  const { plugins } = JSON.parse(inRepo(".claude-plugin", "marketplace.json"));
  assert.equal(/^ {2}version: "(.+)"$/m.exec(inSkill("SKILL.md"))[1], version);
  assert.deepEqual(plugins.map((plugin) => plugin.version), [version]);
});

test("the header fits the limits of an agent skill", () => {
  const [, header] = /^---\n([^]*?)\n---\n/.exec(inSkill("SKILL.md"));
  const [, about] = /^description: (.+)$/m.exec(header);
  assert.equal(/^name: (.+)$/m.exec(header)[1], basename(SKILL));
  assert.ok(about.length <= 1024, `the description has ${about.length} characters`);
});

test("every command, option and file the instructions name exists", async (t) => {
  const { out } = await world(t).run([]);
  const known = new Set(out.match(/^ {2}[a-z]+/gm).map((word) => word.trim()));
  for (const file of ["SKILL.md", "drafts.md"]) {
    const guide = inSkill(file);
    const found = (pattern) => [...guide.matchAll(pattern)].map((match) => match[1]);
    for (const command of found(/`lfah ([a-z]+)/g)) assert.ok(known.has(command), `${file} names lfah ${command}`);
    for (const option of found(/`[^`\n]*?(--[a-z][a-z-]+)/g)) {
      assert.ok(out.includes(option), `${file} names ${option}`);
    }
    for (const link of found(/\]\((?!https?:)([^)#]+)\)/g)) {
      assert.ok(existsSync(join(SKILL, link)), `${file} links to ${link}`);
    }
  }
});
