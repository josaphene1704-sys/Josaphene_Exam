"use client";

// Sign-in and sign-up form (username + password, Convex Auth). The hooks send the call to
// /auth/signin, which keeps the refresh token in an httpOnly cookie. Design system: ADR-36.
import {
  useSignInWithUsernamePassword,
  useSignUpWithUsernamePassword,
} from "@convex-dev/auth/methods/username-password/react";
import { DEFAULT_MIN_PASSWORD_LENGTH } from "@convex-dev/auth/methods/username-password";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/convex/_generated/api";

type SignInResult = Awaited<ReturnType<ReturnType<typeof useSignInWithUsernamePassword>["signIn"]>>;
type SignUpResult = Awaited<ReturnType<ReturnType<typeof useSignUpWithUsernamePassword>["signUp"]>>;
type UserError = Extract<SignInResult | SignUpResult, { status: "error" }>["userError"];

/** Hebrew message for every error the method can return. A new error code breaks the build. */
function errorMessage(userError: UserError): string {
  switch (userError.error) {
    case "USER_NOT_FOUND":
    case "INVALID_CREDENTIALS":
      return "שם המשתמש או הסיסמה שגויים.";
    case "RATE_LIMITED":
      return `יותר מדי ניסיונות. נסו שוב בעוד ${Math.ceil(userError.retryAfterMs / 1000)} שניות.`;
    case "USERNAME_TAKEN":
      return "שם המשתמש הזה כבר תפוס.";
    case "USERNAME_TOO_SHORT":
      return `שם המשתמש צריך להיות באורך ${userError.minimumLength} תווים לפחות.`;
    case "USERNAME_TOO_LONG":
      return `שם המשתמש יכול להיות באורך ${userError.maximumLength} תווים לכל היותר.`;
    case "USERNAME_HAS_SURROUNDING_WHITESPACE":
      return "שם המשתמש לא יכול להתחיל או להסתיים ברווח.";
    case "USERNAME_HAS_INVALID_CHARACTERS":
      return "שם המשתמש מכיל תווים שאינם מותרים. מומלץ להשתמש באותיות באנגלית, ספרות ונקודה.";
    case "PASSWORD_TOO_SHORT":
      return `הסיסמה צריכה להיות באורך ${userError.minimumLength} תווים לפחות.`;
    case "PASSWORD_TOO_LONG":
      return `הסיסמה יכולה להיות באורך ${userError.maximumLength} תווים לכל היותר.`;
    case "PASSWORD_HAS_SURROUNDING_WHITESPACE":
      return "הסיסמה לא יכולה להתחיל או להסתיים ברווח.";
    case "PASSWORD_TOO_COMMON":
      return "הסיסמה הזו נפוצה מדי. בחרו סיסמה אחרת.";
    case "OTHER_ERROR":
      console.error("Auth failed:", userError.cause);
      return "משהו השתבש. נסו שוב.";
    default:
      userError satisfies never;
      return "משהו השתבש. נסו שוב.";
  }
}

const TEXT = {
  signin: { title: "כניסה", submit: "כניסה", pending: "נכנסים…", other: "אין לך חשבון?", otherLink: "להרשמה" },
  signup: { title: "הרשמה", submit: "יצירת חשבון", pending: "יוצרים חשבון…", other: "כבר יש לך חשבון?", otherLink: "לכניסה" },
} as const;

export function AuthForm({ mode }: { mode: "signin" | "signup" }) {
  const { signIn, pending: signingIn } = useSignInWithUsernamePassword(api.auth);
  const { signUp, pending: signingUp } = useSignUpWithUsernamePassword(api.auth);
  const pending = signingIn || signingUp;
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const text = TEXT[mode];

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <form
        className="w-full max-w-sm space-y-5 rounded-lg border border-slate-200/80 bg-white p-8 shadow-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          const credentials = { username, password };
          const result = mode === "signin" ? await signIn(credentials) : await signUp(credentials);
          if (result.status === "complete") {
            router.replace("/");
            router.refresh();
            return;
          }
          setError(errorMessage(result.userError));
        }}
      >
        <div>
          <p className="flex items-baseline gap-2 text-sm">
            <span className="font-bold tracking-tight text-slate-900">מצפן עסקים</span>
            <span aria-hidden className="text-slate-300">
              |
            </span>
            <span className="text-slate-500">מערכת ניהול נסיעות AI</span>
          </p>
          <h1 className="mt-3 text-2xl font-semibold text-slate-900">{text.title}</h1>
        </div>

        <label htmlFor="username" className="block space-y-1">
          <span className="text-sm font-medium text-slate-700">שם משתמש</span>
          <input
            // Static id and name help password managers
            id="username"
            name="username"
            type="text"
            dir="ltr"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            required
            disabled={pending}
            className="w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </label>

        <label htmlFor="password" className="block space-y-1">
          <span className="text-sm font-medium text-slate-700">סיסמה</span>
          <input
            id="password"
            name="password"
            type="password"
            dir="ltr"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === "signin" ? "current-password" : "new-password"}
            minLength={mode === "signup" ? DEFAULT_MIN_PASSWORD_LENGTH : undefined}
            required
            disabled={pending}
            className="w-full rounded-md border border-slate-300 px-3 py-2 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </label>

        {error ? (
          <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {error}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={pending}
          className="w-full rounded-md bg-indigo-600 px-4 py-2 font-medium text-white shadow-sm hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 focus-visible:ring-offset-1 disabled:opacity-60"
        >
          {pending ? text.pending : text.submit}
        </button>

        <div className="space-y-2 border-t border-slate-200 pt-4 text-center">
          <p className="text-sm text-slate-600">{text.other}</p>
          <Link
            href={mode === "signin" ? "/signup" : "/signin"}
            className="block w-full rounded-md border border-slate-300 px-4 py-2 font-medium text-slate-700 shadow-sm hover:bg-slate-50"
          >
            {text.otherLink}
          </Link>
        </div>
      </form>
    </main>
  );
}
