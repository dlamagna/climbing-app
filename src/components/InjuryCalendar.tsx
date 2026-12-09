// Month calendar of injuries: a tinted day means an injury was active, the number is the day's pain score.
// Tap a day to list the injuries active on it.
import { useState } from "react";
import { monthGrid, monthLabel, monthOf, shiftMonth } from "../calendar";
import { dayLabel } from "../dates";
import { injuriesByDay } from "../injuryCalendar";
import type { Injury } from "../types";
import { injuryName } from "./injury";

const DOW = ["M", "T", "W", "T", "F", "S", "S"];

export function InjuryCalendar({ injuries, today }: { injuries: Injury[]; today: string }) {
  const current = monthOf(today);
  const [month, setMonth] = useState(current);
  const [picked, setPicked] = useState<string | null>(today);
  const days = injuriesByDay(injuries, month, today);
  const list = picked && monthOf(picked) === month ? days[picked] : undefined;

  const go = (by: number) => {
    const next = shiftMonth(month, by);
    setMonth(next);
    setPicked(next === current ? today : null);
  };

  return (
    <div className="viz">
      <div className="cal-nav">
        <button type="button" className="icon-btn" aria-label="Previous month" onClick={() => go(-1)}>‹</button>
        <h3 aria-live="polite">{monthLabel(month)}</h3>
        <button type="button" className="icon-btn" aria-label="Next month" disabled={month >= current} onClick={() => go(1)}>›</button>
      </div>
      <div className="cal-grid">
        {DOW.map((d, i) => <span key={i} className="cal-dow" aria-hidden="true">{d}</span>)}
        {monthGrid(month).flat().map((date, i) => {
          if (!date) return <span key={`e${i}`} className="cal-day empty" />;
          const day = days[date];
          const maxPain = day?.pain.length ? Math.max(...day.pain.map((p) => p.pain)) : null;
          const cls = ["cal-day", date === today && "today", date > today && "future", day?.active.length && "injured", date === picked && "picked"]
            .filter(Boolean).join(" ");
          const label = `${dayLabel(date, today)}: ${day?.active.length ? day.active.map(injuryName).join(", ") : "no active injury"}${maxPain !== null ? `, pain ${maxPain}` : ""}`;
          return (
            <button key={date} type="button" className={cls} aria-label={label} aria-pressed={date === picked} onClick={() => setPicked(date)}>
              <span className="num">{Number(date.slice(8))}</span>
              {maxPain !== null && <span className="cal-pain">{maxPain}</span>}
            </button>
          );
        })}
      </div>
      <p className="muted small">Shaded days had an active injury; the number is that day's pain score.</p>
      {picked && monthOf(picked) === month && (
        <div className="cal-list">
          <strong className="small">{dayLabel(picked, today)}</strong>
          {!list?.active.length && <p className="muted small">No active injury.</p>}
          {list?.active.map((inj) => {
            const p = list.pain.find((x) => x.injury.id === inj.id);
            return <p key={inj.id} className="small">{injuryName(inj)}{p ? ` · pain ${p.pain}` : ""}</p>;
          })}
        </div>
      )}
    </div>
  );
}
