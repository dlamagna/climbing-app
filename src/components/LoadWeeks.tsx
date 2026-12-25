// The Load page's weekly view (#173): load, sleep and drinks as three small charts over the same weeks, each with
// its own scale (never two scales on one chart). Tap a week in any of them for all three numbers.
import { prettyDate } from "../dates";
import { usePageState } from "../usePageState";
import { type LoadWeek } from "../../worker/loadSim";

const shortDate = (d: string) => `${d.slice(8)}/${d.slice(5, 7)}`;
const hours = (w: LoadWeek) => (w.sleep_hours === null ? "–" : `${w.sleep_hours}h`);
const drinks = (w: LoadWeek) => (w.drinks === null ? "–" : `${w.drinks}${w.drinks_capped ? "+" : ""}`);

const PANELS = [
  { title: "Training load", value: (w: LoadWeek) => w.total, text: (w: LoadWeek) => String(w.total) },
  { title: "Sleep, average hours a night", value: (w: LoadWeek) => w.sleep_hours, text: hours },
  { title: "Drinks, total", value: (w: LoadWeek) => w.drinks, text: drinks },
];

export function LoadWeeks({ weeks }: { weeks: LoadWeek[] }) {
  const [picked, setPicked] = usePageState("load.picked", weeks.length - 1);
  const w = weeks[picked];

  return (
    <div className="viz">
      {PANELS.map((p) => {
        const max = Math.max(1, ...weeks.map((wk) => p.value(wk) ?? 0));
        return (
          <figure key={p.title} className="load-panel">
            <figcaption className="small">{p.title}</figcaption>
            <div className="bars" role="list" aria-label={p.title}>
              {weeks.map((wk, i) => (
                <button
                  key={wk.week_start}
                  type="button"
                  role="listitem"
                  className={i === picked ? "bar-col picked" : "bar-col"}
                  aria-label={`Week of ${prettyDate(wk.week_start)}: ${p.value(wk) === null ? "not recorded" : p.text(wk)}`}
                  onClick={() => setPicked(i)}
                >
                  <span className="bar-total">{p.text(wk)}</span>
                  <span className="bar-stack" style={{ height: `calc(${(p.value(wk) ?? 0) / max} * (100% - 18px))` }}>
                    {(p.value(wk) ?? 0) > 0 && <span className="seg load-week" style={{ flexGrow: 1 }} />}
                  </span>
                  <span className="bar-label">{shortDate(wk.week_start)}</span>
                </button>
              ))}
            </div>
          </figure>
        );
      })}
      {w && (
        <p className="small" role="note">
          Week of {prettyDate(w.week_start)}
          {picked === weeks.length - 1 && " (so far)"}: load <strong>{w.total}</strong> ({w.finger_raw} fingers) · sleep {hours(w)}
          {w.nights > 0 && ` over ${w.nights} ${w.nights === 1 ? "night" : "nights"}`} · drinks {drinks(w)}
        </p>
      )}
      <details>
        <summary className="small">Show as a table</summary>
        <table className="load-table">
          <thead>
            <tr>
              <th scope="col">Week of</th>
              <th scope="col">Load</th>
              <th scope="col">Sleep</th>
              <th scope="col">Drinks</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((wk) => (
              <tr key={wk.week_start}>
                <th scope="row">{shortDate(wk.week_start)}</th>
                <td>{wk.total}</td>
                <td>{hours(wk)}</td>
                <td>{drinks(wk)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
