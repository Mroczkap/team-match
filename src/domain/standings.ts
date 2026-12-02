export type FinishedMatch = {
  teamABCId: string;
  teamXYZId: string;
  scoreABC: number;
  scoreXYZ: number;
  setsABC: number;
  setsXYZ: number;
  pointsABC: number;
  pointsXYZ: number;
  walkover: boolean;
};

export type PointsRules = {
  pointsForWin: number;
  pointsForLoss: number;
  pointsForWalkoverWin: number;
  pointsForWalkoverLoss: number;
};

export type TieResolution = {
  teamIds: string[];
  orderedTeamIds: string[];
  reason: string;
};

export type TeamTotals = {
  teamId: string;
  played: number;
  wins: number;
  losses: number;
  walkovers: number;
  classificationPoints: number;
  rubbersFor: number;
  rubbersAgainst: number;
  setsFor: number;
  setsAgainst: number;
  pointsFor: number;
  pointsAgainst: number;
};

export type StandingBand = {
  teamIds: string[];
  decided: boolean;
  detail: string;
};

export type StandingsResult = {
  rows: Array<TeamTotals & { placeFrom: number; placeTo: number; decided: boolean; detail: string }>;
  bands: StandingBand[];
  fullyDecided: boolean;
  log: string[];
};

type Ratio = { for: number; against: number };

function emptyTotals(teamId: string): TeamTotals {
  return {
    teamId,
    played: 0,
    wins: 0,
    losses: 0,
    walkovers: 0,
    classificationPoints: 0,
    rubbersFor: 0,
    rubbersAgainst: 0,
    setsFor: 0,
    setsAgainst: 0,
    pointsFor: 0,
    pointsAgainst: 0,
  };
}

export function accumulate(teamIds: string[], matches: FinishedMatch[], rules: PointsRules): Map<string, TeamTotals> {
  const totals = new Map(teamIds.map((teamId) => [teamId, emptyTotals(teamId)]));
  for (const match of matches) {
    const abc = totals.get(match.teamABCId);
    const xyz = totals.get(match.teamXYZId);
    if (!abc || !xyz) continue;
    abc.played += 1;
    xyz.played += 1;
    const abcWon = match.scoreABC > match.scoreXYZ;
    if (abcWon) {
      abc.wins += 1;
      xyz.losses += 1;
    } else {
      xyz.wins += 1;
      abc.losses += 1;
    }
    if (match.walkover) {
      if (abcWon) xyz.walkovers += 1;
      else abc.walkovers += 1;
      abc.classificationPoints += abcWon ? rules.pointsForWalkoverWin : rules.pointsForWalkoverLoss;
      xyz.classificationPoints += abcWon ? rules.pointsForWalkoverLoss : rules.pointsForWalkoverWin;
    } else {
      abc.classificationPoints += abcWon ? rules.pointsForWin : rules.pointsForLoss;
      xyz.classificationPoints += abcWon ? rules.pointsForLoss : rules.pointsForWin;
    }
    abc.rubbersFor += match.scoreABC;
    abc.rubbersAgainst += match.scoreXYZ;
    xyz.rubbersFor += match.scoreXYZ;
    xyz.rubbersAgainst += match.scoreABC;
    abc.setsFor += match.setsABC;
    abc.setsAgainst += match.setsXYZ;
    xyz.setsFor += match.setsXYZ;
    xyz.setsAgainst += match.setsABC;
    abc.pointsFor += match.pointsABC;
    abc.pointsAgainst += match.pointsXYZ;
    xyz.pointsFor += match.pointsXYZ;
    xyz.pointsAgainst += match.pointsABC;
  }
  return totals;
}

function subsetKey(teamIds: string[]): string {
  return [...teamIds].sort().join("|");
}

function ratioCompare(left: Ratio, right: Ratio): number | "missing" {
  const leftEmpty = left.for === 0 && left.against === 0;
  const rightEmpty = right.for === 0 && right.against === 0;
  if (leftEmpty && rightEmpty) return 0;
  if (leftEmpty || rightEmpty) return "missing";
  const leftInfinite = left.against === 0 && left.for > 0;
  const rightInfinite = right.against === 0 && right.for > 0;
  if (leftInfinite && rightInfinite) return 0;
  if (leftInfinite) return 1;
  if (rightInfinite) return -1;
  const crossLeft = left.for * right.against;
  const crossRight = right.for * left.against;
  if (crossLeft === crossRight) return 0;
  return crossLeft > crossRight ? 1 : -1;
}

function matchesAmong(matches: FinishedMatch[], teamIds: string[]): FinishedMatch[] {
  const allowed = new Set(teamIds);
  return matches.filter((match) => allowed.has(match.teamABCId) && allowed.has(match.teamXYZId));
}

type Criterion =
  | { name: string; kind: "points"; value: (totals: TeamTotals) => number }
  | { name: string; kind: "ratio"; value: (totals: TeamTotals) => Ratio };

const MINI_CRITERIA: Criterion[] = [
  { name: "Punkty w meczach bezpośrednich", kind: "points", value: (totals) => totals.classificationPoints },
  {
    name: "Stosunek pojedynków",
    kind: "ratio",
    value: (totals) => ({ for: totals.rubbersFor, against: totals.rubbersAgainst }),
  },
  {
    name: "Stosunek setów",
    kind: "ratio",
    value: (totals) => ({ for: totals.setsFor, against: totals.setsAgainst }),
  },
  {
    name: "Stosunek małych punktów",
    kind: "ratio",
    value: (totals) => ({ for: totals.pointsFor, against: totals.pointsAgainst }),
  },
];

function partition(
  teamIds: string[],
  criterion: Criterion,
  totals: Map<string, TeamTotals>,
): { ok: true; groups: string[][] } | { ok: false; reason: string } {
  const indexed = teamIds.map((teamId, index) => ({ teamId, index, totals: totals.get(teamId)! }));
  if (criterion.kind === "points") {
    const sorted = [...indexed].sort((left, right) => {
      const delta = criterion.value(right.totals) - criterion.value(left.totals);
      return delta || left.index - right.index;
    });
    const groups: string[][] = [];
    for (const item of sorted) {
      const last = groups[groups.length - 1];
      const same = last && criterion.value(totals.get(last[0])!) === criterion.value(item.totals);
      if (same) last.push(item.teamId);
      else groups.push([item.teamId]);
    }
    return { ok: true, groups };
  }

  for (let i = 0; i < indexed.length; i += 1) {
    for (let j = i + 1; j < indexed.length; j += 1) {
      const compared = ratioCompare(criterion.value(indexed[i].totals), criterion.value(indexed[j].totals));
      if (compared === "missing") {
        return {
          ok: false,
          reason: `${criterion.name}: brak danych (0/0), wymagana decyzja sędziego głównego`,
        };
      }
    }
  }

  const sorted = [...indexed].sort((left, right) => {
    const compared = ratioCompare(criterion.value(left.totals), criterion.value(right.totals));
    if (compared === "missing" || compared === 0) return left.index - right.index;
    return -compared;
  });
  const groups: string[][] = [];
  for (const item of sorted) {
    const last = groups[groups.length - 1];
    const same =
      last &&
      ratioCompare(criterion.value(totals.get(last[0])!), criterion.value(item.totals)) === 0;
    if (same) last.push(item.teamId);
    else groups.push([item.teamId]);
  }
  return { ok: true, groups };
}

function resolveTied(
  teamIds: string[],
  allMatches: FinishedMatch[],
  rules: PointsRules,
  resolutions: TieResolution[],
  log: string[],
  provisional: boolean,
): StandingBand[] {
  if (teamIds.length <= 1) {
    return [{ teamIds, decided: true, detail: teamIds.length === 1 ? "Jednoznaczne miejsce" : "" }];
  }

  const mutual = matchesAmong(allMatches, teamIds);
  const totals = accumulate(teamIds, mutual, rules);

  for (const criterion of MINI_CRITERIA) {
    const split = partition(teamIds, criterion, totals);
    if (!split.ok) {
      log.push(split.reason);
      return manualDecision(teamIds, resolutions, split.reason, log, provisional);
    }
    if (split.groups.length === 1) continue;

    log.push(
      `${criterion.name} rozdziela ${teamIds.join(", ")} na ${split.groups.map((group) => group.join("+")).join(" > ")}.`,
    );
    const bands: StandingBand[] = [];
    for (const group of split.groups) {
      if (group.length === 1) {
        bands.push({
          teamIds: group,
          decided: true,
          detail: criterion.name,
        });
      } else {
        log.push(`Ponowne liczenie minitabeli dla ${group.join(", ")}.`);
        bands.push(...resolveTied(group, allMatches, rules, resolutions, log, provisional));
      }
    }
    return bands;
  }

  const reason = "Wszystkie kryteria minitabeli są równe. Wymagana decyzja sędziego głównego.";
  log.push(`${reason} Zespoły: ${teamIds.join(", ")}.`);
  return manualDecision(teamIds, resolutions, reason, log, provisional);
}

function manualDecision(
  teamIds: string[],
  resolutions: TieResolution[],
  reason: string,
  log: string[],
  provisional: boolean,
): StandingBand[] {
  const manual = resolutions.find((resolution) => subsetKey(resolution.teamIds) === subsetKey(teamIds));
  if (!manual) {
    if (provisional) {
      return teamIds.map((teamId) => ({
        teamIds: [teamId],
        decided: true,
        detail: "Kolejność prowizoryczna",
      }));
    }
    return [{ teamIds, decided: false, detail: reason }];
  }
  const ordered = manual.orderedTeamIds.filter((teamId) => teamIds.includes(teamId));
  if (subsetKey(ordered) !== subsetKey(teamIds)) return [{ teamIds, decided: false, detail: reason }];
  log.push(`Remis ${teamIds.join(", ")} rozstrzygnięty decyzją sędziego.`);
  return ordered.map((teamId) => ({
    teamIds: [teamId],
    decided: true,
    detail: `Decyzja sędziego głównego: ${manual.reason}`,
  }));
}

export function computeStandings(
  teamIdsInDrawOrder: string[],
  matches: FinishedMatch[],
  rules: PointsRules,
  resolutions: TieResolution[] = [],
  provisional = false,
): StandingsResult {
  const relevant = matchesAmong(matches, teamIdsInDrawOrder);
  const overall = accumulate(teamIdsInDrawOrder, relevant, rules);
  const overallSplit = partition(teamIdsInDrawOrder, MINI_CRITERIA[0], overall);
  const log: string[] = [];
  const bands: StandingBand[] = [];

  if (overallSplit.ok) {
    for (const bucket of overallSplit.groups) {
      if (bucket.length === 1) {
        bands.push({ teamIds: bucket, decided: true, detail: "Punkty klasyfikacyjne" });
      } else {
        log.push(`Remis punktowy: ${bucket.join(", ")}.`);
        bands.push(...resolveTied(bucket, relevant, rules, resolutions, log, provisional));
      }
    }
  }

  const rows: StandingsResult["rows"] = [];
  let place = 1;
  for (const band of bands) {
    const placeFrom = place;
    const placeTo = place + band.teamIds.length - 1;
    for (const teamId of band.teamIds) {
      rows.push({
        ...overall.get(teamId)!,
        placeFrom,
        placeTo,
        decided: band.decided,
        detail: band.detail,
      });
    }
    place = placeTo + 1;
  }

  return {
    rows,
    bands,
    fullyDecided: bands.every((band) => band.decided),
    log,
  };
}
