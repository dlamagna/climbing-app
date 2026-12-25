import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HUES } from "./gymChart";

// Any two gyms can end up next to each other (a week skips the places without time, and the legend lists them all),
// so every pair of gym colours, and the grey for no gym, must be told apart in both themes: with full colour vision
// and with red-green colour blindness. Same measure as the dataviz palette validator: OKLab distance x100, with
// Machado 2009 simulation.
const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

const BLIND = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
};
const linear = (hex: string) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
function oklab([r, g, b]: number[]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
const distance = (a: number[], b: number[]) => 100 * Math.hypot(...oklab(a).map((v, i) => v - oklab(b)[i]));
const seen = (rgb: number[], m: number[][]) => m.map((row) => Math.max(0, Math.min(1, row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2])));

// The theme blocks of styles.css, in order: dark, the phone's light mode, forced light.
const values = (name: string) => [...css.matchAll(new RegExp(`--${name}: (#[0-9a-f]{6});`, "g"))].map((m) => m[1]);
const THEMES = ["dark", "light (phone)", "light (forced)"];

describe("#157 gym colours in styles.css", () => {
  it("has one per hue in every theme", () => {
    for (let i = 1; i <= HUES; i++) expect(values(`gym-${i}`), `--gym-${i}`).toHaveLength(THEMES.length);
    expect(values(`gym-${HUES + 1}`)).toEqual([]);
  });

  it.each(THEMES.map((t, i) => [t, i]))("keeps every pair apart in the %s theme", (_, theme) => {
    const colours = [...Array.from({ length: HUES }, (_, i) => `gym-${i + 1}`), "group-other"].map((n) => [n, values(n)[theme as number]]);
    const close: string[] = [];
    colours.forEach(([a, x], i) =>
      colours.slice(i + 1).forEach(([b, y]) => {
        const normal = distance(linear(x), linear(y));
        const blind = Math.min(...Object.values(BLIND).map((m) => distance(seen(linear(x), m), seen(linear(y), m))));
        if (normal < 15 || blind < 8) close.push(`${a} ${x} / ${b} ${y}: ${normal.toFixed(1)}, colour blind ${blind.toFixed(1)}`);
      }),
    );
    expect(close).toEqual([]);
  });
});
