import { act, fireEvent, render, screen } from "@testing-library/react";
import { ConfigContext, LocaleContext, NavigationContext } from "../../CONTAINERs/config/context";
import { TITLE_BAR_COVER } from "../../BUILTIN_COMPONENTs/electron/title_bar";
import RoomWorkspaceHost from "./room_workspace_host";
import { __resetRoomsStoreForTests } from "../../SERVICEs/rooms_store";
import { AGENTS, SKIP_MS, STORY_END, STORY_OUT, fitStage } from "./teams_story_motion";
import de from "../../locales/de.json";
import en from "../../locales/en.json";
import es from "../../locales/es.json";
import fr from "../../locales/fr.json";
import it from "../../locales/it.json";
import ja from "../../locales/ja.json";
import ko from "../../locales/ko.json";
import ptBR from "../../locales/pt-BR.json";
import ru from "../../locales/ru.json";
import zhCN from "../../locales/zh-CN.json";
import zhTW from "../../locales/zh-TW.json";

/* The Teams story (#484): with no room open, Teams plays how an agent gets
   into a room, once per visit, and the story ends as the guide. */

const tree = (appMode, isDark) => (
  <ConfigContext.Provider value={{ theme: {}, onThemeMode: isDark ? "dark_mode" : "light_mode" }}>
    <LocaleContext.Provider value={{ locale: "en", setLocale: jest.fn() }}>
      <NavigationContext.Provider value={{ appMode }}>
        <RoomWorkspaceHost />
      </NavigationContext.Provider>
    </LocaleContext.Provider>
  </ConfigContext.Provider>
);

/* A clock that only moves when the test says so. */
let frames;
let now;
const step = () => {
  now += 20;
  const due = [...frames.values()];
  frames.clear();
  due.forEach((frame) => frame(now));
};
const run = (ms) =>
  act(() => {
    for (let t = 0; t < ms; t += 20) step();
  });

/* The guide's own pieces that carry an inline opacity: hidden ones while the
   story plays, none once it is over. */
const held = () =>
  // eslint-disable-next-line testing-library/no-node-access
  Array.from(screen.getByTestId("teams-guide").querySelectorAll("*")).filter((el) => el.style.opacity !== "" && Number(el.style.opacity) === 0);

const titleBarCover = () => document.documentElement.style.getPropertyValue(TITLE_BAR_COVER);

describe("the Teams story", () => {
  let raf;
  let caf;
  beforeEach(() => {
    __resetRoomsStoreForTests();
    frames = new Map();
    now = 1000;
    let id = 0;
    raf = window.requestAnimationFrame;
    caf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (frame) => {
      id += 1;
      frames.set(id, frame);
      return id;
    };
    window.cancelAnimationFrame = (n) => frames.delete(n);
  });
  afterEach(() => {
    window.requestAnimationFrame = raf;
    window.cancelAnimationFrame = caf;
    delete window.matchMedia;
  });

  test("plays over the guide, then hands the guide back whole", () => {
    render(tree("teams"));
    const story = screen.getByTestId("teams-story");
    expect(story).toHaveTextContent("Chat Room");
    expect(story).toHaveTextContent("@Claude Code login is broken");
    expect(story).not.toHaveTextContent("PuPu");
    /* the title bar's fade steps aside for the picture */
    expect(titleBarCover()).toBe("0");
    /* every piece the story turns into is out of sight, not gone */
    expect(held().length).toBeGreaterThanOrEqual(16);
    expect(screen.getByTestId("teams-guide-hero")).toHaveTextContent("Bring in the agents you already use");

    run(STORY_OUT + 200);
    expect(screen.getByTestId("teams-story")).toBeInTheDocument();
    run(STORY_END - STORY_OUT);
    expect(screen.queryByTestId("teams-story")).toBeNull();
    expect(held()).toEqual([]);
    expect(frames.size).toBe(0);
    expect(titleBarCover()).toBe("");
  });

  test("plays again on every visit, and stops when you leave", () => {
    const { rerender } = render(tree("teams"));
    run(3000);
    rerender(tree("chat"));
    expect(screen.queryByTestId("teams-story")).toBeNull();
    expect(titleBarCover()).toBe("");
    expect(frames.size).toBe(0);
    rerender(tree("teams"));
    expect(screen.getByTestId("teams-story")).toBeInTheDocument();
    run(STORY_END + 40);
    expect(screen.queryByTestId("teams-story")).toBeNull();
  });

  test("a new theme half way does not start it over", () => {
    const { rerender } = render(tree("teams"));
    run(STORY_END - 400);
    rerender(tree("teams", true));
    run(440);
    expect(screen.queryByTestId("teams-story")).toBeNull();
    expect(held()).toEqual([]);
  });

  test.each([
    ["a click anywhere", () => fireEvent.click(screen.getByTestId("teams-story"))],
    ["Skip", () => fireEvent.click(screen.getByRole("button", { name: "Skip" }))],
    ["Escape", () => fireEvent.keyDown(window, { key: "Escape" })],
  ])("%s goes straight to the guide", (_, skip) => {
    render(tree("teams"));
    run(2000);
    skip();
    run(SKIP_MS + 40);
    expect(screen.queryByTestId("teams-story")).toBeNull();
    expect(held()).toEqual([]);
  });

  test("aims again when the guide changes its own layout", () => {
    const observed = [];
    const before = window.ResizeObserver;
    window.ResizeObserver = class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(node) {
        observed.push([node, this.callback]);
      }
      disconnect() {}
    };
    try {
      render(tree("teams"));
      const guide = screen.getByTestId("teams-guide");
      const measured = jest.spyOn(screen.getByText("Your agents, in one Chat Room", { selector: "[data-testid=teams-guide] > div" }), "getBoundingClientRect");
      const story = observed.filter(([node]) => node === guide).map(([, callback]) => callback);
      /* the guide's own column switch, and the story */
      expect(story).toHaveLength(2);
      act(() => story.forEach((callback) => callback([{ contentRect: { width: 500 } }])));
      expect(measured).toHaveBeenCalled();
    } finally {
      window.ResizeObserver = before;
    }
  });

  test("with reduced motion there is only the guide", () => {
    window.matchMedia = () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} });
    render(tree("teams"));
    expect(screen.queryByTestId("teams-story")).toBeNull();
    expect(held()).toEqual([]);
  });

  test("the pictures stay out of the way of assistive tech, the guide's words do not", () => {
    render(tree("teams"));
    // eslint-disable-next-line testing-library/no-node-access
    expect(screen.getByTestId("teams-story").firstChild).toHaveAttribute("aria-hidden", "true");
    /* faded, never removed: a screen reader has the whole guide from the start */
    expect(screen.getByText("Paste it to your agent")).toBeInTheDocument();
    // eslint-disable-next-line testing-library/no-node-access
    const guide = [screen.getByTestId("teams-guide"), ...screen.getByTestId("teams-guide").querySelectorAll("*")];
    expect(guide.filter((el) => el.style.visibility === "hidden" || el.style.display === "none")).toEqual([]);
  });

  test("the stage fits any window, and the way down always clears the view", () => {
    for (const [width, height] of [[980, 790], [420, 900], [1600, 420]]) {
      const { k, drop } = fitStage({ width, height, top: 50, bottom: 16 });
      expect(k).toBeGreaterThan(0);
      expect(k).toBeLessThanOrEqual(1.1);
      expect(730 * k).toBeLessThanOrEqual(width + 0.01);
      expect(drop * k).toBeGreaterThan(height / 2);
    }
    /* not laid out yet: still a finite stage */
    expect(fitStage({ width: 0, height: 0, top: 0, bottom: 0 }).k).toBeGreaterThan(0);
  });

  test("every language tells the whole story, with the names in their lines", () => {
    const keys = Object.keys(en.teams.story);
    const named = keys.filter((key) => en.teams.story[key].includes("{name}"));
    expect(named).toEqual(["ask_fix", "ask_review", "away", "paste", "more"]);
    for (const locale of [de, es, fr, it, ja, ko, ptBR, ru, zhCN, zhTW]) {
      expect(Object.keys(locale.teams.story)).toEqual(keys);
      for (const key of keys) {
        expect(locale.teams.story[key].trim()).not.toBe("");
        expect(locale.teams.story[key].split("{name}")).toHaveLength(named.includes(key) ? 2 : 1);
      }
    }
    expect(AGENTS.map((agent) => agent.name)).toEqual(["Claude Code", "Codex"]);
  });
});
