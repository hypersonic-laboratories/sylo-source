/**
 * The phone check, when the backend asks for one after sign-in: src/core's own screen, as it is. Checked, the
 * page goes on by itself; signing out from here goes back to the start.
 */
import { useState } from "react";
import { View } from "react-native";
import { useSharedValue } from "react-native-reanimated";

import { endSession } from "@/auth/endSession";
import { PhoneStepScreen } from "@/core/auth/phone-step-screen";
import { ThemeProvider as CoreTheme } from "@/core/theme/theme";
import { useTheme } from "@/design";
import { StepMascot } from "@/features/onboarding/StepMascot";
import { StepBack, StepTop } from "@/features/onboarding/StepTop";
import { useOnward } from "@/session/onward";
import { useSession } from "@/session/session";

export default function VerifyRoute() {
  const { scheme } = useTheme();
  const tilt = useSharedValue(0);
  const offered = useSession((s) => s.phoneCheck);
  const verified = useSession((s) => s.verified);
  // why: a taken code closes the gate, and the check with it, while the account is still being checked: the step
  // stays up, busy, until it's replaced, instead of leaving a blank page
  const [check, setCheck] = useState(offered);
  if (offered !== undefined && offered !== check) setCheck(offered);
  useOnward(["verify"]);
  if (!check) return null;
  const signOut = () => void endSession();
  return (
    <CoreTheme scheme={scheme}>
      <View style={{ flex: 1 }}>
        <PhoneStepScreen
          check={check}
          onVerified={verified}
          onSignOut={signOut}
          top={
            <>
              <StepTop onBack={signOut} />
              <StepMascot tilt={tilt} />
            </>
          }
        />
        <StepBack onBack={signOut} />
      </View>
    </CoreTheme>
  );
}
