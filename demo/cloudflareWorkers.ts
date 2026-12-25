// A stand-in for the Workers runtime's "cloudflare:workers" module, for the demo bundle and the Node tests.
// worker/index.ts exports the owner-only FeedbackBridge, which nothing in the demo calls, and the query tool's
// QueryCopy Durable Object, which the demo and the tests construct directly (demo/queryCopy.ts).
export class WorkerEntrypoint<Env = unknown> {
  constructor(
    public ctx: { props: unknown },
    public env: Env,
  ) {}
}

export class DurableObject<Env = unknown> {
  constructor(
    public ctx: any,
    public env: Env,
  ) {}
}
