// Multi-tenant access layer (architecture.md §3.3, layers 2 and 7).
//
// Every public query and mutation is built from tenantQuery / tenantMutation.
// They take `companyId` as an argument, check that the signed-in staff member may
// access that company, and hand the handler `ctx.companyId` and `ctx.staff`.
// The one exception is userQuery: the caller's own staff record and company list
// (convex/staff.ts → me), which the app needs before any company is chosen.
// This file is the only one allowed to import the raw `query` / `mutation`
// builders (enforced by ESLint, see eslint.config.mjs).
import { customMutation, customQuery } from "convex-helpers/server/customFunctions";
import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { mutation, query, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

/**
 * The staff record of the caller, if the caller may access `companyId`.
 * Throws UNAUTHENTICATED when signed out, FORBIDDEN when the caller is not
 * staff or the company is not assigned to them. Admins may access every company.
 */
export async function requireCompanyAccess(
  ctx: QueryCtx,
  companyId: Id<"companies">,
): Promise<Doc<"staff">> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) throw new ConvexError("UNAUTHENTICATED");
  const staff = await ctx.db
    .query("staff")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();
  if (staff === null) throw new ConvexError("FORBIDDEN");
  if (staff.role !== "admin" && !staff.companyIds.includes(companyId)) {
    throw new ConvexError("FORBIDDEN");
  }
  return staff;
}

/**
 * A document from a business table is visible only if it belongs to the
 * caller's company. Anything else reads as "not found", so a caller cannot
 * learn that another company's document exists.
 */
export function ownedBy<T extends { companyId: Id<"companies"> }>(
  doc: T | null,
  companyId: Id<"companies">,
): T | null {
  return doc !== null && doc.companyId === companyId ? doc : null;
}

/**
 * For data about the caller only (their own staff record and the companies assigned to
 * them), where no single companyId applies. The handler gets `ctx.userId`, null when
 * signed out. Never read a business table through it: those need tenantQuery.
 */
export const userQuery = customQuery(query, {
  args: {},
  input: async (ctx) => ({ ctx: { userId: await getAuthUserId(ctx) }, args: {} }),
});

export const tenantQuery = customQuery(query, {
  args: { companyId: v.id("companies") },
  input: async (ctx, { companyId }) => {
    const staff = await requireCompanyAccess(ctx, companyId);
    return { ctx: { companyId, staff }, args: {} };
  },
});

export const tenantMutation = customMutation(mutation, {
  args: { companyId: v.id("companies") },
  input: async (ctx, { companyId }) => {
    const staff = await requireCompanyAccess(ctx, companyId);
    return { ctx: { companyId, staff }, args: {} };
  },
});
