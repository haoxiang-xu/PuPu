import { useCallback, useRef, useState } from "react";
import {
  deleteAttachmentPayload,
  loadAttachmentPayload,
  saveAttachmentPayload,
} from "../../../SERVICEs/attachment_storage";
import {
  getChatsStore,
  updateChatDraft,
} from "../../../SERVICEs/chat_storage";
import { toast } from "../../../SERVICEs/toast";
import {
  createAttachmentPrompt,
  getFileExtension,
  guessMimeTypeFromExtension,
  parseDataUrl,
  readFileAsDataUrl,
} from "../utils/chat_attachment_utils";

const FYI_HISTORY_WRAPPER = (text) =>
  `<fyi_message>\n(sent while you were working on the previous response)\n${text}\n</fyi_message>`;

export const useChatAttachments = ({
  chatId,
  initialDraftAttachments = [],
  draftAttachments: controlledDraftAttachments,
  setDraftAttachments: controlledSetDraftAttachments,
  attachmentsEnabled,
  attachmentsDisabledReason,
  supportsImageAttachments,
  supportsPdfAttachments,
  allowCliAttachments = false,
  setStreamError,
  maxAttachmentBytes,
  maxAttachmentCount,
}) => {
  const [internalDraftAttachments, setInternalDraftAttachments] = useState(
    () => initialDraftAttachments || [],
  );
  const draftAttachments =
    controlledDraftAttachments !== undefined
      ? controlledDraftAttachments
      : internalDraftAttachments;
  const setDraftAttachments =
    typeof controlledSetDraftAttachments === "function"
      ? controlledSetDraftAttachments
      : setInternalDraftAttachments;
  const attachmentFileInputRef = useRef(null);
  const attachmentPayloadByChatRef = useRef(new Map());
  const activeChatIdRef = useRef(chatId);
  activeChatIdRef.current = chatId;

  const appendDraftAttachments = useCallback(
    (targetChatId, attachments = []) => {
      if (
        !targetChatId ||
        !Array.isArray(attachments) ||
        attachments.length === 0
      ) {
        return;
      }

      if (activeChatIdRef.current === targetChatId) {
        setDraftAttachments((previous) => {
          const current = Array.isArray(previous) ? previous : [];
          return [...current, ...attachments];
        });
        return;
      }

      const targetDraftAttachments =
        getChatsStore()?.chatsById?.[targetChatId]?.draft?.attachments;
      updateChatDraft(
        targetChatId,
        {
          attachments: [
            ...(Array.isArray(targetDraftAttachments)
              ? targetDraftAttachments
              : []),
            ...attachments,
          ],
        },
        { source: "chat-page" },
      );
    },
    [setDraftAttachments],
  );

  const getOrCreateChatAttachmentPayloadMap = useCallback((targetChatId) => {
    if (!targetChatId) {
      return null;
    }
    const existing = attachmentPayloadByChatRef.current.get(targetChatId);
    if (existing instanceof Map) {
      return existing;
    }
    const created = new Map();
    attachmentPayloadByChatRef.current.set(targetChatId, created);
    return created;
  }, []);

  const rememberAttachmentPayloads = useCallback(
    (targetChatId, payloadEntries = []) => {
      const payloadMap = getOrCreateChatAttachmentPayloadMap(targetChatId);
      if (!payloadMap || !Array.isArray(payloadEntries)) {
        return;
      }

      payloadEntries.forEach((entry) => {
        if (!entry || typeof entry !== "object") {
          return;
        }
        const attachmentId =
          typeof entry.id === "string" && entry.id.trim()
            ? entry.id.trim()
            : "";
        if (
          !attachmentId ||
          !entry.payload ||
          typeof entry.payload !== "object"
        ) {
          return;
        }
        payloadMap.set(attachmentId, entry.payload);
      });
    },
    [getOrCreateChatAttachmentPayloadMap],
  );

  const removeAttachmentPayload = useCallback((targetChatId, attachmentId) => {
    if (!targetChatId || !attachmentId) {
      return;
    }
    const payloadMap = attachmentPayloadByChatRef.current.get(targetChatId);
    if (!(payloadMap instanceof Map)) {
      return;
    }
    payloadMap.delete(attachmentId);
  }, []);

  const resolveAttachmentPayloads = useCallback((targetChatId, attachments = []) => {
    const normalizedAttachments = Array.isArray(attachments) ? attachments : [];
    if (normalizedAttachments.length === 0) {
      return { payloads: [], missingAttachmentNames: [] };
    }

    const payloadMap = attachmentPayloadByChatRef.current.get(targetChatId);
    const payloads = [];
    const missingAttachmentNames = [];

    normalizedAttachments.forEach((attachment, index) => {
      const attachmentId =
        typeof attachment?.id === "string" && attachment.id.trim()
          ? attachment.id.trim()
          : "";
      const attachmentName =
        typeof attachment?.name === "string" && attachment.name.trim()
          ? attachment.name.trim()
          : `attachment-${index + 1}`;
      const payload =
        attachmentId && payloadMap instanceof Map
          ? payloadMap.get(attachmentId)
          : null;

      if (payload && typeof payload === "object") {
        payloads.push(payload);
      } else {
        missingAttachmentNames.push(attachmentName);
      }
    });

    return { payloads, missingAttachmentNames };
  }, []);

  const hydrateAttachmentPayloads = useCallback(
    async (targetChatId, attachments = []) => {
      const payloadMap = getOrCreateChatAttachmentPayloadMap(targetChatId);
      if (!payloadMap) {
        return;
      }

      for (const attachment of attachments) {
        if (attachment?.id && !payloadMap.has(attachment.id)) {
          let hydratedPayload = await loadAttachmentPayload(attachment.id);
          if (!hydratedPayload && attachment.artifactRef && attachment.operationId && window.openboxOfflineAPI?.readMedia) {
            try { hydratedPayload = await window.openboxOfflineAPI.readMedia({ chat_id:targetChatId, operation_id:attachment.operationId,
              id:attachment.id, name:attachment.name, mime_type:attachment.mimeType, size:attachment.size, sha256:attachment.sha256, artifact_ref:attachment.artifactRef }); }
            catch (_) { /* Missing verified artifacts remain missing; never invent a replacement. */ }
          }
          if (hydratedPayload) {
            payloadMap.set(attachment.id, hydratedPayload);
          }
        }
      }
    },
    [getOrCreateChatAttachmentPayloadMap],
  );

  const buildHistoryForModel = useCallback((baseMessages, targetChatId) => {
    const normalizedBaseMessages = Array.isArray(baseMessages)
      ? baseMessages
      : [];
    const payloadMap = attachmentPayloadByChatRef.current.get(targetChatId);

    return normalizedBaseMessages
      .filter((message) => {
        if (!message || typeof message !== "object") {
          return false;
        }
        return ["system", "user", "assistant"].includes(message.role);
      })
      .flatMap((message) => {
        const role = message.role;
        if (role !== "user") {
          const fyiMessages =
            role === "assistant" && Array.isArray(message.interjections)
              ? message.interjections
                  .filter((it) => it && it.type === "fyi" && it.text)
                  .map((it) => ({
                    role: "user",
                    content: FYI_HISTORY_WRAPPER(it.text),
                  }))
              : [];

          if (typeof message.content !== "string" || !message.content.trim()) {
            return fyiMessages;
          }
          return [...fyiMessages, { role, content: message.content }];
        }

        const textContent =
          typeof message.content === "string" ? message.content.trim() : "";
        const attachmentMeta = Array.isArray(message.attachments)
          ? message.attachments
          : [];

        const contentBlocks = [];
        if (textContent) {
          contentBlocks.push({
            type: "text",
            text: textContent,
          });
        }

        attachmentMeta.forEach((attachment) => {
          const attachmentId =
            typeof attachment?.id === "string" && attachment.id.trim()
              ? attachment.id.trim()
              : "";
          if (!attachmentId || !(payloadMap instanceof Map)) {
            return;
          }
          const payload = payloadMap.get(attachmentId);
          if (payload && typeof payload === "object") {
            contentBlocks.push(payload);
          }
        });

        if (contentBlocks.length === 0) {
          if (!textContent) {
            return null;
          }
          return {
            role,
            content: textContent,
          };
        }

        if (
          contentBlocks.length === 1 &&
          contentBlocks[0]?.type === "text" &&
          typeof contentBlocks[0]?.text === "string"
        ) {
          return {
            role,
            content: contentBlocks[0].text,
          };
        }

        return {
          role,
          content: contentBlocks,
        };
      })
      .filter(Boolean);
  }, []);

  const processFiles = useCallback(
    async (rawFiles) => {
      const targetChatId = chatId;
      if (!targetChatId || rawFiles.length === 0) {
        return;
      }

      if (!attachmentsEnabled) {
        setStreamError(
          attachmentsDisabledReason ||
            "Current model does not support image or file inputs.",
        );
        return;
      }

      const currentAttachmentCount = Array.isArray(draftAttachments)
        ? draftAttachments.length
        : 0;
      if (currentAttachmentCount >= maxAttachmentCount) {
        setStreamError(
          `You can attach up to ${maxAttachmentCount} files per message.`,
        );
        return;
      }

      const remainingSlots = maxAttachmentCount - currentAttachmentCount;
      const files = rawFiles.slice(0, remainingSlots);
      const warnings = [];
      if (rawFiles.length > remainingSlots) {
        warnings.push(
          `Only ${remainingSlots} additional attachment(s) were accepted.`,
        );
      }

      const attachmentEntries = [];
      const payloadEntries = [];

      for (const file of files) {
        const fileSize = Number(file?.size) || 0;
        const fileName =
          typeof file?.name === "string" && file.name.trim()
            ? file.name.trim()
            : "attachment";
        const ext = getFileExtension(fileName);
        const fallbackMimeType = guessMimeTypeFromExtension(ext);
        const mimeTypeRaw =
          typeof file?.type === "string" && file.type.trim()
            ? file.type.trim().toLowerCase()
            : fallbackMimeType;
        const isPdf = mimeTypeRaw === "application/pdf" || ext === "pdf";
        const isImage = mimeTypeRaw.startsWith("image/");
        const isText = allowCliAttachments && (mimeTypeRaw === "text/plain" || ext === "txt");

        if (!isPdf && !isImage && !isText) {
          warnings.push(
            `Skipped "${fileName}": only images and PDFs are supported.`,
          );
          continue;
        }

        if (fileSize <= 0 || fileSize > maxAttachmentBytes) {
          warnings.push(
            `Skipped "${fileName}": file size must be between 1 byte and ${Math.floor(maxAttachmentBytes / (1024 * 1024))}MB.`,
          );
          continue;
        }

        if (isPdf && !supportsPdfAttachments && !allowCliAttachments) {
          warnings.push(
            `Skipped "${fileName}": current model does not support PDF input.`,
          );
          continue;
        }

        if (isImage && !supportsImageAttachments && !allowCliAttachments) {
          warnings.push(
            `Skipped "${fileName}": current model does not support image input.`,
          );
          continue;
        }

        let parsedDataUrl = null;
        try {
          const dataUrl = await readFileAsDataUrl(file);
          parsedDataUrl = parseDataUrl(dataUrl);
        } catch (_error) {
          parsedDataUrl = null;
        }

        if (!parsedDataUrl || !parsedDataUrl.data) {
          warnings.push(`Skipped "${fileName}": failed to read file data.`);
          continue;
        }

        const normalizedMimeType = isPdf ? "application/pdf" : isText ? "text/plain"
          : parsedDataUrl.mimeType || mimeTypeRaw || fallbackMimeType;
        if (!isPdf && !isText && !normalizedMimeType.startsWith("image/")) {
          warnings.push(`Skipped "${fileName}": invalid image format.`);
          continue;
        }

        const attachmentId = `att-${Date.now()}-${Math.random().toString(16).slice(2)}`;
        const attachmentMeta = {
          id: attachmentId,
          kind: "file",
          name: fileName,
          source: "local",
          mimeType: normalizedMimeType,
          ext: ext || undefined,
          size: fileSize,
          createdAt: Date.now(),
        };

        const attachmentPayload = isText ? {
          type: "text_file", source: { type: "base64", media_type: "text/plain", data: parsedDataUrl.data, filename: fileName },
        } : isPdf
          ? {
              type: "pdf",
              source: {
                type: "base64",
                media_type: "application/pdf",
                data: parsedDataUrl.data,
                filename: fileName,
              },
            }
          : {
              type: "image",
              source: {
                type: "base64",
                media_type: normalizedMimeType,
                data: parsedDataUrl.data,
              },
            };

        attachmentEntries.push(attachmentMeta);
        payloadEntries.push({
          id: attachmentId,
          payload: attachmentPayload,
        });
      }

      if (attachmentEntries.length > 0) {
        rememberAttachmentPayloads(targetChatId, payloadEntries);
        payloadEntries.forEach(({ id, payload }, index) => {
          saveAttachmentPayload(id, payload, attachmentEntries[index]?.name).catch(
            () => {},
          );
        });
        appendDraftAttachments(targetChatId, attachmentEntries);
      }

      if (attachmentEntries.length === 0) {
        if (activeChatIdRef.current === targetChatId) {
          setStreamError(
            warnings[0] || "No compatible attachments were selected.",
          );
        }
        return;
      }

      if (warnings.length > 0) {
        if (activeChatIdRef.current === targetChatId) {
          setStreamError(warnings[0]);
        }
        return;
      }

      if (activeChatIdRef.current === targetChatId) {
        setStreamError("");
      }
    },
    [
      appendDraftAttachments,
      attachmentsDisabledReason,
      attachmentsEnabled,
      chatId,
      draftAttachments,
      maxAttachmentBytes,
      maxAttachmentCount,
      rememberAttachmentPayloads,
      setStreamError,
      supportsImageAttachments,
      supportsPdfAttachments,
      allowCliAttachments,
    ],
  );

  const handleAttachFile = useCallback(() => {
    if (!attachmentsEnabled) {
      setStreamError(
        attachmentsDisabledReason ||
          "Current model does not support image or file inputs.",
      );
      return;
    }

    if (attachmentFileInputRef.current) {
      attachmentFileInputRef.current.click();
    }
  }, [attachmentsDisabledReason, attachmentsEnabled, setStreamError]);

  const handleScreenshot = useCallback(async () => {
    const targetChatId = chatId;
    if (!targetChatId) {
      return;
    }
    if (!attachmentsEnabled) {
      setStreamError(
        attachmentsDisabledReason ||
          "Current model does not support image inputs.",
      );
      return;
    }
    if (!supportsImageAttachments && !allowCliAttachments) {
      setStreamError("Current model does not support image attachments.");
      return;
    }
    if (draftAttachments.length >= maxAttachmentCount) {
      setStreamError(
        `Cannot add more attachments (max ${maxAttachmentCount}).`,
      );
      return;
    }

    const result = await window.screenshotAPI.capture();

    if (!result?.ok) {
      if (!result?.cancelled && activeChatIdRef.current === targetChatId) {
        setStreamError(result?.error || "Screenshot failed.");
      }
      return;
    }

    // base64 length → approximate byte size
    const byteLength = Math.ceil((result.data.length * 3) / 4);
    if (byteLength > maxAttachmentBytes) {
      if (activeChatIdRef.current === targetChatId) {
        setStreamError(
          `Screenshot too large (max ${(maxAttachmentBytes / 1024 / 1024).toFixed(0)} MB). Try selecting a smaller region.`,
        );
      }
      return;
    }

    const id = `att-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const mimeType = result.mimeType || "image/png";
    const metadata = {
      id,
      kind: "file",
      name: "screenshot.png",
      source: "screenshot",
      mimeType,
      ext: "png",
      size: byteLength,
      createdAt: Date.now(),
    };
    const payload = {
      type: "image",
      source: { type: "base64", media_type: mimeType, data: result.data },
    };

    rememberAttachmentPayloads(targetChatId, [{ id, payload }]);
    await saveAttachmentPayload(id, payload, "screenshot.png").catch(() => {});
    appendDraftAttachments(targetChatId, [metadata]);
  }, [
    allowCliAttachments,
    appendDraftAttachments,
    attachmentsDisabledReason,
    attachmentsEnabled,
    chatId,
    draftAttachments.length,
    maxAttachmentBytes,
    maxAttachmentCount,
    rememberAttachmentPayloads,
    setStreamError,
    supportsImageAttachments,
  ]);

  const handleFileInputChange = useCallback(
    async (event) => {
      const rawFiles = Array.from(event?.target?.files || []);
      if (event?.target) {
        event.target.value = "";
      }
      await processFiles(rawFiles);
    },
    [processFiles],
  );

  const removeDraftAttachment = useCallback(
    (attachmentId) => {
      const normalizedAttachmentId =
        typeof attachmentId === "string" ? attachmentId.trim() : "";
      if (!normalizedAttachmentId || !chatId) {
        return;
      }

      setDraftAttachments((previous) =>
        previous.filter((attachment) => attachment?.id !== normalizedAttachmentId),
      );
      removeAttachmentPayload(chatId, normalizedAttachmentId);
      deleteAttachmentPayload(normalizedAttachmentId).catch((err) => {
        toast.reportError(err, {
          title: "Attachment storage cleanup failed",
          dedupeKey: "attachment_delete_failed",
        });
      });
    },
    [chatId, removeAttachmentPayload, setDraftAttachments],
  );

  const clearAttachmentPayloads = useCallback(() => {
    attachmentPayloadByChatRef.current.clear();
  }, []);

  return {
    attachmentFileInputRef,
    draftAttachments,
    setDraftAttachments,
    createAttachmentPrompt,
    handleAttachFile,
    handleScreenshot,
    handleFileInputChange,
    processFiles,
    removeDraftAttachment,
    clearAttachmentPayloads,
    rememberAttachmentPayloads,
    resolveAttachmentPayloads,
    hydrateAttachmentPayloads,
    buildHistoryForModel,
    removeAttachmentPayload,
  };
};
