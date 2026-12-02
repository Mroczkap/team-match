export type SlotABC = "A" | "B" | "C";
export type SlotXYZ = "X" | "Y" | "Z";
export type LineupSlot = SlotABC | SlotXYZ;
export type PlayCondition = "always" | "if_neither_reached" | "if_tied";
export type GroupCount = 1 | 2 | 4;
export type SetsFormat = 1 | 3 | 5;
export type TeamMatchLength = 3 | 5 | 7 | 9;
export type Side = "ABC" | "XYZ";

export type RubberTemplate = {
  order: number;
  slotABC: SlotABC;
  slotXYZ: SlotXYZ;
  condition: PlayCondition;
};

export type RulesConfig = {
  groupCount: GroupCount;
  setsFormat: SetsFormat;
  teamMatchLength: TeamMatchLength;
  setTarget: number;
  winBy: number;
  classificationMatches: boolean;
  slotMinutes: number;
  playersPerTeam: number;
  publishPlayerNames: boolean;
  enterSetPoints: boolean;
  rubberSequence: RubberTemplate[];
  pointsForWin: number;
  pointsForLoss: number;
  pointsForWalkoverWin: number;
  pointsForWalkoverLoss: number;
  dayStart: string;
  stageBreakMinutes: number;
};

export const ABC_SLOTS: SlotABC[] = ["A", "B", "C"];
export const XYZ_SLOTS: SlotXYZ[] = ["X", "Y", "Z"];
export const LINEUP_SLOTS: LineupSlot[] = ["A", "B", "C", "X", "Y", "Z"];

const SETS_TO_WIN: Record<SetsFormat, number> = { 1: 1, 3: 2, 5: 3 };
const RUBBERS_TO_WIN: Record<TeamMatchLength, number> = { 3: 2, 5: 3, 7: 4, 9: 5 };

export function setsToWin(format: SetsFormat): number {
  return SETS_TO_WIN[format];
}

export function maxSets(format: SetsFormat): number {
  return format;
}

export function rubbersToWin(length: TeamMatchLength): number {
  return RUBBERS_TO_WIN[length];
}

export function groupCodes(count: GroupCount): string[] {
  if (count === 1) return ["A"];
  if (count === 2) return ["A", "B"];
  return ["A", "B", "C", "D"];
}

export function defaultSequence(length: TeamMatchLength): RubberTemplate[] {
  const sequences: Record<TeamMatchLength, RubberTemplate[]> = {
    3: [
      { order: 1, slotABC: "A", slotXYZ: "X", condition: "always" },
      { order: 2, slotABC: "B", slotXYZ: "Y", condition: "always" },
      { order: 3, slotABC: "C", slotXYZ: "Z", condition: "if_tied" },
    ],
    5: [
      { order: 1, slotABC: "A", slotXYZ: "X", condition: "always" },
      { order: 2, slotABC: "B", slotXYZ: "Y", condition: "always" },
      { order: 3, slotABC: "C", slotXYZ: "Z", condition: "always" },
      { order: 4, slotABC: "A", slotXYZ: "Y", condition: "if_neither_reached" },
      { order: 5, slotABC: "B", slotXYZ: "X", condition: "if_tied" },
    ],
    7: [
      { order: 1, slotABC: "A", slotXYZ: "X", condition: "always" },
      { order: 2, slotABC: "B", slotXYZ: "Y", condition: "always" },
      { order: 3, slotABC: "C", slotXYZ: "Z", condition: "always" },
      { order: 4, slotABC: "A", slotXYZ: "Y", condition: "if_neither_reached" },
      { order: 5, slotABC: "B", slotXYZ: "X", condition: "if_neither_reached" },
      { order: 6, slotABC: "C", slotXYZ: "Y", condition: "if_neither_reached" },
      { order: 7, slotABC: "A", slotXYZ: "Z", condition: "if_tied" },
    ],
    9: [
      { order: 1, slotABC: "A", slotXYZ: "X", condition: "always" },
      { order: 2, slotABC: "B", slotXYZ: "Y", condition: "always" },
      { order: 3, slotABC: "C", slotXYZ: "Z", condition: "always" },
      { order: 4, slotABC: "A", slotXYZ: "Y", condition: "if_neither_reached" },
      { order: 5, slotABC: "B", slotXYZ: "Z", condition: "if_neither_reached" },
      { order: 6, slotABC: "C", slotXYZ: "X", condition: "if_neither_reached" },
      { order: 7, slotABC: "A", slotXYZ: "Z", condition: "if_neither_reached" },
      { order: 8, slotABC: "B", slotXYZ: "X", condition: "if_neither_reached" },
      { order: 9, slotABC: "C", slotXYZ: "Y", condition: "if_tied" },
    ],
  };
  return sequences[length].map((row) => ({ ...row }));
}

export function defaultRules(): RulesConfig {
  return {
    groupCount: 2,
    setsFormat: 3,
    teamMatchLength: 5,
    setTarget: 11,
    winBy: 2,
    classificationMatches: true,
    slotMinutes: 35,
    playersPerTeam: 3,
    publishPlayerNames: true,
    enterSetPoints: true,
    rubberSequence: defaultSequence(5),
    pointsForWin: 2,
    pointsForLoss: 1,
    pointsForWalkoverWin: 2,
    pointsForWalkoverLoss: 0,
    dayStart: "09:00",
    stageBreakMinutes: 15,
  };
}

export function shouldPlayRubber(
  condition: PlayCondition,
  scoreABC: number,
  scoreXYZ: number,
  target: number,
): boolean {
  if (scoreABC >= target || scoreXYZ >= target) return false;
  if (condition === "always" || condition === "if_neither_reached") return true;
  return scoreABC === scoreXYZ && scoreABC === target - 1;
}

/** Markers so the winning set is the last one. 3:2 becomes 1:0, 0:1, 1:0, 0:1, 1:0. */
export function setMarkers(setsABC: number, setsXYZ: number): Array<[number, number]> {
  const abcWins = setsABC > setsXYZ;
  const winnerLeft = Math.max(setsABC, setsXYZ) - 1;
  const loserLeft = Math.min(setsABC, setsXYZ);
  const marks: Array<[number, number]> = [];
  let winner = winnerLeft;
  let loser = loserLeft;
  while (winner > 0 || loser > 0) {
    if (winner > 0) {
      marks.push(abcWins ? [1, 0] : [0, 1]);
      winner -= 1;
    }
    if (loser > 0) {
      marks.push(abcWins ? [0, 1] : [1, 0]);
      loser -= 1;
    }
  }
  marks.push(abcWins ? [1, 0] : [0, 1]);
  return marks;
}

export function rubberSetsError(setsABC: number, setsXYZ: number, setsToWin: number): string | null {
  if (!Number.isInteger(setsABC) || !Number.isInteger(setsXYZ) || setsABC < 0 || setsXYZ < 0) {
    return "Wynik setów musi być liczbą całkowitą nieujemną";
  }
  const winner = Math.max(setsABC, setsXYZ);
  const loser = Math.min(setsABC, setsXYZ);
  if (setsABC === setsXYZ || winner !== setsToWin || loser >= setsToWin) {
    return `Gra do ${setsToWin} wygranych setów. Jedna strona musi mieć ${setsToWin}, druga mniej — na przykład ${setsToWin}:${Math.max(0, setsToWin - 1)}.`;
  }
  return null;
}

export function sequenceCanDecide(sequence: RubberTemplate[], target: number): boolean {
  let score = 0;
  for (const rubber of [...sequence].sort((a, b) => a.order - b.order)) {
    if (!shouldPlayRubber(rubber.condition, score, 0, target)) continue;
    score += 1;
    if (score >= target) return true;
  }
  return false;
}

export function conditionLabel(condition: PlayCondition): string {
  if (condition === "always") return "zawsze";
  if (condition === "if_neither_reached") return "dopóki żadna drużyna nie wygrała meczu";
  return "tylko przy remisie na punkty meczowe";
}

/**
 * Set kończy się przy co najmniej `target` punktach i przewadze `winBy`,
 * dokładnie w pierwszym momencie, w którym warunek jest spełniony.
 * 11:9, 12:10 i 25:23 są poprawne. 11:10, 12:9 i 15:12 nie.
 */
export function setScoreError(
  pointsABC: number,
  pointsXYZ: number,
  target = 11,
  winBy = 2,
): string | null {
  if (!Number.isInteger(pointsABC) || !Number.isInteger(pointsXYZ)) {
    return "Punkty seta muszą być liczbami całkowitymi";
  }
  if (pointsABC < 0 || pointsXYZ < 0) {
    return "Punkty seta nie mogą być ujemne";
  }
  if (pointsABC === pointsXYZ) {
    return "Set nie może zakończyć się remisem";
  }
  const hi = Math.max(pointsABC, pointsXYZ);
  const lo = Math.min(pointsABC, pointsXYZ);
  if (hi < target) {
    return `Zwycięzca seta musi mieć co najmniej ${target} punktów`;
  }
  if (hi - lo < winBy) {
    return `Do zakończenia seta potrzebna jest przewaga ${winBy} punktów`;
  }
  if (lo < target - 1) {
    if (hi !== target) {
      return `Przy wyniku poniżej ${target - 1} set kończy się dokładnie na ${target}`;
    }
    return null;
  }
  if (hi !== lo + winBy) {
    return "Po stanie deblowym set kończy się dokładnie przy przewadze dwóch punktów";
  }
  return null;
}

export function isValidSetScore(
  pointsABC: number,
  pointsXYZ: number,
  target = 11,
  winBy = 2,
): boolean {
  return setScoreError(pointsABC, pointsXYZ, target, winBy) === null;
}

export function currentServer(pointsABC: number, pointsXYZ: number, first: Side): Side {
  const total = pointsABC + pointsXYZ;
  const deuce = pointsABC >= 10 && pointsXYZ >= 10;
  const switches = deuce ? 10 + (total - 20) : Math.floor(total / 2);
  const other: Side = first === "ABC" ? "XYZ" : "ABC";
  return switches % 2 === 0 ? first : other;
}

export function decidingSetNumber(format: SetsFormat): number {
  return maxSets(format);
}

const GROUP_COUNTS = new Set<number>([1, 2, 4]);
const SETS_FORMATS = new Set<number>([1, 3, 5]);
const MATCH_LENGTHS = new Set<number>([3, 5, 7, 9]);
const CONDITIONS = new Set<PlayCondition>(["always", "if_neither_reached", "if_tied"]);

export function normalizeRules(input: RulesConfig): RulesConfig {
  if (!GROUP_COUNTS.has(input.groupCount)) {
    throw new Error("Liczba grup musi wynosić 1, 2 albo 4");
  }
  if (!SETS_FORMATS.has(input.setsFormat)) {
    throw new Error("Format setów musi być best of 1, 3 albo 5");
  }
  if (!MATCH_LENGTHS.has(input.teamMatchLength)) {
    throw new Error("Liczba gier w meczu drużynowym musi wynosić 3, 5, 7 albo 9");
  }
  if (!Number.isInteger(input.playersPerTeam) || input.playersPerTeam < 3 || input.playersPerTeam > 12) {
    throw new Error("Kadra drużyny musi liczyć od 3 do 12 zawodników");
  }
  if (!Number.isInteger(input.slotMinutes) || input.slotMinutes < 10 || input.slotMinutes > 180) {
    throw new Error("Długość slotu musi wynosić od 10 do 180 minut");
  }
  if (!/^\d{2}:\d{2}$/.test(input.dayStart)) {
    throw new Error("Godzina rozpoczęcia musi mieć format GG:MM");
  }
  if (!Number.isInteger(input.stageBreakMinutes) || input.stageBreakMinutes < 0 || input.stageBreakMinutes > 180) {
    throw new Error("Przerwa między fazami musi wynosić od 0 do 180 minut");
  }
  if (input.setTarget !== 11 || input.winBy !== 2) {
    throw new Error("Ta wersja rozgrywa sety do 11 punktów z przewagą 2");
  }
  const sequence = [...input.rubberSequence].sort((a, b) => a.order - b.order);
  if (sequence.length !== input.teamMatchLength) {
    throw new Error("Kolejność gier musi mieć tyle pozycji, ile wynosi długość meczu");
  }
  sequence.forEach((rubber, index) => {
    if (rubber.order !== index + 1) throw new Error("Numeracja gier musi być ciągła od 1");
    if (!ABC_SLOTS.includes(rubber.slotABC) || !XYZ_SLOTS.includes(rubber.slotXYZ)) {
      throw new Error("Pozycje gry muszą należeć do A–C oraz X–Z");
    }
    if (!CONDITIONS.has(rubber.condition)) throw new Error("Nieznany warunek rozegrania gry");
  });
  const target = rubbersToWin(input.teamMatchLength);
  if (!sequenceCanDecide(sequence, target)) {
    throw new Error("Ta kolejność gier nie pozwala żadnej drużynie wygrać meczu");
  }
  return {
    ...input,
    rubberSequence: sequence.map((rubber) => ({ ...rubber })),
    pointsForWin: 2,
    pointsForLoss: 1,
    pointsForWalkoverWin: 2,
    pointsForWalkoverLoss: 0,
    enterSetPoints: input.enterSetPoints !== false,
  };
}
