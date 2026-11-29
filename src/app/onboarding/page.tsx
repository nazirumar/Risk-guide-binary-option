import { AuthShell } from "@/components/auth/AuthShell";
import { OnboardingWizard } from "./OnboardingWizard";

export default function OnboardingPage() {
  return (
    <AuthShell
      title="Welcome to RiskGuard"
      subtitle="A few quick details to personalize your workspace"
    >
      <OnboardingWizard />
    </AuthShell>
  );
}
