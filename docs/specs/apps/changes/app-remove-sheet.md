# Removing a Hub app asks once, and its files can be saved

- **PR:** #2959
- **Rules:** 18 and 21 (no new rule number; the wire is the client protocol's capability `app_folders`, changes/app_folders.md)

Rule 21 said removing a Hub tool app deletes its saved items and its files, with no prompt. Now a removal the person starts asks once: a sheet that says what the app keeps ("Removes Price
Watch and the 214 MB it keeps") and, when the app has files in its folder and the person's Sylo speaks `app_folders`, offers "Save its files to Drive" before "Remove". Saving moves the
app's files into the person's Files, marked as from the app, with no bytes copied; only then is the app removed, and a save that does not go through removes nothing. "Remove" deletes
what the app keeps, as before. A withdrawal by the Hub asks nothing, offers nothing and never keeps the app's files.

Clear this app's data, on the app's page in Storage, deletes the app's files and saved items through the same wipe the removal uses and leaves the app installed and empty. The app's page
lists its files read only; a file opens in the viewer, and "Save a copy to Drive" makes a file of the person's own from it. A file in an app's folder is not deleted, renamed or edited
one by one: only Clear and Remove delete it.

The count the sheet and the Clear toast give is what the wipe frees: the bytes of the app's folder and of its saved items. The app's usage line also counts files its tasks made, which
neither Clear nor Remove frees.
