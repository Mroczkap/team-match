import { describe, expect, it } from "vitest";
import { allPairs, roundRobin } from "../../src/domain/roundRobin.js";
import { isValidSetScore, rubberSetsError, setMarkers, setScoreError } from "../../src/domain/rules.js";
import { projectMatch, type RubberDraft } from "../../src/domain/projectMatch.js";
import { computeStandings, type FinishedMatch } from "../../src/domain/standings.js";
import { bracketDefinitions, buildRanking } from "../../src/domain/bracket.js";
import { defaultSequence } from "../../src/domain/rules.js";

const points = { pointsForWin: 2, pointsForLoss: 1, pointsForWalkoverWin: 2, pointsForWalkoverLoss: 0 };

function pairSet(pairs: [number, number][]) {
  return pairs.map(([left, right]) => [Math.min(left, right), Math.max(left, right)].join("-")).sort();
}

describe("sety", () => {
  it("T07 przyjmuje 11:9, 12:10 i 25:23", () => {
    expect(isValidSetScore(11, 9)).toBe(true);
    expect(isValidSetScore(11, 0)).toBe(true);
    expect(isValidSetScore(12, 10)).toBe(true);
    expect(isValidSetScore(25, 23)).toBe(true);
  });

  it("T08 odrzuca 11:10, 12:9 oraz punkty ujemne i ułamkowe", () => {
    expect(setScoreError(11, 10)).toBeTruthy();
    expect(setScoreError(12, 9)).toBeTruthy();
    expect(setScoreError(15, 12)).toBeTruthy();
    expect(setScoreError(-1, 11)).toBeTruthy();
    expect(setScoreError(11.5, 9)).toBeTruthy();
  });

  it("wynik setów przyjmuje 3:2 przy grze do trzech i odrzuca remis oraz wynik ponad format", () => {
    expect(rubberSetsError(3, 2, 3)).toBeNull();
    expect(rubberSetsError(3, 0, 3)).toBeNull();
    expect(rubberSetsError(3, 2, 2)).toBeTruthy();
    expect(rubberSetsError(2, 2, 3)).toBeTruthy();
    expect(rubberSetsError(4, 1, 3)).toBeTruthy();
    expect(setMarkers(3, 2).map((pair) => pair.join(":")).join(" ")).toBe("1:0 0:1 1:0 0:1 1:0");
  });
});

describe("terminarz kołowy", () => {
  it("dla pięciu drużyn pokrywa wzorzec i każdą parę raz", () => {
    const rounds = roundRobin(5);
    expect(rounds.map((round) => pairSet(round.matches))).toEqual([
      pairSet([[2, 5], [3, 4]]),
      pairSet([[1, 5], [2, 3]]),
      pairSet([[1, 4], [3, 5]]),
      pairSet([[1, 3], [2, 4]]),
      pairSet([[1, 2], [4, 5]]),
    ]);
    expect(rounds.map((round) => round.bye)).toEqual([1, 4, 2, 5, 3]);
    const pairs = allPairs(5);
    expect(new Set(pairSet(pairs)).size).toBe(10);
  });
});

function played(abc: string, xyz: string, scoreABC: number, scoreXYZ: number, setsABC = scoreABC * 2, setsXYZ = scoreXYZ * 2, pointsABC = setsABC * 11, pointsXYZ = setsXYZ * 11, walkover = false): FinishedMatch {
  return { teamABCId: abc, teamXYZId: xyz, scoreABC, scoreXYZ, setsABC, setsXYZ, pointsABC, pointsXYZ, walkover };
}

describe("tabele", () => {
  it("T12 daje 2 punkty za zwycięstwo i 1 za porażkę", () => {
    const table = computeStandings(["A", "B"], [played("A", "B", 3, 1)], points);
    const a = table.rows.find((row) => row.teamId === "A");
    const b = table.rows.find((row) => row.teamId === "B");
    expect(a?.classificationPoints).toBe(2);
    expect(b?.classificationPoints).toBe(1);
  });

  it("T13 walkower liczy pojedynki, ale nie fikcyjne sety", () => {
    const table = computeStandings(["A", "B"], [played("A", "B", 0, 3, 0, 0, 0, 0, true)], points);
    const a = table.rows.find((row) => row.teamId === "A");
    const b = table.rows.find((row) => row.teamId === "B");
    expect(a?.classificationPoints).toBe(0);
    expect(b?.classificationPoints).toBe(2);
    expect(a?.rubbersFor).toBe(0);
    expect(b?.rubbersFor).toBe(3);
    expect(a?.setsFor).toBe(0);
    expect(a?.pointsFor).toBe(0);
    expect(a?.walkovers).toBe(1);
  });

  it("T14 dwie drużyny z równą liczbą punktów rozstrzyga mecz bezpośredni", () => {
    const matches = [
      played("A", "B", 3, 0),
      played("A", "C", 3, 0),
      played("B", "D", 3, 0),
      played("C", "B", 3, 0),
    ];
    const table = computeStandings(["A", "B", "C", "D"], matches, points);
    expect(table.rows.find((row) => row.teamId === "A")?.placeFrom).toBe(1);
    expect(table.rows.find((row) => row.teamId === "B")?.placeFrom).toBe(2);
    expect(table.fullyDecided).toBe(true);
  });

  it("T15 cykl trzech drużyn rozstrzyga stosunek, a podgrupę liczy od nowa", () => {
    const cycle = [
      played("A", "B", 3, 0, 6, 0, 66, 0),
      played("B", "C", 3, 1, 6, 2, 70, 40),
      played("C", "A", 3, 2, 6, 4, 80, 60),
    ];
    const ordered = computeStandings(["A", "B", "C"], cycle, points);
    expect(ordered.rows.map((row) => row.teamId)).toEqual(["A", "C", "B"]);
    expect(ordered.log.some((line) => line.includes("Ponowne liczenie") || line.includes("Stosunek"))).toBe(true);

    const subgroup = [
      played("A", "B", 3, 1, 6, 2, 60, 40),
      played("B", "C", 3, 1, 6, 3, 60, 45),
      played("C", "A", 3, 1, 7, 2, 70, 50),
    ];
    const again = computeStandings(["A", "B", "C"], subgroup, points);
    expect(again.rows.map((row) => row.teamId)).toEqual(["C", "A", "B"]);
    expect(again.log.some((line) => line.includes("Ponowne liczenie"))).toBe(true);
  });

  it("T16 pełny remis wymaga decyzji sędziego", () => {
    const matches = [
      played("A", "B", 3, 0, 6, 0, 66, 0),
      played("B", "C", 3, 0, 6, 0, 66, 0),
      played("C", "A", 3, 0, 6, 0, 66, 0),
    ];
    const table = computeStandings(["A", "B", "C"], matches, points);
    expect(table.fullyDecided).toBe(false);
    const decided = computeStandings(["A", "B", "C"], matches, points, [{ teamIds: ["A", "B", "C"], orderedTeamIds: ["B", "C", "A"], reason: "losowanie" }]);
    expect(decided.rows.map((row) => row.teamId)).toEqual(["B", "C", "A"]);
    expect(decided.fullyDecided).toBe(true);
  });
});

describe("drabinka", () => {
  it("T17 i T26 buduje półfinały oraz miejsca wspólne bez meczów 5–10", () => {
    const full = bracketDefinitions(2, { A: 5, B: 5 }, true).map((match) => match.bracketKey);
    expect(full).toEqual(["SF1", "SF2", "F", "THIRD", "P5", "P7", "P9"]);
    const compact = bracketDefinitions(2, { A: 5, B: 5 }, false).map((match) => match.bracketKey);
    expect(compact).toEqual(["SF1", "SF2", "F", "THIRD"]);
    const ranking = buildRanking({
      groupCount: 2,
      classificationMatches: false,
      groups: [
        { code: "A", teamIds: ["A1", "A2", "A3", "A4", "A5"] },
        { code: "B", teamIds: ["B1", "B2", "B3", "B4", "B5"] },
      ],
      matches: [
        { bracketKey: "F", done: true, winnerId: "A1", loserId: "B1" },
        { bracketKey: "THIRD", done: true, winnerId: "A2", loserId: "B2" },
      ],
    });
    const shared = ranking.slots.filter((slot) => slot.placeFrom === 5);
    expect(shared.map((slot) => slot.teamId).sort()).toEqual(["A3", "B3"]);
    expect(shared.every((slot) => slot.placeTo === 6)).toBe(true);
  });
});

describe("mecz ABC–XYZ", () => {
  const sequence = defaultSequence(5);

  function rubbers(results: Array<Array<[number, number] | null>>): RubberDraft[] {
    return sequence.map((template, index) => ({
      order: template.order,
      slotABC: template.slotABC,
      slotXYZ: template.slotXYZ,
      condition: template.condition,
      sets: [1, 2, 3].map((number) => {
        const score = results[index]?.[number - 1];
        return { number, pointsABC: score ? score[0] : null, pointsXYZ: score ? score[1] : null };
      }),
    }));
  }

  it("T04 trzy pierwsze wygrane dają 3:0 i wyłączają gry 4 i 5", () => {
    const projected = projectMatch(rubbers([[[11, 8], [11, 9]], [[11, 4], [11, 6]], [[11, 7], [9, 11], [11, 5]]]), { setsToWin: 2, rubbersToWin: 3 });
    expect(projected.scoreABC).toBe(3);
    expect(projected.scoreXYZ).toBe(0);
    expect(projected.rubbers[3].status).toBe("NOT_REQUIRED");
    expect(projected.rubbers[4].status).toBe("NOT_REQUIRED");
  });

  it("przykład protokołu daje 3:1, sety 6:3 i małe punkty 92:72", () => {
    const projected = projectMatch(
      rubbers([
        [[11, 8], [11, 9]],
        [[9, 11], [8, 11]],
        [[11, 7], [9, 11], [11, 5]],
        [[11, 4], [11, 6]],
      ]),
      { setsToWin: 2, rubbersToWin: 3 },
    );
    expect([projected.scoreABC, projected.scoreXYZ]).toEqual([3, 1]);
    expect(projected.rubbers[4].status).toBe("NOT_REQUIRED");
    const sets = projected.rubbers.flatMap((rubber) => rubber.sets).filter((set) => set.status === "COMPLETED");
    const pointsABC = sets.reduce((sum, set) => sum + (set.pointsABC ?? 0), 0);
    const pointsXYZ = sets.reduce((sum, set) => sum + (set.pointsXYZ ?? 0), 0);
    const setsABC = projected.rubbers.reduce((sum, rubber) => sum + rubber.setsABC, 0);
    const setsXYZ = projected.rubbers.reduce((sum, rubber) => sum + rubber.setsXYZ, 0);
    expect([setsABC, setsXYZ, pointsABC, pointsXYZ]).toEqual([6, 3, 92, 72]);
  });

  it("T09 nie pozwala liczyć trzeciego seta po 2:0", () => {
    const projected = projectMatch(rubbers([[[11, 0], [11, 0], [11, 0]]]), { setsToWin: 2, rubbersToWin: 3 });
    expect(projected.rubbers[0].sets[2].status).toBe("NOT_REQUIRED");
    expect(projected.rubbers[0].setsABC).toBe(2);
  });

  it("tryb samych setów liczy 3:2 z markerów i nie wymaga wyniku do 11", () => {
    const template = defaultSequence(5)[0];
    const markers = setMarkers(3, 2);
    const projected = projectMatch(
      [{
        order: template.order,
        slotABC: template.slotABC,
        slotXYZ: template.slotXYZ,
        condition: template.condition,
        sets: markers.map((pair, index) => ({ number: index + 1, pointsABC: pair[0], pointsXYZ: pair[1] })),
      }],
      { setsToWin: 3, rubbersToWin: 3, setsOnly: true },
    );
    expect([projected.rubbers[0].setsABC, projected.rubbers[0].setsXYZ]).toEqual([3, 2]);
    expect(projected.rubbers[0].status).toBe("COMPLETED");
    expect(projected.scoreABC).toBe(1);
  });
});

