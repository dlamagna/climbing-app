import { describe, expect, it } from "vitest";
import { CONNECTOR_NAME, claudeConnectorLink, coachNeedsSetup } from "./connector";

const URL_WITH_ODD_CHARS = "https://climb.example/mcp/a%20b&c=d#e";

describe("#148 add-connector link", () => {
  it("#148 encodes the name and URL so neither can add parameters", () => {
    const link = claudeConnectorLink(URL_WITH_ODD_CHARS);
    expect(link).toBe(
      `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(CONNECTOR_NAME)}&connectorUrl=${encodeURIComponent(URL_WITH_ODD_CHARS)}`,
    );
    const params = new URL(link).searchParams;
    expect([...params.keys()]).toEqual(["modal", "connectorName", "connectorUrl"]);
    expect(params.get("connectorName")).toBe(CONNECTOR_NAME);
    expect(params.get("connectorUrl")).toBe(URL_WITH_ODD_CHARS);
  });
});

describe("#148 Coach tab before a connector is used", () => {
  it("#148 shows only the setup steps until a connector is used", () => {
    expect(coachNeedsSetup({ enabled: true, used: false, automatic: false, triage: true, urlShown: true })).toBe(true);
    expect(coachNeedsSetup({ enabled: true, used: true, automatic: false, triage: true, urlShown: true })).toBe(false);
    expect(coachNeedsSetup(null)).toBe(false); // no answer: don't hide existing data
  });
});
