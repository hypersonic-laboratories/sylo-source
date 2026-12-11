// What the diagnostic log holds of a person goes with their session: any words in its entries, and the switch that allowed them, which is the
// next person's to turn on. Called as the session ends (auth/endSession.ts), for a log out, a deleted account and a removed device alike.
import { appLog } from "./app-log.ts";
import { detailSetting } from "./detail-setting.ts";

export function forgetPersonsDetail(): void {
  detailSetting.set(false);
  // the setting's own change does this too, but a setting already off must still leave the log clean
  appLog.setDetail(false);
  appLog.flush();
}
