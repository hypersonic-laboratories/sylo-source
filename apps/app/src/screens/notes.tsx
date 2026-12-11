/**
 * All notes (Mepedia → All notes, /notes): the sheet lives in src/features/mepedia/noted/NotesSheet.tsx. The root stack presents it
 * (app/_layout.tsx) as a native form sheet over the globe on the phone, exactly as the onboarding country picker, and a dialog on the
 * web; the sheet itself opens only where the pages are the list's notes and otherwise goes back to the globe.
 */
import { NotesSheet } from "@/features/mepedia/noted/NotesSheet";

export default NotesSheet;
