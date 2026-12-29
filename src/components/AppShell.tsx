"use client";

// The frame of the agent app: who is signed in, their role, the company they work on, and
// sign-out. The work screen (queue, draft, approval buttons) comes in issue #23.
import { useAuthActions } from "@convex-dev/auth/react";
import { usePreloadedQuery, type Preloaded } from "convex/react";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { OFFICE_LABELS, ROLE_LABELS } from "@/src/lib/labels";

export function AppShell({ preloadedMe }: { preloadedMe: Preloaded<typeof api.staff.me> }) {
  const me = usePreloadedQuery(preloadedMe);
  const { signOut } = useAuthActions();
  const router = useRouter();
  const [chosen, setChosen] = useState<Id<"companies"> | null>(null);

  const companies = me?.staff?.companies ?? [];
  // The chosen company, or the first one while none is chosen (or the chosen one was removed).
  const company = companies.find((c) => c._id === chosen) ?? companies[0] ?? null;

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center gap-4 border-b border-slate-200 bg-white px-6 py-3">
        <span className="text-lg font-semibold text-sky-800">מצפן AI</span>

        {company ? (
          <label className="flex items-center gap-2 text-sm">
            <span className="text-slate-600">חברה:</span>
            <select
              value={company._id}
              onChange={(e) => setChosen(e.target.value as Id<"companies">)}
              className="rounded-md border border-slate-300 bg-white px-2 py-1"
            >
              {companies.map((c) => (
                <option key={c._id} value={c._id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <div className="ms-auto flex items-center gap-3 text-sm">
          {me ? (
            <span>
              <span className="font-medium" dir="ltr">
                {me.username}
              </span>
              {me.staff ? (
                <span className="text-slate-600">
                  {" · "}
                  {ROLE_LABELS[me.staff.role]} · {OFFICE_LABELS[me.staff.office]}
                </span>
              ) : null}
            </span>
          ) : null}
          <button
            type="button"
            onClick={async () => {
              await signOut();
              router.push("/signin");
            }}
            className="rounded-md border border-slate-300 px-3 py-1 hover:bg-slate-100"
          >
            יציאה
          </button>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center p-6">
        {me?.staff === null ? (
          <Notice title="החשבון ממתין לשיוך תפקיד">
            החשבון נוצר, אבל עוד לא שויך לתפקיד ולחברות. מנהל/ת המערכת צריך/ה לשייך אותו, ואז המסך ייפתח.
          </Notice>
        ) : company ? (
          <Notice title={company.name}>מסך העבודה (תור הבקשות, הטיוטה וכפתורי האישור) ייבנה במשימה #23.</Notice>
        ) : me?.staff ? (
          <Notice title="אין חברות משויכות">לחשבון הזה לא שויכה אף חברה.</Notice>
        ) : null}
      </main>
    </div>
  );
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="max-w-md rounded-xl border border-slate-200 bg-white p-8 text-center shadow-sm">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="mt-2 text-slate-600">{children}</p>
    </section>
  );
}
