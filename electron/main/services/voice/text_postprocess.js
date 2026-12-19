/* SenseVoice can leave leftover tags in its text ("<|zh|>"); they are
   removed and whitespace is collapsed. Case and punctuation are kept as the
   model wrote them. */

const TAG = /<\|[^|>]*\|>/g;

const postprocessTranscript = (raw) => {
  if (typeof raw !== "string") return "";
  return raw.replace(TAG, "").replace(/\s+/g, " ").trim();
};

module.exports = { postprocessTranscript };
