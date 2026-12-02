export type RoundPlan = {
  round: number;
  matches: [number, number][];
  bye: number | null;
};

/**
 * Algorytm kołowy z fikcyjnym uczestnikiem przy nieparzystej liczbie drużyn.
 * Dla pięciu drużyn pary pokrywają się z terminarzem wzorcowym ze specyfikacji.
 * Numery pozycji są 1-indeksowane.
 */
export function roundRobin(teamCount: number): RoundPlan[] {
  if (teamCount < 2) return [];
  const ids = Array.from({ length: teamCount }, (_, index) => index + 1);
  const row = teamCount % 2 === 1 ? [...ids, 0] : [...ids];
  const size = row.length;
  const rounds: RoundPlan[] = [];
  let rotation = [...row];

  for (let round = 1; round < size; round += 1) {
    const matches: [number, number][] = [];
    let bye: number | null = null;
    for (let index = 0; index < size / 2; index += 1) {
      const home = rotation[index];
      const away = rotation[size - 1 - index];
      if (home === 0) bye = away;
      else if (away === 0) bye = home;
      else matches.push([home, away]);
    }
    rounds.push({ round, matches, bye });
    const fixed = rotation[0];
    const rest = rotation.slice(1);
    const last = rest.pop();
    if (last === undefined) break;
    rotation = [fixed, last, ...rest];
  }

  return rounds;
}

export function allPairs(teamCount: number): [number, number][] {
  return roundRobin(teamCount).flatMap((round) => round.matches);
}
