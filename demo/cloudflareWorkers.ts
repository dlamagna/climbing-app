// A stand-in for the Workers runtime's "cloudflare:workers" module, for the demo bundle and the Node tests.
// worker/index.ts re-exports the owner-only FeedbackBridge, which extends this class; nothing in the demo
// calls it, and the tests construct it directly.
export class WorkerEntrypoint<Env = unknown> {
  constructor(
    public ctx: { props: unknown },
    public env: Env,
  ) {}
}
