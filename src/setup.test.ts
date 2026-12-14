// First-run setup (#150): the setup link, pasting it, and the welcome step's profile entries.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError, checkToken, get } from "./api";
import { captureSetupLink, checkSetupLink, clearSetupToken, pendingSetupToken, setupProfile, tokenFromInput } from "./setup";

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
