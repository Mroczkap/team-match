import { groupCodes, type GroupCount } from "./rules.js";

export type DrawAssignment = {
  teamId: string;
  groupCode: string;
  position: number;
};

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    const current = copy[index];
    copy[index] = copy[swap];
    copy[swap] = current;
  }
  return copy;
}

export function dealTeams(teamIds: readonly string[], groupCount: GroupCount, seed?: number): DrawAssignment[] {
  const codes = groupCodes(groupCount);
  const ordered = shuffle(teamIds, seed == null ? Math.random : mulberry32(seed));
  const buckets = new Map(codes.map((code) => [code, [] as string[]]));
  ordered.forEach((teamId, index) => {
    buckets.get(codes[index % groupCount])?.push(teamId);
  });
  const assignments: DrawAssignment[] = [];
  for (const code of codes) {
    for (const [index, teamId] of (buckets.get(code) ?? []).entries()) {
      assignments.push({ teamId, groupCode: code, position: index + 1 });
    }
  }
  return assignments;
}
