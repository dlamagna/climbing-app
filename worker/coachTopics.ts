// Shared by the worker (worker/coach.ts) and the app (src/coachAnswers.ts): no D1 here.

// The name the app gives the connector when it adds it to Claude; prompts, steps and docs use the same one.
export const CONNECTOR_NAME = "Climb Log";

// Starts a review from any Claude chat with the connector: the daily_review MCP prompt, and the app's copy button.
export const REVIEW_PROMPT_TEXT =
  "Run the daily coach review for the climbing app: call start_daily_review and follow its instructions exactly.";

// The prompt for the routine that runs the review (docs/daily-coach-review.md), shown in the app's setup steps.
export const ROUTINE_PROMPT_TEXT = `Run the daily coach review for the climbing app.

Use the ${CONNECTOR_NAME} connector: call its start_daily_review tool and follow the instructions it returns exactly. Those instructions say when to stop early (nothing new since the last run), how to adjust the plan, leave a coach note, ask the climber questions, and that every run must end with record_coach_run.

Rules:
- Work only through the ${CONNECTOR_NAME} tools. Nobody is watching this session, so don't wait for replies; questions for the climber go through ask_question.
- Don't change the git repository: no edits, commits, branches or pull requests. The checkout is only there because routines need one.
- If a ${CONNECTOR_NAME} tool fails, retry once. If it still fails, stop, and if record_coach_run works, record a no_change run whose summary says which tool failed.
- At the end, reply with a 2-3 line summary of what the run did.`;

// Topic prefix of the weekly "which days will you climb" question (#54): 'week_days:<Monday>'.
export const WEEK_TOPIC = "week_days";
// Its chip for a week without climbing; picking it clears the days in the app.
export const NOT_THIS_WEEK = "Not this week";

// Topic prefix of climbing days picked with Today's "Plan my climbing days" button (#56): 'climb_days:<date>',
// one per day it was set; it covers that date and the CLIMB_DAYS_AHEAD - 1 days after (today and the next 9).
export const CLIMB_DAYS_TOPIC = "climb_days";
export const CLIMB_DAYS_AHEAD = 10;
// The chip for "none of these days" in the button's picker.
export const NO_CLIMBING = "No climbing";
