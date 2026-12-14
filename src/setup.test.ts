// First-run setup (#150): the setup link, pasting it, and the welcome step's profile entries.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError, checkToken, get } from "./api";
import {
  captureSetupLink,
  checkSetupLink,
  clearSetupToken,
  otherLinkHost,
  pendingSetupToken,
  setupProfile,
  tokenFromInput,
  welcomeDue,
} from "./setup";

const TOKEN = "made-up-token-1234";

function fakeWindow(hash: string) {
  const location = { hash, pathname: "/", search: "" };
  const urls: string[] = [];
  const events: string[] = [];
  const history = {
    state: null,
    replaceState: (_: unknown, __: string, url: string) => {
      urls.push(url);
      location.hash = "";
    },
  };
  return { location, history, urls, events, dispatchEvent: (e: Event) => events.push(e.type) > 0 };
}

beforeEach(() => clearSetupToken());
afterEach(() => vi.unstubAllGlobals());

describe("#150 setup link", () => {
  it("reads the token from the fragment and removes it from the address at once", () => {
    const win = fakeWindow(`#setup=${TOKEN}`);
    captureSetupLink(win);
    expect(pendingSetupToken()).toBe(TOKEN);
    expect(win.urls).toEqual(["/"]);
    expect(win.events).toEqual(["climb:setup"]);
  });

  it("removes an empty or badly encoded setup fragment too", () => {
    const empty = fakeWindow("#setup=");
    captureSetupLink(empty);
    expect(empty.urls).toEqual(["/"]);
    expect(pendingSetupToken()).toBeNull();

    const bad = fakeWindow("#setup=%E0%A4%A");
    captureSetupLink(bad);
    expect(bad.urls).toEqual(["/"]);
  });

  it("leaves the app's own routes alone", () => {
    for (const hash of ["", "#/today", "#/log?edit=5"]) {
      const win = fakeWindow(hash);
      captureSetupLink(win);
      expect(win.urls).toEqual([]);
    }
  });

  it("accepts a pasted link or a bare token", () => {
    expect(tokenFromInput(` https://climb.example/#setup=${TOKEN} `)).toBe(TOKEN);
    expect(tokenFromInput(`  ${TOKEN}\n`)).toBe(TOKEN);
  });
});

describe("#150 a pasted link for another host", () => {
  it("is named, so its token isn't sent here", () => {
    for (const text of [`https://other.example/#setup=${TOKEN}`, ` other.example/#setup=${TOKEN}`, `Open https://Other.example/#setup=${TOKEN}`]) {
      expect(otherLinkHost(text, "climb.example")).toBe("other.example");
    }
  });

  it("lets this app's own link, a bare fragment and a bare token through", () => {
    for (const text of [`https://climb.example/#setup=${TOKEN}`, `climb.example/#setup=${TOKEN}`, `#setup=${TOKEN}`, TOKEN]) {
      expect(otherLinkHost(text, "climb.example")).toBeNull();
    }
    expect(otherLinkHost(`http://localhost:8787/#setup=${TOKEN}`, "localhost:8787")).toBeNull();
  });
});

describe("#150 a link never silently replaces a working token", () => {
  const working = (...tokens: string[]) => async (t: string) => {
    if (!tokens.includes(t)) throw new AuthError("no");
  };

  it("signs in when nothing is stored", async () => {
    expect(await checkSetupLink("new", null, working("new"))).toBe("use");
  });

  it("does nothing for the stored token, without a request", async () => {
    const check = vi.fn();
    expect(await checkSetupLink("same", "same", check)).toBe("same");
    expect(check).not.toHaveBeenCalled();
  });

  it("rejects a wrong link token and keeps the stored one", async () => {
    expect(await checkSetupLink("wrong", "old", working("old"))).toBe("rejected");
  });

  it("asks when both work", async () => {
    expect(await checkSetupLink("new", "old", working("new", "old"))).toBe("ask");
  });

  it("replaces a stored token that no longer works", async () => {
    expect(await checkSetupLink("new", "old", working("new"))).toBe("use");
  });

  it("asks when the stored token can't be checked", async () => {
    const check = async (t: string) => {
      if (t === "old") throw new TypeError("offline");
    };
    expect(await checkSetupLink("new", "old", check)).toBe("ask");
  });

  it("changes nothing without a connection", async () => {
    const offline = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await checkSetupLink("new", "old", offline)).toBe("offline");
  });
});

describe("#150 checking a token", () => {
  const events: string[] = [];
  const urls: string[] = [];

  beforeEach(() => {
    events.length = 0;
    urls.length = 0;
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify("stored"), setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal("window", { dispatchEvent: (e: Event) => events.push(e.type) > 0 });
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    });
  });

  it("a wrong token from a link doesn't sign the phone out, and isn't put in the URL", async () => {
    await expect(checkToken(TOKEN)).rejects.toBeInstanceOf(AuthError);
    expect(events).toEqual([]);
    expect(urls).toEqual(["/api/profile"]);
  });

  it("a token that can't go in a header is rejected without a request, not reported as offline", async () => {
    for (const token of ["made-up\ntoken", "made-up-\u20ac"]) {
      expect(await checkSetupLink(token, null, checkToken)).toBe("rejected");
    }
    expect(urls).toEqual([]);
  });

  it("the stored token being refused still signs out", async () => {
    await expect(get("/today")).rejects.toBeInstanceOf(AuthError);
    expect(events).toEqual(["climb:auth"]);
  });
});

describe("#150 welcome step", () => {
  it("saves only what was filled in, with climbing days in week order", () => {
    expect(setupProfile(" Boulder more ", ["Sat", "Mon"], "Etc/UTC")).toEqual({
      goal: "Boulder more",
      weekly_availability: "Climbing days: Mon, Sat",
      timezone: "Etc/UTC",
    });
    expect(setupProfile("  ", [], "")).toEqual({});
  });
});

describe("#150 when the welcome steps show", () => {
  const signedIn = { authed: true, link: null, done: false, pending: 0 };

  it("an account with data never sees them, and is not asked about again", async () => {
    const markDone = vi.fn();
    expect(await welcomeDue(signedIn, async () => ({ fresh: false }), markDone)).toBe(false);
    expect(markDone).toHaveBeenCalledOnce();

    const fetchSetup = vi.fn();
    expect(await welcomeDue({ ...signedIn, done: true }, fetchSetup, markDone)).toBe(false);
    expect(fetchSetup).not.toHaveBeenCalled();
  });

  it("an empty account sees them, and stays unmarked until they are closed", async () => {
    const markDone = vi.fn();
    expect(await welcomeDue(signedIn, async () => ({ fresh: true }), markDone)).toBe(true);
    expect(markDone).not.toHaveBeenCalled();
  });

  it("doesn't ask while signed out, handling a link or holding unsent entries", async () => {
    const fetchSetup = vi.fn();
    for (const state of [{ authed: false }, { link: TOKEN }, { pending: 1 }]) {
      expect(await welcomeDue({ ...signedIn, ...state }, fetchSetup, vi.fn())).toBe(false);
    }
    expect(fetchSetup).not.toHaveBeenCalled();
  });

  it("offline, shows nothing and asks again next time", async () => {
    const markDone = vi.fn();
    const offline = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await welcomeDue(signedIn, offline, markDone)).toBe(false);
    expect(markDone).not.toHaveBeenCalled();
  });
});
