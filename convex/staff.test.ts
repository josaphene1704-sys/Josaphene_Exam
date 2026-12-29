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
