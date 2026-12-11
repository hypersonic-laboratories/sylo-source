/**
 * The confirm over a long-pressed message's Delete: a centred alert, "Delete message?", its Delete (red) and Cancel. It is the side chats'
 * dialog (../sidechats/ThreadMenu), in a modal of its own over the chat. The chat screen mounts it once; it shows while a Delete waits.
 */
import { Modal } from "react-native";

import { FloatScope, haptic } from "@/design";
import { Dialog } from "@/features/sidechats/ThreadMenu";
import { cancelDelete, confirmDelete, DELETE_TITLE, deleteBody, useDeleteAsk } from "./delete-message";
import { deleteLive } from "./live-chat";

/** Floats over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the page never shows through it. */
export function DeleteMessageDialog() {
  return (
    <FloatScope>
      <DeleteMessageDialogLayer />
    </FloatScope>
  );
}

function DeleteMessageDialogLayer() {
  const ask = useDeleteAsk((s) => s.ask);
  if (ask === null) return null;
  return (
    <Modal transparent visible animationType="none" onRequestClose={cancelDelete} statusBarTranslucent>
      <Dialog
        title={DELETE_TITLE()}
        body={deleteBody(ask.attached)}
        onEscape={cancelDelete}
        actions={[
          { label: "Cancel", onPress: cancelDelete },
          {
            label: "Delete",
            danger: true,
            onPress: () => {
              haptic("heavy");
              confirmDelete(deleteLive, ask);
            },
          },
        ]}
      />
    </Modal>
  );
}
