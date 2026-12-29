// Adding the Claude connector from the app (#148). Pure, so it can be tested without a browser.

import { CONNECTOR_NAME } from "../worker/coachTopics";

export { CONNECTOR_NAME };

// Opens claude.ai's "add custom connector" dialog with both fields filled in; the user still confirms.
export function claudeConnectorLink(url: string, name = CONNECTOR_NAME): string {
  return `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(name)}&connectorUrl=${encodeURIComponent(url)}`;
}

// GET /api/coach/connector.
export interface ConnectorStatus {
  enabled: boolean; // the "Claude coach" switch (worker/coachSwitch.ts)
  used: boolean;
  automatic: boolean; // logging a session starts the review by itself
  triage: boolean; // feedback is triaged into GitHub issues (owner's deployment only)
  urlShown: boolean; // the app has this user's connector URL (not a member's, who was sent it by the owner)
}

// The Coach tab is only the setup steps until a connector has been used. Without an answer (offline on first
// open, say) it shows the full tab rather than hiding data behind setup.
export const coachNeedsSetup = (status: ConnectorStatus | null): boolean => status?.used === false;
