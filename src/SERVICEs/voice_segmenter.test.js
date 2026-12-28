import { createVoiceSegmenter, joinTranscript } from "./voice_segmenter";

const BLOCK = 1024;

const feed = (segmenter, pattern, startAt = 0) => {
  let end = startAt;
  const cuts = [];
  for (const [rms, blocks] of pattern) {
    for (let i = 0; i < blocks; i += 1) {
      end += BLOCK;
      const cut = segmenter.push(rms, end);
      if (cut !== null) cuts.push(cut);
    }
  }
  return { cuts, end };
};

describe("createVoiceSegmenter", () => {
  test("a pause of about 700 ms after speech ends a sentence", () => {
    const s = createVoiceSegmenter();
    const { cuts } = feed(s, [[0.1, 10], [0, 10]]);
    expect(cuts).toEqual([]);
    expect(s.hasSpeech).toBe(true);
    const more = feed(s, [[0, 1]], 20 * BLOCK);
    expect(more.cuts).toEqual([21 * BLOCK]);
    expect(s.hasSpeech).toBe(false);
    expect(s.start).toBe(21 * BLOCK);
  });

  test("silence alone never ends a sentence, and leading silence is dropped", () => {
    const s = createVoiceSegmenter();
    const { cuts, end } = feed(s, [[0, 100]]);
    expect(cuts).toEqual([]);
    expect(s.hasSpeech).toBe(false);
    expect(s.start).toBeGreaterThan(0);
    expect(end - s.start).toBeLessThanOrEqual(0.3 * 16000 * 4);
  });

  test("a sentence spoken without pause is cut at the 20 s cap", () => {
    const s = createVoiceSegmenter();
    const { cuts } = feed(s, [[0.1, 330]]);
    expect(cuts).toHaveLength(1);
    expect(cuts[0]).toBeGreaterThanOrEqual(20 * 16000);
    expect(cuts[0]).toBeLessThan(20 * 16000 + BLOCK);
  });

  test("steady background noise is learned and not taken for speech", () => {
    const s = createVoiceSegmenter();
    feed(s, [[0.011, 200]]);
    expect(s.hasSpeech).toBe(false);
  });
});

describe("joinTranscript", () => {
  test("adds a space only between Latin words", () => {
    expect(joinTranscript(["帮我", "merge", "一下"])).toBe("帮我merge一下");
    expect(joinTranscript(["open the PR", "then merge"])).toBe("open the PR then merge");
    expect(joinTranscript(["", "好的", ""])).toBe("好的");
  });
});
