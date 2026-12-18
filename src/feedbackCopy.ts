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
  note: "The daily review decides whether it becomes an issue on the app's public GitHub repo. Issues are written in general terms; nothing personal is copied there. What you send is visible to the other users of the app.",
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

const KEPT: FeedbackCopy = {
  menu: "Bugs and ideas about the app",
  note: "Sent to the app's owner and visible to the other users of the app. It waits for approval; nothing reviews it automatically or files it as a GitHub issue. You can edit or delete it until it is approved.",
  sent: "Feedback sent",
  waiting: "saved",
  noPriority: "Not picked.",
  priorities: priorities(["Blocks daily use.", "Worth doing soon.", "Nice to have."]),
};

export const feedbackCopy = (triage: boolean | undefined): FeedbackCopy => (triage ? TRIAGED : KEPT);
