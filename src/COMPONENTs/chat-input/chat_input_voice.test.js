import React, { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LocaleContext } from "../../CONTAINERs/config/context";
import ChatInput from "./chat_input";

/* The composer side of live dictation: words are written into the textarea
   while the user speaks and rewritten as recognition improves. */

const mockRecorder = { length: 0, onBlock: null };
jest.mock("../../SERVICEs/voice_recorder", () => ({
  VOICE_SAMPLE_RATE: 16000,
  startVoiceRecording: async ({ onBlock }) => {
    mockRecorder.onBlock = onBlock;
    mockRecorder.length = 0;
    return {
      read: (from, to) => Float32Array.from([from, to]),
      get length() {
        return mockRecorder.length;
      },
      stop: async () => mockRecorder.length,
      cancel: async () => {},
    };
  },
}));

const push = (rms, blocks) =>
  act(async () => {
    for (let i = 0; i < blocks; i += 1) {
      mockRecorder.length += 1024;
      mockRecorder.onBlock(rms, mockRecorder.length);
    }
  });

const Controlled = ({ initialValue, onSend = () => {} }) => {
  const [value, setValue] = useState(initialValue);
  return (
    <LocaleContext.Provider value={{ locale: "en", setLocale: () => {} }}>
      <ChatInput
        value={value}
        onChange={setValue}
        onSend={() => {
          onSend(value);
          setValue("");
        }}
        onStop={() => {}}
        showAttachments={false}
      />
    </LocaleContext.Provider>
  );
};

describe("ChatInput live voice input", () => {
  const originalMedia = navigator.mediaDevices;
  let now;
  beforeEach(() => {
    now = 1_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: jest.fn() } });
    window.voiceAPI = {
      getStatus: async () => ({ installed: true, microphone: "granted", max_seconds: 120 }),
      installModel: async () => ({}),
      requestMicrophone: async () => ({ granted: true }),
      transcribe: async (pcm) => ({ text: pcm[1] < 8192 ? "帮我" : "帮我 merge" }),
      onInstallProgress: () => () => {},
    };
  });
  afterEach(() => {
    delete window.voiceAPI;
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: originalMedia });
    jest.restoreAllMocks();
  });

  const begin = async (initialValue) => {
    const { container } = render(<Controlled initialValue={initialValue} />);
    const field = container.querySelector("textarea");
    field.setSelectionRange(field.value.length, field.value.length);
    fireEvent.keyUp(field, { key: "End" });
    fireEvent.click(screen.getByTestId("voice-input-button"));
    await waitFor(() => expect(screen.getByTestId("voice-input-wave")).toBeInTheDocument());
    return field;
  };

  test("dictation lands at the caret, not only at the end", async () => {
    const textarea = await (async () => {
      const { container } = render(<Controlled initialValue="Hi, ok" />);
      const field = container.querySelector("textarea");
      field.setSelectionRange(3, 3);
      fireEvent.mouseUp(field);
      fireEvent.click(screen.getByTestId("voice-input-button"));
      await waitFor(() => expect(screen.getByTestId("voice-input-wave")).toBeInTheDocument());
      return field;
    })();
    await push(0.1, 8);
    await waitFor(() => expect(textarea.value).toBe("Hi,帮我 ok"));
  });

  test("a restored draft the user never clicked into gets dictation at the end", async () => {
    const { container } = render(<Controlled initialValue="draft" />);
    const field = container.querySelector("textarea");
    field.setSelectionRange(0, 0);
    fireEvent.click(screen.getByTestId("voice-input-button"));
    await waitFor(() => expect(screen.getByTestId("voice-input-wave")).toBeInTheDocument());
    await push(0.1, 8);
    await waitFor(() => expect(field.value).toBe("draft帮我"));
  });

  test("dictated words appear in the composer and are revised in place", async () => {
    const textarea = await begin("Hi ");
    await push(0.1, 8);
    await waitFor(() => expect(textarea.value).toBe("Hi 帮我"));
    now += 500;
    await push(0.1, 8);
    await waitFor(() => expect(textarea.value).toBe("Hi 帮我 merge"));
    fireEvent.click(screen.getByTestId("voice-input-button"));
    await waitFor(() => expect(screen.queryByTestId("voice-input-wave")).toBeNull());
    expect(textarea.value).toBe("Hi 帮我 merge");
  });

  test("sending while recording ends the recording and brings the mic back", async () => {
    const onSend = jest.fn();
    const { container } = render(<Controlled initialValue="" onSend={onSend} />);
    const field = container.querySelector("textarea");
    fireEvent.click(screen.getByTestId("voice-input-button"));
    await waitFor(() => expect(screen.getByTestId("voice-input-wave")).toBeInTheDocument());
    await push(0.1, 8);
    await waitFor(() => expect(field.value).toBe("帮我"));
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("帮我");
    await waitFor(() => expect(screen.queryByTestId("voice-input-wave")).toBeNull());
    expect(screen.getByTestId("voice-input-button")).toHaveAttribute("aria-pressed", "false");
    // Audio still arriving from the closed recording writes nothing.
    now += 500;
    await push(0.1, 8);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(field.value).toBe("");
  });

  test("text typed during dictation is kept; later words follow it", async () => {
    const textarea = await begin("Hi ");
    await push(0.1, 8);
    await waitFor(() => expect(textarea.value).toBe("Hi 帮我"));
    fireEvent.change(textarea, { target: { value: "Hi 帮我!!" } });
    now += 500;
    await push(0.1, 8);
    await waitFor(() => expect(textarea.value).toBe("Hi 帮我!! merge"));
  });
});
