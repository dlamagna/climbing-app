import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CONNECTOR_NAME, ROUTINE_PROMPT_TEXT } from "./coachTopics";

const read = (path: string) => readFileSync(join(import.meta.dirname, "..", path), "utf8");

// The app adds the connector as CONNECTOR_NAME, so a prompt or doc that calls it something else sends the
// user looking for a connector they don't have.
describe("#238 one connector name", () => {
  it("#238 the routine prompt names the connector as the app adds it", () => {
    expect(ROUTINE_PROMPT_TEXT).toContain(`Use the ${CONNECTOR_NAME} connector`);
    expect(ROUTINE_PROMPT_TEXT).not.toMatch(/climbing-app/);
  });

  it.each(["docs/daily-coach-review.md", "docs/instances.md", "README.md"])("#238 %s uses no other name for it", (path) => {
    expect(read(path)).not.toMatch(/climbing-app (MCP|connector|tool)/);
  });

  it("#238 the documented owner prompt names it too", () => {
    expect(read("docs/daily-coach-review.md")).toContain(`Use the ${CONNECTOR_NAME} connector`);
  });
});
