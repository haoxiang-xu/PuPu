import { act, render, screen } from "@testing-library/react";
import {
  categoryPageId,
  collectionPageId,
  getStoreNavigation,
  goToStorePage,
  parseStorePage,
  requestStoreDetailClose,
  resetStoreNavigation,
  setStoreDetail,
  setStorePage,
  setStoreQuery,
  subscribeStoreDetailClose,
  useStoreNavigation,
} from "./store_navigation";

beforeEach(() => resetStoreNavigation());

describe("store navigation (#207)", () => {
  test("starts on Discover with nothing open and no search", () => {
    expect(getStoreNavigation()).toEqual({ page: "discover", detail: null, query: "" });
  });

  test("page ids round-trip through parseStorePage", () => {
    expect(parseStorePage(categoryPageId("developer"))).toEqual({ kind: "category", id: "developer" });
    expect(parseStorePage(collectionPageId("web-kit"))).toEqual({ kind: "collection", id: "web-kit" });
    expect(parseStorePage("installed")).toEqual({ kind: "installed", id: null });
    expect(parseStorePage("")).toEqual({ kind: "discover", id: null });
    expect(parseStorePage(undefined)).toEqual({ kind: "discover", id: null });
  });

  test("setStorePage ignores anything but a non-empty string", () => {
    setStorePage("");
    setStorePage(null);
    setStorePage(3);
    expect(getStoreNavigation().page).toBe("discover");
  });

  test("going to a page asks the open plugin to close, even when the page is the same", () => {
    const closes = jest.fn();
    const unsubscribe = subscribeStoreDetailClose(closes);
    try {
      setStoreDetail({ label: "GitHub", icon: "github" });
      setStorePage("discover");
      expect(closes).toHaveBeenCalledTimes(1);
      setStorePage("installed");
      expect(closes).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
    }
    expect(getStoreNavigation().page).toBe("installed");
  });

  test("with nothing open, going to a page sends no close request", () => {
    const closes = jest.fn();
    const unsubscribe = subscribeStoreDetailClose(closes);
    setStorePage("installed");
    unsubscribe();
    expect(closes).not.toHaveBeenCalled();
  });

  test("setStoreDetail keeps only a label and an icon, and null clears it", () => {
    setStoreDetail({ label: "Notion", icon: "notion", extra: 1 });
    expect(getStoreNavigation().detail).toEqual({ label: "Notion", icon: "notion" });
    setStoreDetail({ icon: "x" });
    expect(getStoreNavigation().detail).toBeNull();
  });

  test("an unchanged detail or query keeps the same state object", () => {
    setStoreDetail({ label: "Notion", icon: "notion" });
    const before = getStoreNavigation();
    setStoreDetail({ label: "Notion", icon: "notion" });
    setStoreQuery("");
    expect(getStoreNavigation()).toBe(before);
  });

  test("goToStorePage clears a running search", () => {
    setStoreQuery("github");
    goToStorePage("category:files");
    expect(getStoreNavigation()).toEqual(
      expect.objectContaining({ page: "category:files", query: "" }),
    );
  });

  test("an unsubscribed close listener hears nothing", () => {
    const closes = jest.fn();
    const unsubscribe = subscribeStoreDetailClose(closes);
    unsubscribe();
    requestStoreDetailClose();
    expect(closes).not.toHaveBeenCalled();
  });

  test("useStoreNavigation re-renders on change", () => {
    const Probe = () => {
      const nav = useStoreNavigation();
      return <span data-testid="probe">{`${nav.page}|${nav.query}`}</span>;
    };
    render(<Probe />);
    expect(screen.getByTestId("probe")).toHaveTextContent("discover|");
    act(() => {
      setStorePage("installed");
      setStoreQuery("x");
    });
    expect(screen.getByTestId("probe")).toHaveTextContent("installed|x");
  });
});
