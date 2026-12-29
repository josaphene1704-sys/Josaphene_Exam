// Staff: who the signed-in user is in the app (role, office, companies).
//
// - `me` (public, userQuery): the caller's own record only. Signed out → null; an account
//   with no staff record → staff: null (the app shows "waiting for a role" and can read
//   nothing, because every tenant function needs a staff record).
// - `grant` (internal): gives an account its role and companies. Run by an admin from the
//   CLI on the deployment, never from the browser:
//     npx convex run staff:grant '{"username":"dana","role":"agent","companies":["NOVA","GALIL"]}'
//   In production, roles will come from Microsoft Entra ID instead (ADR-14).
import { ConvexError, v } from "convex/values";
import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import { userQuery } from "./lib/tenant";
import { role } from "./schema";

const MAX_COMPANIES = 500; // 320 in production (spec.md §2.1)

export type MyCompany = { _id: Id<"companies">; name: string; code: string };

export type Me = {
  username: string | null;
  staff: { role: Doc<"staff">["role"]; office: Doc<"staff">["office"]; companies: MyCompany[] } | null;
};

export const me = userQuery({
  args: {},
  handler: async (ctx): Promise<Me | null> => {
    const userId = ctx.userId;
    if (userId === null) return null;
    const username = await ctx.runQuery(components.authUsername.public.getUsername, { userId });
    const staff = await ctx.db
      .query("staff")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    if (staff === null) return { username, staff: null };

    // Admins see every active company (same rule as requireCompanyAccess in lib/tenant.ts).
    const docs =
      staff.role === "admin"
        ? await ctx.db.query("companies").withIndex("by_code").take(MAX_COMPANIES)
        : await Promise.all(staff.companyIds.map((id) => ctx.db.get("companies", id)));
    const companies = docs
      .filter((c): c is Doc<"companies"> => c !== null && c.isActive)
      .map(({ _id, name, code }) => ({ _id, name, code }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return { username, staff: { role: staff.role, office: staff.office, companies } };
  },
});

export const grant = internalMutation({
  args: {
    username: v.string(),
    role,
    companies: v.array(v.string()), // company codes, e.g. ["NOVA"]; ignored for admin (all companies)
    office: v.optional(v.union(v.literal("tel_aviv"), v.literal("haifa"))),
  },
  handler: async (ctx, args) => {
    const found = await ctx.runQuery(components.authUsername.public.getUserIdByUsername, {
      username: args.username,
    });
    const userId = found === null ? null : ctx.db.normalizeId("users", found);
    if (userId === null) throw new ConvexError(`No account with username "${args.username}". Sign up first.`);

    const companyIds: Id<"companies">[] = [];
    for (const code of args.companies) {
      const company = await ctx.db
        .query("companies")
        .withIndex("by_code", (q) => q.eq("code", code.toUpperCase()))
        .unique();
      if (company === null) throw new ConvexError(`Unknown company code "${code}"`);
      companyIds.push(company._id);
    }
    if (args.role !== "admin" && companyIds.length === 0) {
      throw new ConvexError("Give at least one company (only an admin sees all companies)");
    }

    const fields = { role: args.role, companyIds, office: args.office ?? "tel_aviv" } as const;
    const existing = await ctx.db
      .query("staff")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    const staffId = existing
      ? (await ctx.db.patch("staff", existing._id, fields), existing._id)
      : await ctx.db.insert("staff", { userId, ...fields });

    await ctx.db.insert("audit_logs", {
      actorType: "system",
      action: "staff.grant",
      entityTable: "staff",
      entityId: staffId,
      details: JSON.stringify({ role: args.role, companies: args.companies.map((c) => c.toUpperCase()) }),
      at: Date.now(),
    });
    return { staffId, role: args.role, companies: companyIds.length };
  },
});
