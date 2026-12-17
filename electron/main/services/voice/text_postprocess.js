/* SenseVoice writes English in capitals ("PULL REQUEST") and can leave
   leftover tags in some builds ("<|en|>"). Words of four letters or more that
   are entirely upper case become lower case; shorter ones are kept, because
   they are usually acronyms (PR, UI, API). Chinese text is left as it is. */

const TAG = /<\|[^|>]*\|>/g;
const UPPER_WORD = /\b[A-Z][A-Z']{3,}\b/g;

const postprocessTranscript = (raw) => {
  if (typeof raw !== "string") return "";
  return raw
    .replace(TAG, "")
    .replace(UPPER_WORD, (word) => word.toLowerCase())
    .replace(/\s+/g, " ")
    .trim();
};

module.exports = { postprocessTranscript };
