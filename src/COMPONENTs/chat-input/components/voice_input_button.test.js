import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import VoiceInputButton from "./voice_input_button";
import InputActionButtons from "./input_action_buttons";
import { toast } from "../../../SERVICEs/toast";

jest.mock("../../../BUILTIN_COMPONENTs/icon/icon", () => {
  const React = require("react");
  return function MockIcon({ src }) {
    return React.createElement("span", { "data-testid": `icon-${src}` });
  };
});
jest.mock("../../../BUILTIN_COMPONENTs/spinner/arc_spinner", () => () => null);
jest.mock("../../../SERVICEs/toast", () => ({ toast: { error: jest.fn() } }));

/* What the fake model "hears" for a slice of the recording. The first
   sentence grows from "帮我" to "帮我 merge" as more of it is heard. */
const hear = (from, to) => {
  if (from === 0) return to < 8192 ? "帮我" : "帮我 merge";
  return "一下";
};

const makeVoiceAPI = (overrides = {}) => ({
  getStatus: jest.fn(async () => ({ installed: true, microphone: "granted", max_seconds: 120 })),
  installModel: jest.fn(async () => ({ installed: true })),
  requestMicrophone: jest.fn(async () => ({ granted: true })),
  transcribe: jest.fn(async (pcm) => ({ text: hear(pcm[0], pcm[1]) })),
  onInstallProgress: jest.fn(() => () => {}),
  ...overrides,
});

/* A recorder the test feeds by hand, one 1024-sample block at a time. Each
   read hands back just its [from, to] range so the fake model can answer. */
const makeRecorder = () => {
  const r = { length: 0, onBlock: null, onLimit: null };
  r.handle = {
    read: jest.fn((from, to) => Float32Array.from([from, to])),
    get length() {
      return r.length;
    },
    stop: jest.fn(async () => r.length),
    cancel: jest.fn(async () => {}),
  };
  r.start = jest.fn(async ({ onBlock, onLimit }) => {
    r.onBlock = onBlock;
    r.onLimit = onLimit;
    return r.handle;
  });
  r.push = (rms, blocks) =>
    act(async () => {
      for (let i = 0; i < blocks; i += 1) {
        r.length += 1024;
        r.onBlock(rms, r.length);
      }
    });
  return r;
};

const SPEECH = 0.1;

/* Decodes of recorded audio; the silent warm-up clip sent at start (a plain
   Float32Array of zeros, not a [from, to] range) is left out. */
const decodes = (voiceAPI) => voiceAPI.transcribe.mock.calls.filter(([pcm]) => pcm.length === 2);
const SILENCE = 0;

describe("VoiceInputButton", () => {
  const originalMedia = navigator.mediaDevices;
  let now;
  beforeEach(() => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: jest.fn() } });
    toast.error.mockClear();
    now = 1_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
  });
  afterEach(() => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: originalMedia });
    jest.restoreAllMocks();
  });

  const startRecording = async (props) => {
    render(<VoiceInputButton color="#000" {...props} />);
    fireEvent.click(screen.getByTestId("voice-input-button"));
    await waitFor(() => expect(screen.getByTestId("icon-stop_mini_filled")).toBeInTheDocument());
  };

  test("renders nothing when the host has no voiceAPI (web build, tests)", () => {
    const { container } = render(<VoiceInputButton color="#000" voiceAPI={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  test("InputActionButtons shows no mic unless the composer asks for one", () => {
    render(
      <InputActionButtons value="" color="#000" isDark={false} isStreaming={false} sendDisabled onClear={() => {}} onSend={() => {}} onStop={() => {}} />,
    );
    expect(screen.queryByTestId("icon-mic")).toBeNull();
  });

  test("text appears while speaking, the open sentence is revised, and stop hands over the final text", async () => {
    const voiceAPI = makeVoiceAPI();
    const rec = makeRecorder();
    const onStart = jest.fn();
    const onUpdate = jest.fn();
    const onFinal = jest.fn();
    await startRecording({ voiceAPI, startRecording: rec.start, onStart, onUpdate, onFinal });
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(rec.start).toHaveBeenCalledWith(expect.objectContaining({ maxSeconds: 120 }));
    expect(screen.getByTestId("voice-input-wave")).toBeInTheDocument();

    await rec.push(SPEECH, 8);
    await waitFor(() => expect(onUpdate).toHaveBeenLastCalledWith("帮我"));

    now += 500;
    await rec.push(SPEECH, 8);
    await waitFor(() => expect(onUpdate).toHaveBeenLastCalledWith("帮我 merge"));

    // A pause closes the first sentence; the next one is heard on its own.
    await rec.push(SILENCE, 12);
    now += 500;
    await rec.push(SPEECH, 8);
    await waitFor(() => expect(onUpdate).toHaveBeenLastCalledWith("帮我 merge一下"));
    const firstSentenceDecodes = decodes(voiceAPI).filter(([pcm]) => pcm[0] === 0).length;

    fireEvent.click(screen.getByTestId("voice-input-button"));
    await waitFor(() => expect(onFinal).toHaveBeenCalledWith("帮我 merge一下"));
    // The closed sentence is final and is not decoded again on stop.
    expect(decodes(voiceAPI).filter(([pcm]) => pcm[0] === 0).length).toBe(firstSentenceDecodes);
    expect(rec.handle.stop).toHaveBeenCalled();
    expect(screen.queryByTestId("voice-input-wave")).toBeNull();
    expect(screen.getByTestId("icon-mic")).toBeInTheDocument();
  });

  test("the waveform follows the microphone level", async () => {
    const rec = makeRecorder();
    await startRecording({ voiceAPI: makeVoiceAPI(), startRecording: rec.start });
    const heights = () =>
      Array.from(screen.getByTestId("voice-input-wave").children).map((bar) => bar.style.height);
    expect(heights().every((h) => h === "2px")).toBe(true);
    await rec.push(SPEECH, 3);
    expect(heights().slice(-3).every((h) => h !== "2px")).toBe(true);
  });

  test("a short recording without pauses is still decoded once on stop", async () => {
    const voiceAPI = makeVoiceAPI({ transcribe: jest.fn(async () => ({ text: "hello" })) });
    const rec = makeRecorder();
    const onFinal = jest.fn();
    await startRecording({ voiceAPI, startRecording: rec.start, onFinal });
    await rec.push(0.005, 4); // too quiet for the pause detector
    fireEvent.click(screen.getByTestId("voice-input-button"));
    await waitFor(() => expect(onFinal).toHaveBeenCalledWith("hello"));
    expect(decodes(voiceAPI)).toHaveLength(1);
  });

  test("the model is warmed up with a short silent clip as recording starts", async () => {
    const voiceAPI = makeVoiceAPI();
    await startRecording({ voiceAPI, startRecording: makeRecorder().start });
    const [pcm] = voiceAPI.transcribe.mock.calls[0];
    expect(pcm).toHaveLength(1600);
    expect(pcm.every((v) => v === 0)).toBe(true);
  });

  test("a failed final decode keeps the live text and says so", async () => {
    let fail = false;
    const voiceAPI = makeVoiceAPI({
      transcribe: jest.fn(async (pcm) => {
        if (fail && pcm.length === 2) throw Object.assign(new Error("boom"), { code: "voice_decode_failed" });
        return { text: hear(pcm[0], pcm[1]) };
      }),
    });
    const rec = makeRecorder();
    const onFinal = jest.fn();
    const onUpdate = jest.fn();
    await startRecording({ voiceAPI, startRecording: rec.start, onFinal, onUpdate });
    await rec.push(SPEECH, 8);
    await waitFor(() => expect(onUpdate).toHaveBeenLastCalledWith("帮我"));
    fail = true;
    fireEvent.click(screen.getByTestId("voice-input-button"));
    await waitFor(() => expect(onFinal).toHaveBeenCalledWith("帮我"));
    expect(toast.error).toHaveBeenCalled();
  });

  test("first use downloads the model, then starts recording on its own", async () => {
    let finishInstall;
    const voiceAPI = makeVoiceAPI({
      getStatus: jest.fn(async () => ({ installed: false, microphone: "granted", max_seconds: 120 })),
      installModel: jest.fn(() => new Promise((resolve) => { finishInstall = resolve; })),
    });
    const rec = makeRecorder();
    render(<VoiceInputButton color="#000" voiceAPI={voiceAPI} startRecording={rec.start} />);
    fireEvent.click(screen.getByTestId("voice-input-button"));
    await waitFor(() => expect(screen.getByTestId("voice-input-busy")).toBeInTheDocument());
    expect(rec.start).not.toHaveBeenCalled();
    await act(async () => finishInstall({ installed: true }));
    await waitFor(() => expect(rec.start).toHaveBeenCalled());
  });

  test("a denied microphone never starts recording and says why", async () => {
    const voiceAPI = makeVoiceAPI({
      getStatus: jest.fn(async () => ({ installed: true, microphone: "denied", max_seconds: 120 })),
      requestMicrophone: jest.fn(async () => ({ granted: false })),
    });
    const rec = makeRecorder();
    const onStart = jest.fn();
    render(<VoiceInputButton color="#000" voiceAPI={voiceAPI} startRecording={rec.start} onStart={onStart} />);
    fireEvent.click(screen.getByTestId("voice-input-button"));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.error.mock.calls[0][0]).toMatch(/microphone/i);
    expect(rec.start).not.toHaveBeenCalled();
    expect(onStart).not.toHaveBeenCalled();
    expect(screen.getByTestId("icon-mic")).toBeInTheDocument();
  });
});
