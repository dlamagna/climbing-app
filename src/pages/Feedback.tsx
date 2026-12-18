// App feedback (#52): bugs and ideas about the app. On the owner's deployment the daily coach review reads new
// feedback and decides whether to file it as a GitHub issue (written without personal details, since the repo
// is public). Added instances only keep it; feedbackCopy words the page for each (#148).
import { useState } from "react";
import { usePageState } from "../usePageState";
import { isQueued, savedToast, send, useApi } from "../api";
import { Card, Chips, Field, OverflowMenu, PageHeader } from "../components/ui";
import { useCoachEnabled } from "../coachSwitch";
import { dayLabel, localDateOf, localToday } from "../dates";
import type { ConnectorStatus } from "../connector";
import { feedbackCopy, feedbackKind } from "../feedbackCopy";
import { NO_FILTER, filterFeedback, highlightPieces, paginate } from "../feedbackFilter";
import type { AppFeedback, FeedbackPriority } from "../types";

// The linked issue's progress (#70): "live" means the fix is in the running app.
const ISSUE_STATUS: Record<NonNullable<AppFeedback["issue_status"]>, { label: string; cls: string }> = {
  open: { label: "open", cls: "" },
  merged: { label: "merged", cls: "partial" },
  deploying: { label: "merged, deploying", cls: "partial" },
  live: { label: "live", cls: "done" },
  closed: { label: "closed", cls: "skipped" },
};

const statusLabels = (waiting: string): Record<AppFeedback["status"], string> => ({
  new: waiting,
  filed: "filed",
  duplicate: "already planned",
  declined: "not filed",
  waiting_approval: "waiting for approval",
  approved: "approved",
  rejected: "rejected",
});

export default function Feedback() {
  const today = localToday();
  const { data, error, reload } = useApi<AppFeedback[]>("/feedback");
  const { data: waiting, reload: reloadWaiting } = useApi<{ count: number }>("/feedback/waiting");
  const triage = useApi<ConnectorStatus>("/coach/connector").data?.triage;
  const coach = useCoachEnabled() === true;
  const copy = feedbackCopy(feedbackKind(coach, triage)); // nothing triages while the coach is off
  const PRIORITIES = copy.priorities;
  const STATUS = statusLabels(copy.waiting);
  const STATUS_FILTERS = (Object.keys(STATUS) as AppFeedback["status"][]).map((value) => ({ value, label: STATUS[value] }));
  const [text, setText] = useState("");
  const [priority, setPriority] = useState<FeedbackPriority | null>(null);
  // The priority the owner picks for an item that is still waiting; sent with Approve (#147).
  const [picked, setPicked] = useState<Record<number, FeedbackPriority | null>>({});
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: number; text: string; priority: FeedbackPriority | null } | null>(null);
  const [filter, setFilter] = usePageState("feedback.filter", NO_FILTER);
  const [pageNo, setPageNo] = usePageState("feedback.page", 1);
  const matching = data ? filterFeedback(data, filter) : [];
  const { items: shown, page, pages } = paginate(matching, pageNo);
  const changeFilter = (f: typeof filter) => {
    setFilter(f);
    setPageNo(1);
  };
  const filtering = filter.priority !== null || filter.status !== null || filter.query.trim() !== "";

  async function saveEdit() {
    if (!editing) return;
    setBusy(true);
    try {
      savedToast(await send("PUT", `/feedback/${editing.id}`, { text: editing.text.trim(), priority: editing.priority }), "Feedback updated");
      setEditing(null);
      reload();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // The owner's decision on another user's item (#147).
  async function review(id: number, body: { decision: "approve" | "reject" | "priority"; priority?: FeedbackPriority | null; text?: string }) {
    try {
      savedToast(await send("POST", `/feedback/${id}/review`, body), body.decision === "reject" ? "Rejected" : "Saved");
      reload();
      reloadWaiting();
    } catch (e) {
      alert((e as Error).message);
      reload(); // the item may have changed
      reloadWaiting();
    }
  }

  async function remove(id: number) {
    if (!confirm("Delete this feedback? This can't be undone.")) return;
    try {
      savedToast(await send("DELETE", `/feedback/${id}`), "Deleted");
      reload();
    } catch (e) {
      alert((e as Error).message);
    }
  }

  async function submit() {
    setBusy(true);
    try {
      const result = await send("POST", "/feedback", { text: text.trim(), priority });
      savedToast(result, copy.sent);
      setText("");
      setPriority(null);
      if (!isQueued(result)) reload();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <PageHeader title="App feedback" sub="Bugs, ideas, anything annoying" back="#/more" />
      <Card>
        <div className="form">
          <Field label="What should change?">
            <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. The timer beep is too quiet" />
          </Field>
          <Field label="Priority" hint="optional">
            <Chips clearable options={PRIORITIES} value={priority} onChange={setPriority} />
            <p className="muted small">{priority ? PRIORITIES.find((p) => p.value === priority)!.hint : copy.noPriority}</p>
          </Field>
          <p className="muted small">{copy.note}</p>
          <button className="btn primary block" disabled={busy || !text.trim()} onClick={submit}>
            Send
          </button>
        </div>
      </Card>
      {error && <p className="error">{error}</p>}
      {waiting && waiting.count > 0 && (
        <p className="muted small">
          <strong>{waiting.count}</strong> from other users {waiting.count === 1 ? "is" : "are"} waiting for your approval. Approved items go to the review; rejected ones never leave this app.
        </p>
      )}
      {data && data.length > 0 && (
        <Card title="Sent">
          <div className="form">
            <input
              type="search"
              aria-label="Search feedback"
              placeholder="Search feedback"
              value={filter.query}
              onChange={(e) => changeFilter({ ...filter, query: e.target.value })}
            />
            <Chips wrap clearable options={PRIORITIES.map((p) => ({ value: p.value, label: p.label }))} value={filter.priority}
              onChange={(priority) => changeFilter({ ...filter, priority })} />
            <Chips wrap clearable options={STATUS_FILTERS} value={filter.status} onChange={(status) => changeFilter({ ...filter, status })} />
            {filtering && (
              <p className="muted small">
                {matching.length} of {data.length} match ·{" "}
                <button className="link" onClick={() => changeFilter(NO_FILTER)}>Clear filters</button>
              </p>
            )}
          </div>
          {filtering && matching.length === 0 && <p className="muted small">Nothing matches.</p>}
          <ul className="feedback-list">
            {shown.map((f) => (
              <li key={f.id}>
                {editing?.id === f.id ? (
                  <div className="form">
                    <textarea rows={4} aria-label="Feedback" value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} />
                    <Field label="Priority" hint="optional">
                      <Chips clearable options={PRIORITIES} value={editing.priority} onChange={(priority) => setEditing({ ...editing, priority })} />
                    </Field>
                    <div className="row">
                      <button className="btn primary" disabled={busy || !editing.text.trim()} onClick={saveEdit}>
                        Save
                      </button>
                      <button className="btn" onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="entry">
                    <p className="prewrap">
                      {highlightPieces(f.text, filter.query).map((p, i) => (p.match ? <mark key={i}>{p.text}</mark> : p.text))}
                    </p>
                    {(f.can_edit || f.can_delete) && (
                      <OverflowMenu
                        label="Feedback options"
                        items={[
                          ...(f.can_edit ? [{ label: "Edit", onSelect: () => setEditing({ id: f.id, text: f.text, priority: f.priority }) }] : []),
                          ...(f.can_delete ? [{ label: "Delete", danger: true, onSelect: () => remove(f.id) }] : []),
                        ]}
                      />
                    )}
                  </div>
                )}
                {f.can_review && (
                  <div className="form">
                    {f.status === "waiting_approval" ? (
                      <>
                        <Chips clearable options={PRIORITIES} value={f.id in picked ? picked[f.id] : f.priority} onChange={(p) => setPicked({ ...picked, [f.id]: p })} />
                        <div className="row">
                          <button
                            className="btn primary"
                            onClick={() => review(f.id, { decision: "approve", text: f.text, priority: f.id in picked ? picked[f.id] : f.priority })}
                          >
                            Approve
                          </button>
                          <button className="btn" onClick={() => review(f.id, { decision: "reject" })}>
                            Reject
                          </button>
                        </div>
                      </>
                    ) : (
                      <Chips clearable options={PRIORITIES} value={f.priority} onChange={(priority) => review(f.id, { decision: "priority", priority })} />
                    )}
                  </div>
                )}
                <p className="muted small">
                  {dayLabel(localDateOf(f.created_at), today)} ·{" "}
                  {!f.own && f.source_name && <>{f.source_name} · </>}
                  {!f.own && !f.source_name && <>app owner · </>}
                  {f.priority && <span className="tag">{f.priority}</span>}{f.priority && " "}
                  <span className={`tag status ${f.status === "new" || f.status === "waiting_approval" ? "" : f.status === "declined" || f.status === "rejected" ? "skipped" : "done"}`}>{STATUS[f.status]}</span>
                  {f.issue_number !== null && (
                    <>
                      {" "}
                      ·{" "}
                      {f.issue_url ? (
                        <a href={f.issue_url} target="_blank" rel="noreferrer">
                          #{f.issue_number}
                        </a>
                      ) : (
                        `#${f.issue_number}`
                      )}
                      {f.issue_status && (
                        <>
                          {" "}
                          <span className={`tag status ${ISSUE_STATUS[f.issue_status].cls}`}>{ISSUE_STATUS[f.issue_status].label}</span>
                        </>
                      )}
                    </>
                  )}
                </p>
                {f.reply && <p className="small">{f.reply}</p>}
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <div className="row-between">
              <button className="btn" disabled={page <= 1} onClick={() => setPageNo(page - 1)}>
                Previous
              </button>
              <span className="muted small">
                Page {page} of {pages}
              </span>
              <button className="btn" disabled={page >= pages} onClick={() => setPageNo(page + 1)}>
                Next
              </button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
