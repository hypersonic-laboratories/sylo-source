/** Where the cards stand among the rows of the list being drawn, for the rows to read (./RowRequests.tsx): nothing where no card stands. */
import { createContext } from "react";
import { NO_PLACES } from "./request-places";

export const CardPlacesContext = createContext(NO_PLACES);
