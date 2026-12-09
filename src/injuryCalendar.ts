// Per-day view of injuries for the Injuries calendar: which injuries were active on a day, and any
// pain score logged that day. Pure string date maths; unit tested in injuryCalendar.test.ts.

import { addDays } from "../worker/load";
import { monthEnd, monthOf, monthStart } from "./calendar";
import type { Injury } from "./types";

export interface InjuryDay {
  active: Injury[]; // injuries ongoing on the day (started on or before it, not healed before it)
  pain: { injury: Injury; pain: number }[]; // pain scores logged that day
}

// Days of one month that have anything to show. Healed injuries count through their healed date.
export function injuriesByDay(injuries: readonly Injury[], month: string, today: string): Record<string, InjuryDay> {
  const days: Record<string, InjuryDay> = {};
  const first = monthStart(month);
  const last = monthEnd(month) < today ? monthEnd(month) : today;
  const slot = (d: string) => (days[d] ??= { active: [], pain: [] });
  for (const inj of injuries) {
    const from = inj.started_on > first ? inj.started_on : first;
    const endDay = inj.resolved_on ?? last;
    const to = endDay < last ? endDay : last;
    for (let d = from; d <= to; d = addDays(d, 1)) slot(d).active.push(inj);
    for (const u of inj.updates ?? []) if (monthOf(u.date) === month) slot(u.date).pain.push({ injury: inj, pain: u.pain });
  }
  return days;
}
