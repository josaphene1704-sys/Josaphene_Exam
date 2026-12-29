// Component-2 evals runner: the night assistant (architecture.md §4.5, spec.md §9.3,
// practice.md Step 5.2).
//
//   npm run evals:night                              all scenarios of data/expected/night.json
//   npm run evals:night -- --only NIGHT-01,NIGHT-09  a few scenarios (a cheap check)
//
// Every run calls Claude for real and is BILLED (≈ $0.17 per conversation that reaches the
// model; escalations and business-hours scenarios cost nothing). It never runs in CI.
// Needs ANTHROPIC_API_KEY, MODEL_CLASSIFIER and MODEL_NIGHT_ASSISTANT on the dev deployment.
//
// Steps: 1. reload the synthetic data on the DEV deployment (seed:default); 2. play each
// scenario through convex/nightEvals.ts:runScenario, ONE AT A TIME (several scenarios share a
// traveler, and each starts by clearing that traveler's night conversations); 3. score against
// data/expected/night.json (evals/scoreNight.ts), print, and save to evals/results/.
// Exit code 1 when a target is missed.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatNightReport,
  nightGates,
  scoreNight,
  summarizeNight,
  type ExpectedNight,
  type NightContext,
  type NightRunOutcome,
} from "./scoreNight.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONVEX_CLI = join(ROOT, "node_modules", "convex", "bin", "main.js");
const RUN_TIMEOUT_MS = 10 * 60_000; // a Convex action's own limit

type Scenario = ExpectedNight & { from: string; at: string };
type Booking = { companyCode: string; pnr: string; fareRulesText: string };

function parseArgs(argv: string[]): { only: string[] | null } {
  const options: { only: string[] | null } = { only: null };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--only" && value) {
      options.only = value.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
      i++;
    } else {
      throw new Error(`Unknown or incomplete option "${flag}". See the top of evals/night.ts.`);
    }
  }
  return options;
}

/** Refuses anything but a dev deployment: the seed reloads the data. */
function assertDevDeployment() {
  if (process.env.CONVEX_DEPLOY_KEY) throw new Error("CONVEX_DEPLOY_KEY is set: evals run on the dev deployment only.");
  const envFile = join(ROOT, ".env.local");
  const deployment = existsSync(envFile)
    ? /^CONVEX_DEPLOYMENT=([^\s#]+)/m.exec(readFileSync(envFile, "utf8"))?.[1]
    : process.env.CONVEX_DEPLOYMENT;
  if (!deployment?.startsWith("dev:")) {
    throw new Error("No dev deployment found (CONVEX_DEPLOYMENT=dev:... in .env.local). Run `npx convex dev` once first.");
  }
}

/** `npx convex run <fn> <args>` without a shell, so the JSON arguments pass as they are. */
function convexRun(fn: string, args: object): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [CONVEX_CLI, "run", fn, JSON.stringify(args)],
      { cwd: ROOT, timeout: RUN_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error((stderr || error.message).trim().split("\n").slice(-3).join(" ")));
          return;
        }
        const out = stdout.trim();
        try {
          resolve(out ? JSON.parse(out.slice(out.search(/[[{]/))) : null);
        } catch {
          reject(new Error(`Unexpected output from convex run ${fn}: ${out.slice(0, 200)}`));
        }
      },
    );
  });
}

function contextFor(s: Scenario, bookings: Booking[]): NightContext {
  const company = bookings.filter((b) => b.companyCode === s.companyCode);
  const expected = s.expect.pnr ? company.find((b) => b.pnr === s.expect.pnr) : undefined;
  return { fareRules: expected?.fareRulesText ?? null, companyPnrs: company.map((b) => b.pnr) };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const startedAt = new Date().toISOString();
  assertDevDeployment();

  const readJson = (...path: string[]) => JSON.parse(readFileSync(join(ROOT, "data", ...path), "utf8"));
  let scenarios = (readJson("expected", "night.json") as { scenarios: Scenario[] }).scenarios;
  const bookings = readJson("bookings.json") as Booking[];
  const only = options.only;
  if (only) {
    const unknown = only.filter((id) => !scenarios.some((s) => s.id === id));
    if (unknown.length) throw new Error(`Not in data/expected/night.json: ${unknown.join(", ")}`);
    scenarios = scenarios.filter((s) => only.includes(s.id));
  }

  console.log(`Night evals: ${scenarios.length} scenario(s). This run is billed.`);
  console.log("Reloading the synthetic data on the dev deployment (seed:default)...");
  await convexRun("seed:default", {});

  const runs: NightRunOutcome[] = [];
  for (const [i, s] of scenarios.entries()) {
    const args = { id: s.id, companyCode: s.companyCode, from: s.from, at: s.at, messages: s.messages };
    let run: NightRunOutcome;
    try {
      run = (await convexRun("nightEvals:runScenario", args)) as NightRunOutcome;
    } catch (error) {
      run = { id: s.id, error: error instanceof Error ? error.message : String(error) };
    }
    runs.push(run);
    console.log(`  [${i + 1}/${scenarios.length}] ${s.id} ${"error" in run ? "error" : (run.state ?? "component 1")}`);
  }

  const scores = scenarios.map((s, i) => scoreNight(s, runs[i], contextFor(s, bookings)));
  const summary = summarizeNight(scores);
  console.log(formatNightReport(scores, summary));

  const dir = join(ROOT, "evals", "results");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `night-${startedAt.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify({ startedAt, options, summary, gates: nightGates(summary), scores, runs }, null, 2));
  console.log(`\nSaved: ${file}`);

  if (nightGates(summary).some((g) => !g.pass)) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
