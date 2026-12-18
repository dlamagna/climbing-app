// History list grouping (#171): the current month stays open; earlier months of this year collapse into one
// group per month; days from before this year collapse into one group per year. Dates are 'YYYY-MM-DD'.

export type DateGroup = { key: string; kind: "recent" | "month" | "year"; label: string; dates: string[] };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// Input in any order; output newest group first, each group's dates newest first.
export function groupDates(dates: string[], today: string): DateGroup[] {
  const thisMonth = today.slice(0, 7);
  const thisYear = today.slice(0, 4);
  const groups = new Map<string, DateGroup>();
  for (const date of [...new Set(dates)].sort().reverse()) {
    let key: string;
    let kind: DateGroup["kind"];
    let label: string;
    if (date.slice(0, 7) >= thisMonth) {
      key = "recent";
      kind = "recent";
      label = "";
    } else if (date.slice(0, 4) === thisYear) {
      key = date.slice(0, 7);
      kind = "month";
      label = MONTHS[Number(date.slice(5, 7)) - 1];
    } else {
      key = date.slice(0, 4);
      kind = "year";
      label = key;
    }
    const g = groups.get(key) ?? { key, kind, label, dates: [] };
    g.dates.push(date);
    groups.set(key, g);
  }
  return [...groups.values()];
}
