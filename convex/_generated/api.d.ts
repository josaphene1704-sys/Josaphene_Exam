/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as ai_claude from "../ai/claude.js";
import type * as ai_clientMessage from "../ai/clientMessage.js";
import type * as ai_pricing from "../ai/pricing.js";
import type * as ai_prompts_clarify_v1 from "../ai/prompts/clarify_v1.js";
import type * as ai_prompts_classify_v1 from "../ai/prompts/classify_v1.js";
import type * as ai_prompts_extract_v1 from "../ai/prompts/extract_v1.js";
import type * as ai_prompts_night_explain_v1 from "../ai/prompts/night_explain_v1.js";
import type * as ai_prompts_night_route_v1 from "../ai/prompts/night_route_v1.js";
import type * as ai_prompts_recon_explain_v1 from "../ai/prompts/recon_explain_v1.js";
import type * as ai_prompts_recon_normalize_v1 from "../ai/prompts/recon_normalize_v1.js";
import type * as ai_prompts_select_v1 from "../ai/prompts/select_v1.js";
import type * as ai_schemas from "../ai/schemas.js";
import type * as aiCalls from "../aiCalls.js";
import type * as auth from "../auth.js";
import type * as candidates from "../candidates.js";
import type * as changeTickets from "../changeTickets.js";
import type * as crons from "../crons.js";
import type * as evalData from "../evalData.js";
import type * as evals from "../evals.js";
import type * as http from "../http.js";
import type * as integrations_amadeus from "../integrations/amadeus.js";
import type * as integrations_whatsapp from "../integrations/whatsapp.js";
import type * as lib_businessHours from "../lib/businessHours.js";
import type * as lib_candidates from "../lib/candidates.js";
import type * as lib_dates from "../lib/dates.js";
import type * as lib_drafts from "../lib/drafts.js";
import type * as lib_intake from "../lib/intake.js";
import type * as lib_match from "../lib/match.js";
import type * as lib_money from "../lib/money.js";
import type * as lib_night from "../lib/night.js";
import type * as lib_normalize from "../lib/normalize.js";
import type * as lib_pdfText from "../lib/pdfText.js";
import type * as lib_pii from "../lib/pii.js";
import type * as lib_recon from "../lib/recon.js";
import type * as lib_reconReport from "../lib/reconReport.js";
import type * as lib_reportFiles from "../lib/reportFiles.js";
import type * as lib_rules from "../lib/rules.js";
import type * as lib_selection from "../lib/selection.js";
import type * as lib_spreadsheet from "../lib/spreadsheet.js";
import type * as lib_tenant from "../lib/tenant.js";
import type * as lib_validate from "../lib/validate.js";
import type * as lib_whatsapp from "../lib/whatsapp.js";
import type * as lib_workpool from "../lib/workpool.js";
import type * as nightAgent from "../nightAgent.js";
import type * as nightAssistant from "../nightAssistant.js";
import type * as nightConsole from "../nightConsole.js";
import type * as nightEvalData from "../nightEvalData.js";
import type * as nightEvals from "../nightEvals.js";
import type * as pipeline from "../pipeline.js";
import type * as policies from "../policies.js";
import type * as proposalStore from "../proposalStore.js";
import type * as proposals from "../proposals.js";
import type * as reconAgent from "../reconAgent.js";
import type * as reconEvalData from "../reconEvalData.js";
import type * as reconEvals from "../reconEvals.js";
import type * as reconNormalize from "../reconNormalize.js";
import type * as reconRun from "../reconRun.js";
import type * as reconciliation from "../reconciliation.js";
import type * as requests from "../requests.js";
import type * as seed from "../seed.js";
import type * as staff from "../staff.js";
import type * as users from "../users.js";
import type * as whatsapp from "../whatsapp.js";
import type * as workScreen from "../workScreen.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "ai/claude": typeof ai_claude;
  "ai/clientMessage": typeof ai_clientMessage;
  "ai/pricing": typeof ai_pricing;
  "ai/prompts/clarify_v1": typeof ai_prompts_clarify_v1;
  "ai/prompts/classify_v1": typeof ai_prompts_classify_v1;
  "ai/prompts/extract_v1": typeof ai_prompts_extract_v1;
  "ai/prompts/night_explain_v1": typeof ai_prompts_night_explain_v1;
  "ai/prompts/night_route_v1": typeof ai_prompts_night_route_v1;
  "ai/prompts/recon_explain_v1": typeof ai_prompts_recon_explain_v1;
  "ai/prompts/recon_normalize_v1": typeof ai_prompts_recon_normalize_v1;
  "ai/prompts/select_v1": typeof ai_prompts_select_v1;
  "ai/schemas": typeof ai_schemas;
  aiCalls: typeof aiCalls;
  auth: typeof auth;
  candidates: typeof candidates;
  changeTickets: typeof changeTickets;
  crons: typeof crons;
  evalData: typeof evalData;
  evals: typeof evals;
  http: typeof http;
  "integrations/amadeus": typeof integrations_amadeus;
  "integrations/whatsapp": typeof integrations_whatsapp;
  "lib/businessHours": typeof lib_businessHours;
  "lib/candidates": typeof lib_candidates;
  "lib/dates": typeof lib_dates;
  "lib/drafts": typeof lib_drafts;
  "lib/intake": typeof lib_intake;
  "lib/match": typeof lib_match;
  "lib/money": typeof lib_money;
  "lib/night": typeof lib_night;
  "lib/normalize": typeof lib_normalize;
  "lib/pdfText": typeof lib_pdfText;
  "lib/pii": typeof lib_pii;
  "lib/recon": typeof lib_recon;
  "lib/reconReport": typeof lib_reconReport;
  "lib/reportFiles": typeof lib_reportFiles;
  "lib/rules": typeof lib_rules;
  "lib/selection": typeof lib_selection;
  "lib/spreadsheet": typeof lib_spreadsheet;
  "lib/tenant": typeof lib_tenant;
  "lib/validate": typeof lib_validate;
  "lib/whatsapp": typeof lib_whatsapp;
  "lib/workpool": typeof lib_workpool;
  nightAgent: typeof nightAgent;
  nightAssistant: typeof nightAssistant;
  nightConsole: typeof nightConsole;
  nightEvalData: typeof nightEvalData;
  nightEvals: typeof nightEvals;
  pipeline: typeof pipeline;
  policies: typeof policies;
  proposalStore: typeof proposalStore;
  proposals: typeof proposals;
  reconAgent: typeof reconAgent;
  reconEvalData: typeof reconEvalData;
  reconEvals: typeof reconEvals;
  reconNormalize: typeof reconNormalize;
  reconRun: typeof reconRun;
  reconciliation: typeof reconciliation;
  requests: typeof requests;
  seed: typeof seed;
  staff: typeof staff;
  users: typeof users;
  whatsapp: typeof whatsapp;
  workScreen: typeof workScreen;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  auth: import("@convex-dev/auth/_generated/component.js").ComponentApi<"auth">;
  authPassword: import("@convex-dev/auth/components/password/_generated/component.js").ComponentApi<"authPassword">;
  authUsername: import("@convex-dev/auth/components/username/_generated/component.js").ComponentApi<"authUsername">;
  proposalsWorkpool: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"proposalsWorkpool">;
  nightWorkpool: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"nightWorkpool">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
};
