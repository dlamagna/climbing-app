// The build line under Profile & settings (#186), from GET /api/about. The time is the deployed commit's, so two
// phones on the same deploy show the same text.

export interface About {
  deployed_epoch: number | null; // unix seconds; null on a build that wasn't deployed by CI
  instance: string | null; // "u2" on an added instance, else null
}

// null when there is nothing to say (local development, the demo).
export function aboutLine(about: About | null | undefined): string | null {
  if (!about) return null;
  const parts = [
    ...(about.deployed_epoch ? [`Version of ${new Date(about.deployed_epoch * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`] : []),
    ...(about.instance ? [`copy ${about.instance}`] : []),
  ];
  return parts.length ? parts.join(" · ") : null;
}
