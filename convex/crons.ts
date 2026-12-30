// Recurring jobs (architecture.md §2.3).
import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Component 3: on the 3rd of every month, reconcile the month that ended, for every company
// (spec.md §3.4). 04:xx UTC = 06:xx-07:xx Israel time; Convex picks the minute. The runs end in
// pending_review: only the accountant approves (reconciliation.ts).
crons.monthly("monthly reconciliation", { day: 3, hourUTC: 4 }, internal.reconRun.monthly);

export default crons;
