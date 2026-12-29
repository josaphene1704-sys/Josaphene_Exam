import { AuthForm } from "@/src/components/AuthForm";

export const metadata = { title: "כניסה · מצפן AI" };

export default function SignInPage() {
  return <AuthForm mode="signin" />;
}
