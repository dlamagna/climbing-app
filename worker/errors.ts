// Invalid input. The REST API answers with err.status and the message; MCP tools return the message as a tool error.
export class BadRequest extends Error {
  readonly status: 400 | 403 | 404 = 400;
}

export class NotFound extends BadRequest {
  override readonly status = 404;
}

// The caller isn't allowed to do this (for example an added instance on an owner-only route).
export class Forbidden extends BadRequest {
  override readonly status = 403;
}
