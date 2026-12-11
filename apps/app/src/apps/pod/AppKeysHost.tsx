/**
 * The Keys and sign-ins sheet over a pod app's screen, wired: the keys the manifest declares, which are set (from the pod's `app_secrets`), and Save and Clear as the two frames that
 * carry a key. It covers whatever is behind it (the app's view, its grant sheet or its detail page) and closes back to it.
 */

import { t } from "@lingui/core/macro";
import { Modal } from "react-native";
import { AppSecretsSheet } from "@/features/apps-host/AppSecretsSheet";
import { useLanguageUpdates } from "@/i18n/updates";
import { type PodInfoChat, useKeyActions, usePodInfo } from "./use-pod-info";

export function AppKeysHost({
  chat,
  registryId,
  focus,
  onClose,
}: {
  chat: PodInfoChat | undefined;
  registryId: string;
  focus?: string | undefined;
  onClose: () => void;
}) {
  useLanguageUpdates();
  const info = usePodInfo(chat, registryId);
  const actions = useKeyActions(chat, registryId, info.keys);
  const declared = info.manifest?.app.secrets ?? [];
  return (
    <Modal visible animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <AppSecretsSheet
        app={info.item?.title ?? t`This app`}
        keys={declared.map((each) => ({ name: each.name, label: each.label, help: each.help, origins: each.origins }))}
        state={info.keys}
        outcome={actions.outcome}
        focus={focus}
        available={info.takesKeys}
        onSave={actions.save}
        onClear={actions.clear}
        onClose={onClose}
      />
    </Modal>
  );
}
