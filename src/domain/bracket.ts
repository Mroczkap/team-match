import type { GroupCount, Side } from "./rules.js";

export type BracketStage = "KNOCKOUT" | "CLASSIFICATION";

export type BracketDefinition = {
  bracketKey: string;
  label: string;
  stage: BracketStage;
  round: number;
  sourceABC: string;
  sourceXYZ: string;
  dependsOn: string[];
};

export type ParsedSource =
  | { type: "place"; group: string; place: number }
  | { type: "winner"; key: string }
  | { type: "loser"; key: string };

export function parseSource(source: string): ParsedSource {
  if (source.startsWith("W:")) return { type: "winner", key: source.slice(2) };
  if (source.startsWith("L:")) return { type: "loser", key: source.slice(2) };
  const match = /^([A-D])(\d+)$/.exec(source);
  if (!match) throw new Error(`Nieprawidłowe źródło drabinki: ${source}`);
  return { type: "place", group: match[1], place: Number(match[2]) };
}

export function bracketDefinitions(
  groupCount: GroupCount,
  groupSizes: Record<string, number>,
  classificationMatches: boolean,
): BracketDefinition[] {
  if (groupCount === 1) return [];
  if (groupCount === 2) return twoGroupBracket(groupSizes, classificationMatches);
  return fourGroupBracket(groupSizes, classificationMatches);
}

function pairExists(groupSizes: Record<string, number>, left: string, right: string): boolean {
  const leftSource = parseSource(left);
  const rightSource = parseSource(right);
  if (leftSource.type !== "place" || rightSource.type !== "place") return true;
  return (groupSizes[leftSource.group] ?? 0) >= leftSource.place && (groupSizes[rightSource.group] ?? 0) >= rightSource.place;
}

function twoGroupBracket(groupSizes: Record<string, number>, classificationMatches: boolean): BracketDefinition[] {
  const matches: BracketDefinition[] = [
    {
      bracketKey: "SF1",
      label: "Półfinał 1",
      stage: "KNOCKOUT",
      round: 1,
      sourceABC: "A1",
      sourceXYZ: "B2",
      dependsOn: [],
    },
    {
      bracketKey: "SF2",
      label: "Półfinał 2",
      stage: "KNOCKOUT",
      round: 1,
      sourceABC: "B1",
      sourceXYZ: "A2",
      dependsOn: [],
    },
    {
      bracketKey: "F",
      label: "Finał",
      stage: "KNOCKOUT",
      round: 2,
      sourceABC: "W:SF1",
      sourceXYZ: "W:SF2",
      dependsOn: ["SF1", "SF2"],
    },
    {
      bracketKey: "THIRD",
      label: "Mecz o 3. miejsce",
      stage: "KNOCKOUT",
      round: 2,
      sourceABC: "L:SF1",
      sourceXYZ: "L:SF2",
      dependsOn: ["SF1", "SF2"],
    },
  ];

  const maxPlace = Math.max(groupSizes.A ?? 0, groupSizes.B ?? 0);
  if (!classificationMatches || maxPlace < 3) return matches;
  for (let place = 3; place <= maxPlace; place += 1) {
    const sourceABC = `A${place}`;
    const sourceXYZ = `B${place}`;
    if (!pairExists(groupSizes, sourceABC, sourceXYZ)) continue;
    const finalPlace = place * 2 - 1;
    matches.push({
      bracketKey: `P${finalPlace}`,
      label: `Mecz o ${finalPlace}. miejsce`,
      stage: "CLASSIFICATION",
      round: 1,
      sourceABC,
      sourceXYZ,
      dependsOn: [],
    });
  }
  return matches;
}

function fourGroupBracket(groupSizes: Record<string, number>, classificationMatches: boolean): BracketDefinition[] {
  const matches: BracketDefinition[] = [
    { bracketKey: "QF1", label: "Ćwierćfinał 1", stage: "KNOCKOUT", round: 1, sourceABC: "A1", sourceXYZ: "B2", dependsOn: [] },
    { bracketKey: "QF2", label: "Ćwierćfinał 2", stage: "KNOCKOUT", round: 1, sourceABC: "C1", sourceXYZ: "D2", dependsOn: [] },
    { bracketKey: "QF3", label: "Ćwierćfinał 3", stage: "KNOCKOUT", round: 1, sourceABC: "B1", sourceXYZ: "A2", dependsOn: [] },
    { bracketKey: "QF4", label: "Ćwierćfinał 4", stage: "KNOCKOUT", round: 1, sourceABC: "D1", sourceXYZ: "C2", dependsOn: [] },
    { bracketKey: "SF1", label: "Półfinał 1", stage: "KNOCKOUT", round: 2, sourceABC: "W:QF1", sourceXYZ: "W:QF2", dependsOn: ["QF1", "QF2"] },
    { bracketKey: "SF2", label: "Półfinał 2", stage: "KNOCKOUT", round: 2, sourceABC: "W:QF3", sourceXYZ: "W:QF4", dependsOn: ["QF3", "QF4"] },
    { bracketKey: "F", label: "Finał", stage: "KNOCKOUT", round: 3, sourceABC: "W:SF1", sourceXYZ: "W:SF2", dependsOn: ["SF1", "SF2"] },
    { bracketKey: "THIRD", label: "Mecz o 3. miejsce", stage: "KNOCKOUT", round: 3, sourceABC: "L:SF1", sourceXYZ: "L:SF2", dependsOn: ["SF1", "SF2"] },
  ];

  if (classificationMatches) {
    matches.push(
      { bracketKey: "L5A", label: "Klasyfikacja 5–8, mecz 1", stage: "CLASSIFICATION", round: 2, sourceABC: "L:QF1", sourceXYZ: "L:QF2", dependsOn: ["QF1", "QF2"] },
      { bracketKey: "L5B", label: "Klasyfikacja 5–8, mecz 2", stage: "CLASSIFICATION", round: 2, sourceABC: "L:QF3", sourceXYZ: "L:QF4", dependsOn: ["QF3", "QF4"] },
      { bracketKey: "P5", label: "Mecz o 5. miejsce", stage: "CLASSIFICATION", round: 3, sourceABC: "W:L5A", sourceXYZ: "W:L5B", dependsOn: ["L5A", "L5B"] },
      { bracketKey: "P7", label: "Mecz o 7. miejsce", stage: "CLASSIFICATION", round: 3, sourceABC: "L:L5A", sourceXYZ: "L:L5B", dependsOn: ["L5A", "L5B"] },
    );
    const thirds = ["A", "B", "C", "D"].filter((code) => (groupSizes[code] ?? 0) >= 3);
    if (thirds.length >= 2) {
      matches.push({
        bracketKey: "P9",
        label: "Mecz o kolejne miejsca",
        stage: "CLASSIFICATION",
        round: 1,
        sourceABC: `${thirds[0]}3`,
        sourceXYZ: `${thirds[1]}3`,
        dependsOn: [],
      });
    }
    if (thirds.length === 4) {
      matches.push({
        bracketKey: "P9B",
        label: "Mecz o kolejne miejsca",
        stage: "CLASSIFICATION",
        round: 1,
        sourceABC: `${thirds[2]}3`,
        sourceXYZ: `${thirds[3]}3`,
        dependsOn: [],
      });
    }
  }

  return matches.filter((match) => {
    if (match.stage !== "CLASSIFICATION" || match.dependsOn.length > 0) return true;
    return pairExists(groupSizes, match.sourceABC, match.sourceXYZ);
  });
}

export type RankingSlot = {
  placeFrom: number;
  placeTo: number;
  teamId: string | null;
  pending: boolean;
  source: string;
};

export type RankedMatch = {
  bracketKey: string;
  done: boolean;
  winnerId: string | null;
  loserId: string | null;
};

export type GroupOrder = {
  code: string;
  teamIds: Array<string | null>;
};

function findMatch(matches: RankedMatch[], key: string): RankedMatch | undefined {
  return matches.find((match) => match.bracketKey === key);
}

function pushHeadToHead(
  slots: RankingSlot[],
  match: RankedMatch | undefined,
  placeFrom: number,
  label: string,
) {
  if (match?.done && match.winnerId && match.loserId) {
    slots.push({ placeFrom, placeTo: placeFrom, teamId: match.winnerId, pending: false, source: `${label}: zwycięzca` });
    slots.push({ placeFrom: placeFrom + 1, placeTo: placeFrom + 1, teamId: match.loserId, pending: false, source: `${label}: przegrany` });
    return;
  }
  slots.push({ placeFrom, placeTo: placeFrom, teamId: null, pending: true, source: label });
  slots.push({ placeFrom: placeFrom + 1, placeTo: placeFrom + 1, teamId: null, pending: true, source: label });
}

function share(slots: RankingSlot[], teamIds: string[], placeFrom: number, source: string) {
  const placeTo = placeFrom + teamIds.length - 1;
  for (const teamId of teamIds) {
    slots.push({
      placeFrom,
      placeTo,
      teamId,
      pending: false,
      source,
    });
  }
}

export function buildRanking(input: {
  groupCount: GroupCount;
  classificationMatches: boolean;
  groups: GroupOrder[];
  matches: RankedMatch[];
}): { slots: RankingSlot[]; complete: boolean } {
  if (input.groupCount === 1) {
    const group = input.groups[0];
    const slots: RankingSlot[] = (group?.teamIds ?? []).map((teamId, index) => ({
      placeFrom: index + 1,
      placeTo: index + 1,
      teamId,
      pending: !teamId,
      source: "Tabela grupy A",
    }));
    return { slots, complete: slots.length > 0 && slots.every((slot) => !slot.pending) };
  }

  const slots: RankingSlot[] = [];
  if (input.groupCount === 2) {
    pushHeadToHead(slots, findMatch(input.matches, "F"), 1, "Finał");
    pushHeadToHead(slots, findMatch(input.matches, "THIRD"), 3, "Mecz o 3. miejsce");
    const maxPlace = Math.max(...input.groups.map((group) => group.teamIds.length), 0);
    for (let place = 3; place <= maxPlace; place += 1) {
      const teams = input.groups
        .map((group) => group.teamIds[place - 1])
        .filter((teamId): teamId is string => Boolean(teamId));
      if (teams.length === 0) continue;
      const placeFrom = place * 2 - 1;
      if (!input.classificationMatches || teams.length < 2) {
        share(slots, teams, placeFrom, input.classificationMatches ? `Miejsce ${place} grupy` : `Miejsca ${placeFrom}–${placeFrom + teams.length - 1}`);
        continue;
      }
      const match = findMatch(input.matches, `P${placeFrom}`);
      if (match?.done && match.winnerId && match.loserId) {
        slots.push({ placeFrom, placeTo: placeFrom, teamId: match.winnerId, pending: false, source: `Mecz o ${placeFrom}. miejsce` });
        slots.push({ placeFrom: placeFrom + 1, placeTo: placeFrom + 1, teamId: match.loserId, pending: false, source: `Mecz o ${placeFrom}. miejsce` });
      } else {
        slots.push({ placeFrom, placeTo: placeFrom, teamId: null, pending: true, source: `Mecz o ${placeFrom}. miejsce` });
        slots.push({ placeFrom: placeFrom + 1, placeTo: placeFrom + 1, teamId: null, pending: true, source: `Mecz o ${placeFrom}. miejsce` });
      }
    }
  } else {
    pushHeadToHead(slots, findMatch(input.matches, "F"), 1, "Finał");
    pushHeadToHead(slots, findMatch(input.matches, "THIRD"), 3, "Mecz o 3. miejsce");
    const quarters = ["QF1", "QF2", "QF3", "QF4"].map((key) => findMatch(input.matches, key));
    const quarterLosers = quarters
      .filter((match): match is RankedMatch => Boolean(match?.done && match.loserId))
      .map((match) => match.loserId as string);
    if (input.classificationMatches) {
      pushHeadToHead(slots, findMatch(input.matches, "P5"), 5, "Mecz o 5. miejsce");
      pushHeadToHead(slots, findMatch(input.matches, "P7"), 7, "Mecz o 7. miejsce");
    } else if (quarters.every((match) => match?.done && match.loserId)) {
      share(slots, quarterLosers, 5, "Miejsca 5–8");
    } else {
      slots.push({ placeFrom: 5, placeTo: 8, teamId: null, pending: true, source: "Przegrani ćwierćfinałów" });
    }
    const thirds = input.groups
      .map((group) => group.teamIds[2])
      .filter((teamId): teamId is string => Boolean(teamId));
    if (thirds.length > 0) {
      const placeFrom = input.classificationMatches ? 9 : 9;
      if (!input.classificationMatches || thirds.length < 2) {
        share(slots, thirds, placeFrom, `Miejsca ${placeFrom}–${placeFrom + thirds.length - 1}`);
      } else {
        const match = findMatch(input.matches, "P9");
        if (match?.done && match.winnerId && match.loserId && thirds.length === 2) {
          pushHeadToHead(slots, match, placeFrom, "Mecz drużyn z 3. miejsc");
        } else if (thirds.length === 2) {
          slots.push({ placeFrom, placeTo: placeFrom, teamId: null, pending: true, source: "Mecz drużyn z 3. miejsc" });
          slots.push({ placeFrom: placeFrom + 1, placeTo: placeFrom + 1, teamId: null, pending: true, source: "Mecz drużyn z 3. miejsc" });
        } else {
          share(slots, thirds, placeFrom, "Drużyny z 3. miejsc");
        }
      }
    }
  }

  const seen = new Set<string>();
  const unique = slots.filter((slot) => {
    if (!slot.teamId) return true;
    if (seen.has(slot.teamId)) return false;
    seen.add(slot.teamId);
    return true;
  });
  return { slots: unique, complete: unique.length > 0 && unique.every((slot) => !slot.pending && slot.teamId) };
}

export function winnerSide(scoreABC: number, scoreXYZ: number): Side | null {
  if (scoreABC === scoreXYZ) return null;
  return scoreABC > scoreXYZ ? "ABC" : "XYZ";
}
