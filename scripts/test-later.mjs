// Runs the test suite as if it were some days later: node scripts/test-later.mjs [days, 40 unless given]
// A test that leans on today's date passes until, one morning, it fails with nothing changed, and then it stops whatever
// waits for the tests, a deploy above all. This finds such a test weeks ahead. Nothing else is different: the same command
// as `npm test`, with later-clock.mjs loaded first.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DAY = 86_400_000, days = Number(process.argv[2] ?? 40);
if (!Number.isInteger(days) || days < 1 || days > 4000) {
  console.error("Give a whole number of days, 1 to 4000.");
  process.exit(2);
}
const env = { ...process.env, TEST_DAYS_LATER: String(days), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import ${new URL("later-clock.mjs", import.meta.url).href}`.trim() };
// If the clock didn't move, the run would pass and say nothing: so it is asked first.
const says = spawnSync(process.execPath, ["-e", "process.stdout.write(new Date().toISOString())"], { env, encoding: "utf8" }).stdout ?? "";
if (!(Math.abs(Date.parse(says) - (Date.now() + days * DAY)) < 60_000)) {
  console.error(`The clock of a test process says ${says || "nothing"}, not ${days} days from now.`);
  process.exit(2);
}
console.log(`The tests as if it were ${says.slice(0, 10)}, ${days} days from now:`);
const command = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts.test;
process.exit(spawnSync(command, { shell: true, stdio: "inherit", cwd: fileURLToPath(new URL("..", import.meta.url)), env }).status ?? 1);
