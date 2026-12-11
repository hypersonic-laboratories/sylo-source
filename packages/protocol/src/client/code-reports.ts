// A host's reports of a coding run, numbered and ended with a result (the client protocol, rules 882 to 884), and the commands a run's model gives the
// `sylo` tool (rules 1036 and 1037).

/**
 * The minor that added `seq` to `host_code` and its event `result` (rules 882 to 884). The highest, so `PROTOCOL_MINOR` and the server's follow it.
 * This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const CODE_REPORT_MINOR = 91;

/** The highest `seq` a report carries (rule 882). */
export const MAX_CODE_SEQ = 2_147_483_647;
/** The longest `text` of a `result` (rule 883): the program's last words. The host cuts at 8000 UTF-16 units, which the codec's count of characters always admits. */
export const MAX_CODE_RESULT_TEXT = 8000;

/**
 * The minor that added the events `command` and `command_over` to `host_code` (rules 1036 and 1037): the command line the model of a coding run wrote with
 * the `sylo` tool, and its end. The highest, so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a
 * renumbering touches.
 */
export const CODE_COMMAND_MINOR = 210;
/** The longest `command` of a `command` event (rule 1036), in UTF-16 units: a line the model wrote, which the host sends whole or not at all. */
export const MAX_CODE_COMMAND = 4000;
