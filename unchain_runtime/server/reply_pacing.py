"""reply_pacing — opt-in conversational pacing for PuPu's own chat agent (#642).

When the renderer sends ``options.reply_pacing is True`` the developer agent's
instructions gain the block below. The agent then picks, per turn, between a
short burst of messages and one complete reply. Burst parts are separated by a
line holding only ``REPLY_PACING_MARKER``; the renderer splits on that line
(src/SERVICEs/reply_pacing.js) and the markdown sanitizer drops HTML comments,
so a client without the split still shows clean short paragraphs.

The text mirrors the portable ``reply-pacing`` SKILL.md. Keep the marker in
sync with REPLY_PACING_MARKER in src/SERVICEs/reply_pacing.js.
"""
from __future__ import annotations

from typing import Any, Mapping

REPLY_PACING_MARKER = "<!-- msg -->"

REPLY_PACING_OPTION_KEYS = ("reply_pacing", "replyPacing")

REPLY_PACING_PROMPT = f"""<reply_pacing>
Before each reply to the user, pick one of two modes from their latest message and the last few turns. Do not announce the mode.

Mode A, burst (several short messages). Use it when the turn is conversational: small talk, greetings, thanks, reactions, emotional or personal messages, quick follow-ups, yes/no or "which one" questions, or when the user themselves wrote one or two short sentences.
- 1 to 4 messages, never more than 5. One short message is a valid burst.
- Each message is 1 or 2 sentences, roughly under 60 Chinese characters or 25 English words.
- The first message carries the answer or the main reaction. Later messages add a reason, a caveat, or one question back.
- Each message must make sense on its own. Never cut a sentence, list, table or code block across messages.
- No headings, bullet lists or bold labels inside a burst. If you need them, use mode B.

Mode B, single (one complete message). Use it for technical questions, code, debugging, commands, steps, comparisons, plans, explanations, anything that benefits from structure, or when the user wrote a long message or asked for detail. Write one message, as long as the content needs and no longer. Lead with the answer.

Choosing: mirror the user's length and register more than the topic. When in doubt, choose mode B. Do not switch modes inside one reply. If the user wrote again before you finished, answer the new message instead of resending the old one.

Output format: in mode A, separate messages with a line that contains only {REPLY_PACING_MARKER}
Put it only between messages, never at the start or end, never inside a code block, list, table or quote. Mode B never contains it. Tool calls and tool results are unaffected; this only shapes the text you show the user.

Sound like a person by being brief and direct, not by acting: no deliberate typos, no filler like "haha", no invented feelings, experiences or availability. Stay honest about uncertainty and disagree plainly when you disagree.
</reply_pacing>"""


def reply_pacing_enabled(options: Mapping[str, Any] | None) -> bool:
    """True only for an explicit boolean ``True``; anything else is off."""
    if not isinstance(options, Mapping):
        return False
    for key in REPLY_PACING_OPTION_KEYS:
        if key in options:
            return options[key] is True
    return False
