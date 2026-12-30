// Component-3 evals runner: the monthly reconciliation (architecture.md §4.5, spec.md §9.4,
// practice.md Step 5.2).
//
//   npm run evals:recon                      all five synthetic companies
//   npm run evals:recon -- --only NOVA,BLUE  a few companies (a cheaper check)
//
// Every run calls Claude for real and is BILLED: per company, one Opus call to normalize its raw
// client report and one for the explanations (direct, not through the Batches API, so the result
// comes in a minute; the report also gives the Batches API price). It never runs in CI.
// Needs ANTHROPIC_API_KEY and MODEL_RECONCILIATION on the dev deployment.
//
// Steps: 1. reload the synthetic data on the DEV deployment (seed:default); 2. run each company
// through convex/reconEvals.ts:runCompany with its raw report from data/reconciliation/raw/;
// 3. score against data/expected/reconciliation.json and data/reconciliation/expense_lines.json
// (evals/scoreRecon.ts), print, and save to evals/results/. Exit code 1 when a target is missed.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatReconReport,
  reconGates,
  scoreRecon,
  summarizeRecon,
  type ExpectedLine,
  type ExpectedRecon,
  type ReconRunOutcome,
} from "./scoreRecon.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONVEX_CLI = join(ROOT, "node_modules", "convex", "bin", "main.js");
const RUN_TIMEOUT_MS = 10 * 60_000; // a Convex action's own limit

function parseArgs(argv: string[]): { only: string[] | null } {
  const options: { only: string[] | null } = { only: null };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--only" && value) {
      options.only = value.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
      i++;
    } else {
      throw new Error(`Unknown or incomplete option "${flag}". See the top of evals/recon.ts.`);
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

const RAW_DIR = join(ROOT, "data", "reconciliation", "raw");

/**
 * The raw client report(s) of a company (evals/writeRawReports.ts), uploaded to File Storage the
 * way the app does it: a one-time upload URL, then a POST of the file.
 */
async function uploadRawReports(companyCode: string): Promise<{ fileName: string; storageId: string }[]> {
  const prefix = `${companyCode.toLowerCase()}-`;
  const out = [];
  for (const fileName of readdirSync(RAW_DIR).filter((name) => name.startsWith(prefix))) {
    const { url } = (await convexRun("reconEvalData:uploadUrl", {})) as { url: string };
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: readFileSync(join(RAW_DIR, fileName)),
    });
    if (!response.ok) throw new Error(`Upload of ${fileName} failed: ${response.status}`);
    const { storageId } = (await response.json()) as { storageId: string };
    out.push({ fileName, storageId });
  }
  return out;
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

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const startedAt = new Date().toISOString();
  assertDevDeployment();

  const data = JSON.parse(readFileSync(join(ROOT, "data", "expected", "reconciliation.json"), "utf8")) as {
    period: string;
    discrepancies: ExpectedRecon[];
  };
  const expectedLines = JSON.parse(
    readFileSync(join(ROOT, "data", "reconciliation", "expense_lines.json"), "utf8"),
  ) as ExpectedLine[];
  let companies = [...new Set(data.discrepancies.map((d) => d.companyCode))];
  const only = options.only;
  if (only) {
    const unknown = only.filter((c) => !companies.includes(c));
    if (unknown.length) throw new Error(`No such company in data/expected/reconciliation.json: ${unknown.join(", ")}`);
    companies = companies.filter((c) => only.includes(c));
  }

  console.log(`Reconciliation evals: ${companies.length} compan${companies.length === 1 ? "y" : "ies"}, period ${data.period}. This run is billed.`);
  console.log("Reloading the synthetic data on the dev deployment (seed:default)...");
  await convexRun("seed:default", {});

  const runs: ReconRunOutcome[] = [];
  for (const [i, companyCode] of companies.entries()) {
    let run: ReconRunOutcome;
    try {
      const reports = await uploadRawReports(companyCode);
      run = (await convexRun("reconEvals:runCompany", { companyCode, period: data.period, reports })) as ReconRunOutcome;
    } catch (error) {
      run = { companyCode, error: error instanceof Error ? error.message : String(error) };
    }
    runs.push(run);
    console.log(`  [${i + 1}/${companies.length}] ${companyCode} ${"error" in run ? "error" : run.status}`);
  }

  const scores = runs.map((r) => scoreRecon(data.discrepancies, r, expectedLines));
  const summary = summarizeRecon(scores);
  console.log(formatReconReport(scores, summary));

  const dir = join(ROOT, "evals", "results");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `recon-${startedAt.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify({ startedAt, options, summary, gates: reconGates(summary), scores, runs }, null, 2));
  console.log(`\nSaved: ${file}`);

  if (reconGates(summary).some((g) => !g.pass)) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
