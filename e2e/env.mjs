// Throwaway values for the browser tests. They only protect a worker that lives for one test run, on
// 127.0.0.1, with an empty database that is deleted at the start of every run. They are not secrets.
export const PORT = 8799;
export const BASE_URL = `http://127.0.0.1:${PORT}`;
export const APP_TOKEN = "e2e-app-token-for-local-test-run";
export const MCP_TOKEN = "e2e-mcp-token-for-local-test-run";
// A second user of the same database, a member (e2e/serve.mjs adds them), with no log of their own.
export const MEMBER_APP_TOKEN = "e2e-member-app-token-for-local-test-run";
