import Link from "next/link";
import { AuthShell, FormSuccess, FormError } from "@/components/auth/AuthShell";
import { VerifyEmailForm } from "./VerifyEmailForm";

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; email?: string }>;
}) {
  const sp = await searchParams;
  return (
    <AuthShell
      title="Verify your email"
      subtitle={
        sp.email
          ? `Verification link sent to ${sp.email}`
          : "Open the verification link in your email, or paste its code below"
      }
      footer={
        <Link href="/login" className="hover:underline">
          Back to sign in
        </Link>
      }
    >
      <VerifyEmailForm initialToken={sp.token ?? ""} email={sp.email ?? ""} />
    </AuthShell>
  );
}

export { FormSuccess, FormError };
