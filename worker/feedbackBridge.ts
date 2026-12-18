// The only thing the owner's Worker offers to other instances (#146): a named entrypoint for a service
// binding. Nothing is public. Each public method is a feedback operation; the caller is identified by the
// props in its binding's configuration (scripts/instances.mjs), not by anything the app sent.
import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "./db";
import { withIssueStatus } from "./github";
import {
  type BridgeResult,
  type FeedbackSource,
  type SharedFeedbackRow,
  bridgeAdd,
  bridgeEdit,
  bridgeList,
  bridgeRemove,
  guarded,
  parseSource,
} from "./sharedFeedback";

const source = (props: unknown): FeedbackSource => parseSource(props);

export class FeedbackBridge extends WorkerEntrypoint<Env> {
  list(): Promise<BridgeResult<SharedFeedbackRow[]>> {
    return guarded(async () => withIssueStatus(this.env, await bridgeList(this.env.DB, source(this.ctx.props))));
  }
  add(body: unknown, key: string | null): Promise<BridgeResult<{ id: number }>> {
    return guarded(() => bridgeAdd(this.env.DB, source(this.ctx.props), body, key));
  }
  edit(id: number, body: unknown): Promise<BridgeResult<null>> {
    return guarded(async () => (await bridgeEdit(this.env.DB, source(this.ctx.props), id, body), null));
  }
  remove(id: number): Promise<BridgeResult<null>> {
    return guarded(async () => (await bridgeRemove(this.env.DB, source(this.ctx.props), id), null));
  }
}
