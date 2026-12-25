// Weekly chart "by gym" view (#157): each week's hours stacked by gym or outdoor location, in the colour stored
// for it. Tap a week for the time at each. Every colour comes with its name.
import { useState } from "react";
import { prettyDate } from "../dates";
import { type PlaceColor, gymWeeks, swatchClass } from "../gymChart";
import { type MixSession, formatMinutes } from "../../worker/typeGroups";

const hours = (min: number) => `${Math.round(min / 6) / 10}h`;

export function GymWeekChart({ weekStarts, sessions, colors }: { weekStarts: string[]; sessions: MixSession[]; colors: PlaceColor[] }) {
  const { places, weeks } = gymWeeks(sessions, weekStarts, colors);
  const [picked, setPicked] = useState(weeks.length - 1);
  const totals = weeks.map((w) => Object.values(w).reduce((a, b) => a + b, 0));
  const max = Math.max(1, ...totals);
  const w = weeks[picked];
  const at = places.filter((p) => w?.[p.id]);

  return (
    <div className="viz">
      <div className="legend wrap" aria-label="Gyms and crags">
        {places.map((p) => (
          <span key={p.id}>
            <i className={`swatch ${swatchClass(p.slot)}`} /> {p.label}
          </span>
        ))}
      </div>
      <div className="bars" role="list">
        {weeks.map((wk, i) => (
          <button
            key={weekStarts[i]}
            role="listitem"
            className={i === picked ? "bar-col picked" : "bar-col"}
            aria-label={`Week of ${prettyDate(weekStarts[i])}: ${places.filter((p) => wk[p.id]).map((p) => `${p.label} ${formatMinutes(wk[p.id])}`).join(", ") || "nothing logged"}`}
            onClick={() => setPicked(i)}
          >
            <span className="bar-total">{totals[i] ? hours(totals[i]) : ""}</span>
            <span className="bar-stack" style={{ height: `calc(${totals[i] / max} * (100% - 18px))` }}>
              {/* Top of the stack first (column flex), so the first place sits on the baseline. */}
              {[...places].reverse().map((p) => wk[p.id] && <span key={p.id} className={`seg ${swatchClass(p.slot)}`} style={{ flexGrow: wk[p.id] }} />)}
            </span>
            <span className="bar-label">
              {weekStarts[i].slice(8)}/{weekStarts[i].slice(5, 7)}
            </span>
          </button>
        ))}
      </div>
      {w && (
        <div className="viz-detail">
          <p className="small">
            Week of {prettyDate(weekStarts[picked])}: <strong>{formatMinutes(totals[picked])}</strong>
          </p>
          <ul className="group-rows" aria-label="Time per gym or crag that week">
            {at.map((p) => (
              <li key={p.id}>
                <span className="name">
                  <i className={`swatch ${swatchClass(p.slot)}`} /> {p.label}
                </span>
                <span className="nums">{formatMinutes(w[p.id])}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
