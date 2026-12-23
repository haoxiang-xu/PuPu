import { useMemo } from "react";
import { splitReplySegments } from "../../../SERVICEs/reply_pacing";

/* #642: a finished assistant reply written as a burst comes back as one
   message per part, each a shallow copy carrying only that part's text, so
   AssistantMessageBody renders it unchanged. Returns null when the reply is a
   single message, still streaming, an error, or shown as raw text: callers
   then render the original message exactly as before. */
export const useReplySegmentMessages = (message, isRawTextMode = false) =>
  useMemo(() => {
    if (
      isRawTextMode ||
      message?.role !== "assistant" ||
      message?.status === "streaming" ||
      message?.status === "error" ||
      typeof message?.content !== "string"
    ) {
      return null;
    }
    const segments = splitReplySegments(message.content);
    if (segments.length < 2) {
      return null;
    }
    return segments.map((content, index) => ({
      ...message,
      id: `${message.id}::part-${index}`,
      content,
    }));
  }, [message, isRawTextMode]);
