// Background queue for the proposal pipeline (architecture.md §6.3).
// requests.submit enqueues pipeline.processRequest here: at most 10 requests are processed
// at once, so a burst of messages cannot exceed the Claude rate limits.
// No automatic retries: a failed run costs money, and the request stays in its status
// for an agent to see (the pipeline already retries a bad model answer once).
import { Workpool } from "@convex-dev/workpool";
import { components } from "../_generated/api";

export const pipelinePool = new Workpool(components.proposalsWorkpool, {
  maxParallelism: 10,
  retryActionsByDefault: false,
});

// The night assistant's Claude jobs (convex/nightAgent.ts): at most 5 at once (architecture.md
// §6.3). No automatic retries either: a failed job opens a ticket for the on-call agent instead.
export const nightPool = new Workpool(components.nightWorkpool, {
  maxParallelism: 5,
  retryActionsByDefault: false,
});
