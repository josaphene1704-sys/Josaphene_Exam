import { AuthForm } from "@/src/components/AuthForm";

export const metadata = { title: "הרשמה · מצפן AI" };

export default function SignUpPage() {
  return <AuthForm mode="signup" />;
}
