// What the app says happens to feedback (everything sent is visible to the other users, #146). Only the owner's deployment turns it into GitHub issues (#148):
// added instances have no triage, so nothing there may promise a review or an issue. `triage` is undefined
// until the server has answered, which reads like an added instance, so nothing is promised too early.
import type { FeedbackPriority } from "./types";

interface FeedbackCopy {
  menu: string; // the More page's subtitle
  note: string; // under the form
  sent: string; // toast
  waiting: string; // status of feedback nobody has acted on
  noPriority: string;
  priorities: { value: FeedbackPriority; label: string; hint: string }[];
}

const priorities = (hints: [string, string, string]) => (["P0", "P1", "P2"] as const).map((value, i) => ({ value, label: value, hint: hints[i] }));

const TRIAGED: FeedbackCopy = {
  menu: "Bugs and ideas - the coach turns them into GitHub issues",
  note: "The daily review decides whether it becomes an issue on the app's public GitHub repo. Issues are written in general terms; nothing personal is copied there. If other people use this app, they can see what you send.",
  sent: "Thanks - the coach will look at it in the next daily review",
  waiting: "waiting for review",
  noPriority: "Not picked: the coach decides.",
  // What each priority means (#68). The coach review files the issue with the one picked; none picked = it decides.
  priorities: priorities([
    "Blocks daily use. Filed as urgent in the next review.",
    "Worth doing soon. Picked up by the issue worker after your next session.",
    "Nice to have. Goes to the backlog.",
  ]),
};

// The owner's copy with the coach off, and any self-hosted copy: nothing leaves it.
const LOCAL: FeedbackCopy = {
  menu: "Bugs and ideas about the app",
  note: "Saved in this copy of the app. Nothing reviews it automatically or files it as a GitHub issue. If other people use this app, they can see what you send.",
  sent: "Feedback saved",
  waiting: "saved",
  noPriority: "Not picked.",
  priorities: priorities(["Blocks daily use.", "Worth doing soon.", "Nice to have."]),
};

// An added instance (#146): its feedback goes to the owner's app and waits there for approval.
const SHARED: FeedbackCopy = {
  menu: "Bugs and ideas about the app",
  note: "Sent to the app's owner and visible to the other users of the app. It waits for approval; nothing reviews it automatically or files it as a GitHub issue. You can edit or delete it until it is approved.",
  sent: "Feedback sent",
  waiting: "waiting for approval",
  noPriority: "Not picked.",
  priorities: priorities(["Blocks daily use.", "Worth doing soon.", "Nice to have."]),
};

export type FeedbackKind = "triaged" | "local" | "shared";
const COPIES: Record<FeedbackKind, FeedbackCopy> = { triaged: TRIAGED, local: LOCAL, shared: SHARED };

// triage: whether this deployment turns feedback into issues (undefined until the server has answered).
// Only an added instance answers false; it sends feedback to the owner whether or not its coach is on.
export const feedbackKind = (coach: boolean, triage: boolean | undefined): FeedbackKind =>
  triage === false ? "shared" : coach && triage ? "triaged" : "local";

export const feedbackCopy = (kind: FeedbackKind): FeedbackCopy => COPIES[kind];
