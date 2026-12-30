// Sign-in and staff (issue #22): real username + password accounts (Convex Auth components),
// `staff.me` returns only the caller's own record and companies, and `staff.grant` is the only
// way an account gets a role.
import { beforeEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { newTest, signInAs, type TestConvex } from "./test.setup";

const PASSWORD = "correct-horse-battery-staple-42";

let t: TestConvex;

beforeEach(async () => {
  t = newTest();
  await t.mutation(internal.seed.default, {});
});

/** Signs up through the real password method and returns the new user's id. */
async function signUp(username: string): Promise<Id<"users">> {
  const result = await t.mutation(api.auth.signUpWithUsernamePassword, { username, password: PASSWORD });
  if (result.status !== "complete") throw new Error(`sign-up failed: ${JSON.stringify(result)}`);
  return result.tokens.userId as Id<"users">;
}

const me = async (userId: Id<"users">) => (await signInAs(t, userId)).query(api.staff.me, {});

describe("username + password", () => {
  test("sign up, then sign in with the right password; a wrong password is refused", async () => {
    await signUp("dana");
    const ok = await t.mutation(api.auth.signInWithUsernamePassword, { username: "dana", password: PASSWORD });
    expect(ok.status).toBe("complete");
    const bad = await t.mutation(api.auth.signInWithUsernamePassword, { username: "dana", password: "wrong-password-123" });
    expect(bad).toMatchObject({ status: "error", userError: { error: "INVALID_CREDENTIALS" } });
  });

  test("the user row keeps no username or password", async () => {
    const userId = await signUp("dana");
    const user = await t.run((ctx) => ctx.db.get("users", userId));
    expect(Object.keys(user!).sort()).toEqual(["_creationTime", "_id"]);
  });
});

describe("staff.me", () => {
  test("signed out → null", async () => {
    expect(await t.query(api.staff.me, {})).toBeNull();
  });

  test("a new account has no role and no companies", async () => {
    const userId = await signUp("dana");
    expect(await me(userId)).toEqual({ username: "dana", staff: null });
  });

  test("an agent sees only the companies assigned to them", async () => {
    const userId = await signUp("dana");
    await t.mutation(internal.staff.grant, { username: "dana", role: "agent", companies: ["NOVA", "galil"] });
    const result = await me(userId);
    expect(result?.staff?.role).toBe("agent");
    expect(result?.staff?.office).toBe("tel_aviv");
    expect(result?.staff?.companies.map((c) => c.code).sort()).toEqual(["GALIL", "NOVA"]);
  });

  test("an admin sees every company", async () => {
    const userId = await signUp("root");
    await t.mutation(internal.staff.grant, { username: "root", role: "admin", companies: [] });
    const result = await me(userId);
    expect(result?.staff?.companies).toHaveLength(5);
  });

  test("a new account can read no company data", async () => {
    const userId = await signUp("dana");
    const company = await t.run((ctx) =>
      ctx.db
        .query("companies")
        .withIndex("by_code", (q) => q.eq("code", "NOVA"))
        .unique(),
    );
    const asDana = await signInAs(t, userId);
    await expect(
      asDana.mutation(api.requests.submit, { companyId: company!._id, channel: "manual", text: "טיסה לברלין" }),
    ).rejects.toThrow(/FORBIDDEN/);
  });
});

describe("staff.grant", () => {
  test("re-granting updates the same staff record and writes an audit row each time", async () => {
    const userId = await signUp("dana");
    await t.mutation(internal.staff.grant, { username: "dana", role: "agent", companies: ["NOVA"] });
    await t.mutation(internal.staff.grant, { username: "dana", role: "manager", companies: ["ORAN"], office: "haifa" });

    const staff = await t.run((ctx) =>
      ctx.db
        .query("staff")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
    );
    expect(staff).toHaveLength(1);
    expect(staff[0]).toMatchObject({ role: "manager", office: "haifa" });
    const audit = await t.run((ctx) =>
      ctx.db
        .query("audit_logs")
        .withIndex("by_entity", (q) => q.eq("entityTable", "staff").eq("entityId", staff[0]._id))
        .collect(),
    );
    expect(audit.map((a) => a.action)).toEqual(["staff.grant", "staff.grant"]);
  });

  test("unknown username, unknown company, or an agent with no company → refused", async () => {
    await signUp("dana");
    await expect(t.mutation(internal.staff.grant, { username: "nobody", role: "agent", companies: ["NOVA"] })).rejects.toThrow(
      /No account with username "nobody"/,
    );
    await expect(t.mutation(internal.staff.grant, { username: "dana", role: "agent", companies: ["XXX"] })).rejects.toThrow(
      /Unknown company code "XXX"/,
    );
    await expect(t.mutation(internal.staff.grant, { username: "dana", role: "agent", companies: [] })).rejects.toThrow(
      /at least one company/,
    );
  });
});

describe("the users screen (#65, ADR-35)", () => {
  const companyId = async (code: string) =>
    (await t.run((ctx) =>
      ctx.db
        .query("companies")
        .withIndex("by_code", (q) => q.eq("code", code))
        .unique(),
    ))!._id;
  const staffRow = (userId: Id<"users">) =>
    t.run((ctx) =>
      ctx.db
        .query("staff")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .unique(),
    );
  const auditFor = (entityId: string) =>
    t.run((ctx) =>
      ctx.db
        .query("audit_logs")
        .withIndex("by_entity", (q) => q.eq("entityTable", "staff").eq("entityId", entityId))
        .collect(),
    );

  test("only an admin or a manager may open it", async () => {
    await expect(t.query(api.staff.accounts, {})).rejects.toThrow(/UNAUTHENTICATED/);
    const waiting = await signUp("dana");
    await expect((await signInAs(t, waiting)).query(api.staff.accounts, {})).rejects.toThrow(/FORBIDDEN/);
    const agent = await signUp("avi");
    await t.mutation(internal.staff.grant, { username: "avi", role: "agent", companies: ["NOVA"] });
    const asAgent = await signInAs(t, agent);
    await expect(asAgent.query(api.staff.accounts, {})).rejects.toThrow(/FORBIDDEN/);
    await expect(asAgent.mutation(api.staff.setAccess, { userId: waiting, role: "agent", companyIds: [await companyId("NOVA")] })).rejects.toThrow(/FORBIDDEN/);
  });

  test("the admin sees waiting accounts first and approves one, with an audit row", async () => {
    const boss = await signUp("matzpon_boss");
    await t.mutation(internal.staff.grant, { username: "matzpon_boss", role: "admin", companies: [] });
    const dana = await signUp("dana");
    const asBoss = await signInAs(t, boss);

    const before = await asBoss.query(api.staff.accounts, {});
    expect(before.accounts.map((a) => [a.username, a.access?.role ?? null])).toEqual([
      ["dana", null],
      ["matzpon_boss", "admin"],
    ]);
    expect(before.accounts.find((a) => a.self)?.editable).toBe(false);
    expect(before.companies).toHaveLength(5);
    expect(before.roles).toContain("admin");

    const nova = await companyId("NOVA");
    await asBoss.mutation(api.staff.setAccess, { userId: dana, role: "agent", companyIds: [nova, nova] });
    const row = await staffRow(dana);
    expect(row).toMatchObject({ role: "agent", companyIds: [nova], office: "tel_aviv" });
    expect((await me(dana))?.staff?.companies.map((c) => c.code)).toEqual(["NOVA"]);
    const audit = await auditFor(row!._id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: "staff.approve", actorType: "user", actorId: boss });
    expect(JSON.parse(audit[0].details!)).toEqual({ role: "agent", companies: ["NOVA"] });
  });

  test("change and revoke: the account goes back to waiting and reads nothing", async () => {
    const boss = await signUp("matzpon_boss");
    await t.mutation(internal.staff.grant, { username: "matzpon_boss", role: "admin", companies: [] });
    const dana = await signUp("dana");
    await t.mutation(internal.staff.grant, { username: "dana", role: "agent", companies: ["NOVA"] });
    const asBoss = await signInAs(t, boss);

    await asBoss.mutation(api.staff.setAccess, { userId: dana, role: "admin", companyIds: [await companyId("NOVA")] });
    expect(await staffRow(dana)).toMatchObject({ role: "admin", companyIds: [] }); // an admin sees all companies
    const staffId = (await staffRow(dana))!._id;

    await asBoss.mutation(api.staff.revokeAccess, { userId: dana });
    expect(await staffRow(dana)).toBeNull();
    expect(await me(dana)).toEqual({ username: "dana", staff: null });
    expect((await auditFor(staffId)).map((a) => a.action)).toEqual(["staff.grant", "staff.change", "staff.revoke"]);
    await expect(asBoss.mutation(api.staff.revokeAccess, { userId: dana })).rejects.toThrow(/NO_ACCESS/);
  });

  test("nobody changes or revokes their own access; a working role needs a company", async () => {
    const boss = await signUp("matzpon_boss");
    await t.mutation(internal.staff.grant, { username: "matzpon_boss", role: "admin", companies: [] });
    const dana = await signUp("dana");
    const asBoss = await signInAs(t, boss);
    await expect(asBoss.mutation(api.staff.setAccess, { userId: boss, role: "agent", companyIds: [await companyId("NOVA")] })).rejects.toThrow(/SELF/);
    await expect(asBoss.mutation(api.staff.revokeAccess, { userId: boss })).rejects.toThrow(/SELF/);
    await expect(asBoss.mutation(api.staff.setAccess, { userId: dana, role: "agent", companyIds: [] })).rejects.toThrow(/NO_COMPANY/);
  });

  test("a manager gives only working roles, only on their own companies, and never edits an admin or manager", async () => {
    const mgr = await signUp("dana_mgr");
    await t.mutation(internal.staff.grant, { username: "dana_mgr", role: "manager", companies: ["NOVA", "GALIL"] });
    const boss = await signUp("matzpon_boss");
    await t.mutation(internal.staff.grant, { username: "matzpon_boss", role: "admin", companies: [] });
    const other = await signUp("oran_agent");
    await t.mutation(internal.staff.grant, { username: "oran_agent", role: "agent", companies: ["ORAN"] });
    const newbie = await signUp("newbie");
    const asMgr = await signInAs(t, mgr);
    const [nova, oran] = [await companyId("NOVA"), await companyId("ORAN")];

    const view = await asMgr.query(api.staff.accounts, {});
    expect(view.roles).toEqual(["agent", "on_call", "accountant"]);
    expect(view.companies.map((c) => c.code).sort()).toEqual(["GALIL", "NOVA"]);
    const byName = Object.fromEntries(view.accounts.map((a) => [a.username, a]));
    expect(byName.newbie.editable).toBe(true);
    expect(byName.matzpon_boss.editable).toBe(false);
    expect(byName.oran_agent).toMatchObject({ editable: false, access: { companies: [], otherCompanies: 1 } });

    await asMgr.mutation(api.staff.setAccess, { userId: newbie, role: "on_call", companyIds: [nova] });
    expect(await staffRow(newbie)).toMatchObject({ role: "on_call", companyIds: [nova] });

    await expect(asMgr.mutation(api.staff.setAccess, { userId: newbie, role: "manager", companyIds: [nova] })).rejects.toThrow(/FORBIDDEN_ROLE/);
    await expect(asMgr.mutation(api.staff.setAccess, { userId: newbie, role: "admin", companyIds: [] })).rejects.toThrow(/FORBIDDEN_ROLE/);
    await expect(asMgr.mutation(api.staff.setAccess, { userId: newbie, role: "agent", companyIds: [oran] })).rejects.toThrow(/FORBIDDEN_COMPANY/);
    await expect(asMgr.mutation(api.staff.revokeAccess, { userId: boss })).rejects.toThrow(/FORBIDDEN_TARGET/);
    await expect(asMgr.mutation(api.staff.revokeAccess, { userId: other })).rejects.toThrow(/FORBIDDEN_TARGET/);
    await asMgr.mutation(api.staff.revokeAccess, { userId: newbie });
    expect(await staffRow(newbie)).toBeNull();
  });
});
