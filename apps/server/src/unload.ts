import type { beforeUnloadDocumentPayload } from "@hocuspocus/server";

/**
 * Hocuspocus unloads by name, and tries twice when the last connection closes. If the project was reopened in
 * between, the late attempt would drop the new document from memory while people are using it: the next ones to
 * arrive would load a second copy, and each copy would overwrite the other in the database.
 */
export const unloadHooks = {
  async beforeUnloadDocument({ instance, documentName, document }: beforeUnloadDocumentPayload) {
    // Throwing cancels this attempt; without a message, nothing is logged.
    if (instance.documents.get(documentName) !== document) throw { reason: "replaced" };
  },
};
