// App feedback (#52): bugs and ideas about the app. The daily coach review reads new feedback and decides
// whether to file it as a GitHub issue (written without personal details, since the repo is public).
import { useState } from "react";
import { usePageState } from "../usePageState";
import { isQueued, savedToast, send, useApi } from "../api";
import { Card, Chips, Field, OverflowMenu, PageHeader } from "../components/ui";
import { dayLabel, localDateOf, localToday } from "../dates";
import { NO_FILTER, filterFeedback, highlightPieces, paginate } from "../feedbackFilter";
import type { AppFeedback, FeedbackPriority } from "../types";

// What each priority means (#68). The coach review files the issue with the one picked; none picked = it decides.
const PRIORITIES: { value: FeedbackPriority; label: string; hint: string }[] = [
  { value: "P0", label: "P0", hint: "Blocks daily use. Filed as urgent in the next review." },
  { value: "P1", label: "P1", hint: "Worth doing soon. Picked up by the issue worker after your next session." },
  { value: "P2", label: "P2", hint: "Nice to have. Goes to the backlog." },
];

// The linked issue's progress (#70): "live" means the fix is in the running app.
const ISSUE_STATUS: Record<NonNullable<AppFeedback["issue_status"]>, { label: string; cls: string }> = {
  open: { label: "open", cls: "" },
  merged: { label: "merged", cls: "partial" },
  deploying: { label: "merged, deploying", cls: "partial" },
  live: { label: "live", cls: "done" },
  closed: { label: "closed", cls: "skipped" },
};

const STATUS: Record<AppFeedback["status"], string> = {
  new: "waiting for review",
  filed: "filed",
  duplicate: "already planned",
  declined: "not filed",
};

const STATUS_FILTERS = (Object.keys(STATUS) as AppFeedback["status"][]).map((value) => ({ value, label: STATUS[value] }));

export default function Feedback() {
  const today = localToday();
  const { data, error, reload } = useApi<AppFeedback[]>("/feedback");
  const [text, setText] = useState("");
  const [priority, setPriority] = useState<FeedbackPriority | null>(null);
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
      savedToast(result, "Thanks - the coach will look at it in the next daily review");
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
            <p className="muted small">{priority ? PRIORITIES.find((p) => p.value === priority)!.hint : "Not picked: the coach decides."}</p>
          </Field>
          <p className="muted small">
            The daily review decides whether it becomes an issue on the app's public GitHub repo. Issues are written in general terms; nothing
            personal is copied there.
          </p>
          <button className="btn primary block" disabled={busy || !text.trim()} onClick={submit}>
            Send
          </button>
        </div>
      </Card>
      {error && <p className="error">{error}</p>}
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
                    <OverflowMenu
                      label="Feedback options"
                      items={[
                        ...(f.status === "new" ? [{ label: "Edit", onSelect: () => setEditing({ id: f.id, text: f.text, priority: f.priority }) }] : []),
                        { label: "Delete", danger: true, onSelect: () => remove(f.id) },
                      ]}
                    />
                  </div>
                )}
                <p className="muted small">
                  {dayLabel(localDateOf(f.created_at), today)} ·{" "}
                  {f.priority && <span className="tag">{f.priority}</span>}{f.priority && " "}
                  <span className={`tag status ${f.status === "new" ? "" : f.status === "declined" ? "skipped" : "done"}`}>{STATUS[f.status]}</span>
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
