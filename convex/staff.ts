// Staff: who the signed-in user is in the app (role, office, companies).
//
// - `me` (public, userQuery): the caller's own record only. Signed out → null; an account
//   with no staff record → staff: null (the app shows "waiting for a role" and can read
//   nothing, because every tenant function needs a staff record).
// - `grant` (internal): gives an account its role and companies. Run by an admin from the
//   CLI on the deployment, never from the browser:
//     npx convex run staff:grant '{"username":"dana","role":"agent","companies":["NOVA","GALIL"]}'
//   It creates the first admin; every other account is approved on the users screen.
//   In production, roles will come from Microsoft Entra ID instead (ADR-14).
// - `accounts` / `setAccess` / `revokeAccess` (staffAdminQuery / staffAdminMutation, ADR-35):
//   the users screen (/users). Admins and managers see the accounts waiting for a role and
//   every staff member, and approve, change or revoke access. `accessError` holds the rules.
import { ConvexError, v } from "convex/values";
import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type QueryCtx } from "./_generated/server";
import { staffAdminMutation, staffAdminQuery, userQuery } from "./lib/tenant";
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

// ---------- the users screen (ADR-35) ----------

type Role = Doc<"staff">["role"];
type Access = { role: Role; companyIds: readonly Id<"companies">[] };

const MAX_ACCOUNTS = 300; // about 105 employees today (spec.md §2.1)
const ALL_ROLES: readonly Role[] = ["agent", "on_call", "accountant", "manager", "admin"];
/** A manager approves the working roles; only an admin creates managers and admins. */
const MANAGER_GRANTS: readonly Role[] = ["agent", "on_call", "accountant"];

/** Roles the caller may give. */
export function grantableRoles(caller: Doc<"staff">): readonly Role[] {
  return caller.role === "admin" ? ALL_ROLES : caller.role === "manager" ? MANAGER_GRANTS : [];
}

/**
 * Why `caller` may not change an account whose access is `current` (null = waiting for a
 * role) to `next` (null = revoke), or null when allowed. Company existence is checked apart.
 * - Nobody changes their own access (so the last admin can never remove themself).
 * - An admin may do anything else.
 * - A manager may only touch accounts that are waiting, or that hold a working role
 *   (agent / on_call / accountant) on companies the manager covers, and may give only a
 *   working role on companies the manager covers.
 */
export function accessError(
  caller: Doc<"staff">,
  targetUserId: Id<"users">,
  current: Access | null,
  next: Access | null,
): string | null {
  if (targetUserId === caller.userId) return "SELF";
  if (next !== null && next.role !== "admin" && next.companyIds.length === 0) return "NO_COMPANY";
  if (caller.role === "admin") return null;
  if (caller.role !== "manager") return "FORBIDDEN";
  const covered = (ids: readonly Id<"companies">[]) => ids.every((id) => caller.companyIds.includes(id));
  if (current !== null && (!MANAGER_GRANTS.includes(current.role) || !covered(current.companyIds))) {
    return "FORBIDDEN_TARGET";
  }
  if (next === null) return null;
  if (!MANAGER_GRANTS.includes(next.role)) return "FORBIDDEN_ROLE";
  if (!covered(next.companyIds)) return "FORBIDDEN_COMPANY";
  return null;
}

export type AccountCompany = MyCompany;

export type Account = {
  userId: Id<"users">;
  username: string | null;
  createdAt: number;
  /** null = waiting for a role */
  access: {
    role: Role;
    office: Doc<"staff">["office"];
    /** Only the companies the caller covers; the rest are counted in otherCompanies. */
    companies: AccountCompany[];
    otherCompanies: number;
  } | null;
  self: boolean;
  /** The caller may change or revoke this account (accessError allows some change). */
  editable: boolean;
};

export type AccountsView = {
  accounts: Account[];
  /** Companies the caller may give: every active company for an admin, their own for a manager. */
  companies: AccountCompany[];
  roles: readonly Role[];
  truncated: boolean;
};

async function staffOf(ctx: QueryCtx, userId: Id<"users">): Promise<Doc<"staff"> | null> {
  return await ctx.db
    .query("staff")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();
}

export const accounts = staffAdminQuery({
  args: {},
  handler: async (ctx): Promise<AccountsView> => {
    const caller = ctx.staff;
    const allCompanies = await ctx.db.query("companies").withIndex("by_code").take(MAX_COMPANIES);
    const inScope = (c: Doc<"companies">) => caller.role === "admin" || caller.companyIds.includes(c._id);
    const visible = new Map(
      allCompanies.filter(inScope).map((c) => [c._id, { _id: c._id, name: c.name, code: c.code }] as const),
    );

    const existing = new Set(allCompanies.map((c) => c._id));

    const users = await ctx.db.query("users").withIndex("by_creation_time").order("desc").take(MAX_ACCOUNTS + 1);
    const truncated = users.length > MAX_ACCOUNTS;
    const list: Account[] = [];
    for (const user of users.slice(0, MAX_ACCOUNTS)) {
      const staff = await staffOf(ctx, user._id);
      const username = await ctx.runQuery(components.authUsername.public.getUsername, { userId: user._id });
      const current = staff && { role: staff.role, companyIds: staff.companyIds };
      // Editable when the caller may touch this account at all (approve, change or revoke)
      const editable = accessError(caller, user._id, current, null) === null;
      list.push({
        userId: user._id,
        username,
        createdAt: user._creationTime,
        access: staff && {
          role: staff.role,
          office: staff.office,
          companies: staff.companyIds
            .map((id) => visible.get(id))
            .filter((c): c is AccountCompany => c !== undefined)
            .sort((a, b) => a.name.localeCompare(b.name)),
          // Companies that exist but are outside the caller's scope (a deleted company is not counted)
          otherCompanies: staff.companyIds.filter((id) => !visible.has(id) && existing.has(id)).length,
        },
        self: user._id === caller.userId,
        editable,
      });
    }
    // Waiting accounts first (newest first), then staff by username
    list.sort((a, b) =>
      (a.access === null) !== (b.access === null)
        ? a.access === null ? -1 : 1
        : a.access === null
          ? b.createdAt - a.createdAt
          : (a.username ?? "").localeCompare(b.username ?? ""),
    );

    const companies = [...visible.values()]
      .filter((c) => allCompanies.find((d) => d._id === c._id)?.isActive)
      .sort((a, b) => a.name.localeCompare(b.name));
    return { accounts: list, companies, roles: grantableRoles(caller), truncated };
  },
});

export const setAccess = staffAdminMutation({
  args: { userId: v.id("users"), role, companyIds: v.array(v.id("companies")) },
  handler: async (ctx, args) => {
    const caller = ctx.staff;
    if ((await ctx.db.get("users", args.userId)) === null) throw new ConvexError("NO_ACCOUNT");
    if (args.companyIds.length > MAX_COMPANIES) throw new ConvexError("TOO_MANY_COMPANIES");
    // An admin sees every company, so the list is not stored for one (as in `grant`)
    const companyIds = args.role === "admin" ? [] : [...new Set(args.companyIds)];
    for (const id of companyIds) {
      const company = await ctx.db.get("companies", id);
      if (company === null || !company.isActive) throw new ConvexError("UNKNOWN_COMPANY");
    }

    const existing = await staffOf(ctx, args.userId);
    const current = existing && { role: existing.role, companyIds: existing.companyIds };
    const error = accessError(caller, args.userId, current, { role: args.role, companyIds });
    if (error) throw new ConvexError(error);

    const staffId = existing
      ? (await ctx.db.patch("staff", existing._id, { role: args.role, companyIds }), existing._id)
      : await ctx.db.insert("staff", { userId: args.userId, role: args.role, companyIds, office: "tel_aviv" });

    const codes: string[] = [];
    for (const id of companyIds) codes.push((await ctx.db.get("companies", id))?.code ?? "?");
    await ctx.db.insert("audit_logs", {
      actorType: "user",
      actorId: caller.userId,
      action: existing ? "staff.change" : "staff.approve",
      entityTable: "staff",
      entityId: staffId,
      details: JSON.stringify({ role: args.role, companies: codes, ...(existing ? { from: existing.role } : {}) }),
      at: Date.now(),
    });
    return { staffId };
  },
});

export const revokeAccess = staffAdminMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    const caller = ctx.staff;
    const existing = await staffOf(ctx, args.userId);
    if (existing === null) throw new ConvexError("NO_ACCESS");
    const error = accessError(caller, args.userId, { role: existing.role, companyIds: existing.companyIds }, null);
    if (error) throw new ConvexError(error);

    await ctx.db.delete("staff", existing._id);
    await ctx.db.insert("audit_logs", {
      actorType: "user",
      actorId: caller.userId,
      action: "staff.revoke",
      entityTable: "staff",
      entityId: existing._id,
      details: JSON.stringify({ role: existing.role }),
      at: Date.now(),
    });
    return null;
  },
});
