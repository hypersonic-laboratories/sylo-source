import { t } from "@lingui/core/macro";
import type { TabMenu } from "@/nav/TabAction";

/** What the title's New sheet offers: upload files, upload a photo (phones), a new folder, Locked and Select. */
export function addMenu(on: {
  upload: () => void;
  photos?: () => void;
  newFolder: () => void;
  select?: () => void;
  locked?: TabMenu["items"][number];
}): TabMenu {
  const items: TabMenu["items"][number][] = [
    { key: "upload", label: t`Upload files`, icon: { ios: "arrow.up.doc", material: "upload_file" }, onPress: on.upload },
  ];
  if (on.photos) items.push({ key: "photos", label: t`Upload photo`, icon: { ios: "photo", material: "photo_library" }, onPress: on.photos });
  items.push({ key: "folder", label: t`New folder`, icon: { ios: "folder.badge.plus", material: "create_new_folder" }, onPress: on.newFolder });
  if (on.locked) items.push(on.locked);
  if (on.select) items.push({ key: "select", label: t`Select`, icon: { ios: "checkmark.circle", material: "check_circle" }, onPress: on.select });
  return { label: t({ message: "New", context: "add to Drive" }), hint: t`Upload files, or make a folder`, items };
}
