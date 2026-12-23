// Compile-time proof that raw database access is closed off (#182). Never imported: `npm run build` type-checks it,
// and it fails to build if a raw D1Database is ever accepted where a scoped handle is required, or the other way round.
import { type ScopedDb, scoped } from "./scoped";

declare const raw: D1Database;
declare function dataAccess(db: ScopedDb): void;

dataAccess(scoped(raw, 1));
// @ts-expect-error a raw D1Database is not a scoped handle
dataAccess(raw);
// @ts-expect-error a plain object shaped like one is not either
dataAccess({ prepare: raw.prepare, batch: raw.batch, userId: 1 });
// @ts-expect-error the scoped handle exposes no way back to the raw database
scoped(raw, 1).exec("SELECT 1");
