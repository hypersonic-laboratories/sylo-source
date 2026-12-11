import { t } from "@lingui/core/macro";

/** The words of the "Include error text" switch in Data controls, which says what this device's diagnostic log may hold. */
export const DETAIL_WORDS = {
  get group() {
    return t`App activity`;
  },
  get note() {
    return t`A private, encrypted record of how the app runs on this device: codes and timings, not what you write.`;
  },
  get title() {
    return t`Include error text`;
  },
  get line() {
    return t`Adds error messages to the record, with emails, keys and long numbers removed.`;
  },
};
