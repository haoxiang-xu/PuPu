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

const makeVoiceAPI = (overrides = {}) => ({
  getStatus: jest.fn(async () => ({ installed: true, microphone: "granted", max_seconds: 120 })),
  installModel: jest.fn(async () => ({ installed: true })),
  requestMicrophone: jest.fn(async () => ({ granted: true })),
  transcribe: jest.fn(async () => ({ text: "帮我 merge 一下" })),
  onInstallProgress: jest.fn(() => () => {}),
  ...overrides,
});

const samples = new Float32Array(16000);
const recorder = () => {
  const stop = jest.fn(async () => samples);
  const cancel = jest.fn(async () => {});
  return { start: jest.fn(async () => ({ stop, cancel })), stop, cancel };
};

describe("VoiceInputButton", () => {
  const originalMedia = navigator.mediaDevices;
  beforeEach(() => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: jest.fn() } });
    toast.error.mockClear();
  });
  afterEach(() => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: originalMedia });
  });

  test("renders nothing when the host has no voiceAPI (web build, tests)", () => {
    const { container } = render(<VoiceInputButton color="#000" onText={() => {}} voiceAPI={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  test("InputActionButtons shows no mic unless the composer asks for one", () => {
    render(
      <InputActionButtons value="" color="#000" isDark={false} isStreaming={false} sendDisabled onClear={() => {}} onSend={() => {}} onStop={() => {}} />,
    );
    expect(screen.queryByTestId("icon-mic")).toBeNull();
  });

  test("press records, press again transcribes and hands the text over", async () => {
    const voiceAPI = makeVoiceAPI();
    const rec = recorder();
    const onText = jest.fn();
    render(<VoiceInputButton color="#000" onText={onText} voiceAPI={voiceAPI} startRecording={rec.start} />);

    fireEvent.click(screen.getByTestId("voice-input-button"));
    await waitFor(() => expect(screen.getByTestId("icon-stop_mini_filled")).toBeInTheDocument());
    expect(rec.start).toHaveBeenCalledWith(expect.objectContaining({ maxSeconds: 120 }));
    expect(voiceAPI.installModel).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("voice-input-button"));
    await waitFor(() => expect(onText).toHaveBeenCalledWith("帮我 merge 一下"));
    expect(voiceAPI.transcribe).toHaveBeenCalledWith(samples);
    expect(screen.getByTestId("icon-mic")).toBeInTheDocument();
  });

  test("first use downloads the model, then starts recording on its own", async () => {
    let finishInstall;
    const voiceAPI = makeVoiceAPI({
      getStatus: jest.fn(async () => ({ installed: false, microphone: "granted", max_seconds: 120 })),
      installModel: jest.fn(() => new Promise((resolve) => { finishInstall = resolve; })),
    });
    const rec = recorder();
    render(<VoiceInputButton color="#000" onText={() => {}} voiceAPI={voiceAPI} startRecording={rec.start} />);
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
    const rec = recorder();
    render(<VoiceInputButton color="#000" onText={() => {}} voiceAPI={voiceAPI} startRecording={rec.start} />);
    fireEvent.click(screen.getByTestId("voice-input-button"));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.error.mock.calls[0][0]).toMatch(/microphone/i);
    expect(rec.start).not.toHaveBeenCalled();
    expect(screen.getByTestId("icon-mic")).toBeInTheDocument();
  });
});
