// Component-1 evals runner (architecture.md §4.5, spec.md §9.2, practice.md Step 5.2).
//
//   npm run evals                                  all 40 requests
//   npm run evals -- --only REQ-01,REQ-04          a few requests (a cheap check)
//   npm run evals -- --select-model claude-opus-5-5   another model for the selection step
//   npm run evals -- --concurrency 2               requests run in parallel (default 4)
//
// Every run calls Claude for real and is BILLED (up to ~$0.10 per request). It never runs in CI.
// Needs ANTHROPIC_API_KEY and the MODEL_* variables on the dev deployment.
//
// Steps: 1. reload the synthetic data on the DEV deployment (seed:default), so every request
// starts in `received`; 2. run each request through convex/evals.ts:runOne; 3. score against
// data/expected/requests.json (evals/score.ts), print, and save the result to evals/results/.
// Exit code 1 when a target is missed.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatReport, gates, scoreRequest, summarize, type ExpectedRequest, type RunOutcome } from "./score.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONVEX_CLI = join(ROOT, "node_modules", "convex", "bin", "main.js");
const RUN_TIMEOUT_MS = 10 * 60_000; // a Convex action's own limit

type Options = { only: string[] | null; selectModel: string | null; concurrency: number };

function parseArgs(argv: string[]): Options {
  const options: Options = { only: null, selectModel: null, concurrency: 4 };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--only" && value) {
      options.only = value.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
      i++;
    } else if (flag === "--select-model" && value) {
      options.selectModel = value.trim();
      i++;
    } else if (flag === "--concurrency" && value && Number(value) >= 1) {
      options.concurrency = Math.floor(Number(value));
      i++;
    } else {
      throw new Error(`Unknown or incomplete option "${flag}". See the top of evals/run.ts.`);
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

/** Runs the tasks with at most `limit` at once, keeping their order. */
async function inPool<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await task(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const startedAt = new Date().toISOString();
  assertDevDeployment();

  const expectedFile = JSON.parse(readFileSync(join(ROOT, "data", "expected", "requests.json"), "utf8")) as {
    requests: ExpectedRequest[];
  };
  let expected = expectedFile.requests;
  const only = options.only;
  if (only) {
    const unknown = only.filter((id) => !expected.some((e) => e.id === id));
    if (unknown.length) throw new Error(`Not in data/expected/requests.json: ${unknown.join(", ")}`);
    expected = expected.filter((e) => only.includes(e.id));
  }

  const model = options.selectModel ?? "MODEL_PROPOSALS_SELECT (deployment default)";
  console.log(`Evals: ${expected.length} request(s), selection model: ${model}. This run is billed.`);
  console.log("Reloading the synthetic data on the dev deployment (seed:default)...");
  await convexRun("seed:default", {});

  let done = 0;
  const runs = await inPool(expected, options.concurrency, async (e): Promise<RunOutcome> => {
    const args = { sourceRef: e.id, ...(options.selectModel ? { selectModel: options.selectModel } : {}) };
    let run: RunOutcome;
    try {
      run = (await convexRun("evals:runOne", args)) as RunOutcome;
    } catch (error) {
      run = { sourceRef: e.id, error: error instanceof Error ? error.message : String(error) };
    }
    done += 1;
    console.log(`  [${done}/${expected.length}] ${e.id} ${"error" in run ? "error" : run.status}`);
    return run;
  });

  const scores = expected.map((e, i) => scoreRequest(e, runs[i]));
  const summary = summarize(scores);
  console.log(formatReport(scores, summary, [`Selection model: ${model}`]));

  const dir = join(ROOT, "evals", "results");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${startedAt.replace(/[:.]/g, "-")}${options.selectModel ? `-${options.selectModel}` : ""}.json`);
  writeFileSync(file, JSON.stringify({ startedAt, options, summary, gates: gates(summary), scores, runs }, null, 2));
  console.log(`\nSaved: ${file}`);

  if (gates(summary).some((g) => !g.pass)) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
