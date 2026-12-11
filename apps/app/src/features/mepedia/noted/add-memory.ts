import { t } from "@lingui/core/macro";

/** What the + in Mepedia's header says (Add a fact) and puts in Chat's message box (../header). The draft ends where the person's own words begin. */
export const ADD_MEMORY = {
  get label() {
    return t`Add a fact`;
  },
  get draft() {
    return t`Remember that `;
  },
};
