import {
  shouldPlayRubber,
  setScoreError,
  type PlayCondition,
  type Side,
  type SlotABC,
  type SlotXYZ,
} from "./rules.js";

export type SetDraft = {
  number: number;
  pointsABC: number | null;
  pointsXYZ: number | null;
};

export type RubberDraft = {
  order: number;
  slotABC: SlotABC;
  slotXYZ: SlotXYZ;
  condition: PlayCondition;
  sets: SetDraft[];
};

export type ProjectedSet = SetDraft & {
  status: "PENDING" | "COMPLETED" | "NOT_REQUIRED";
};

export type ProjectedRubber = {
  order: number;
  slotABC: SlotABC;
  slotXYZ: SlotXYZ;
  condition: PlayCondition;
  status: "PENDING" | "IN_PROGRESS" | "COMPLETED" | "NOT_REQUIRED";
  setsABC: number;
  setsXYZ: number;
  winnerSide: Side | null;
  sets: ProjectedSet[];
};

export type ProjectedMatch = {
  rubbers: ProjectedRubber[];
  scoreABC: number;
  scoreXYZ: number;
  winnerSide: Side | null;
  status: "PENDING" | "IN_PROGRESS" | "COMPLETED";
};

export function projectMatch(
  rubbers: RubberDraft[],
  options: { setsToWin: number; rubbersToWin: number; setTarget?: number; winBy?: number; setsOnly?: boolean },
): ProjectedMatch {
  const setTarget = options.setTarget ?? 11;
  const winBy = options.winBy ?? 2;
  let scoreABC = 0;
  let scoreXYZ = 0;
  let blocked = false;
  const projected: ProjectedRubber[] = [];

  for (const rubber of [...rubbers].sort((left, right) => left.order - right.order)) {
    const play = !blocked && shouldPlayRubber(rubber.condition, scoreABC, scoreXYZ, options.rubbersToWin);
    if (!play) {
      const status = blocked ? "PENDING" : "NOT_REQUIRED";
      projected.push({
        order: rubber.order,
        slotABC: rubber.slotABC,
        slotXYZ: rubber.slotXYZ,
        condition: rubber.condition,
        status,
        setsABC: 0,
        setsXYZ: 0,
        winnerSide: null,
        sets: rubber.sets
          .slice()
          .sort((left, right) => left.number - right.number)
          .map((set) => presentSet(set, status)),
      });
      continue;
    }

    let setsABC = 0;
    let setsXYZ = 0;
    let rubberBlocked = false;
    const sets: ProjectedSet[] = [];
    for (const set of [...rubber.sets].sort((left, right) => left.number - right.number)) {
      const alreadyWon = setsABC >= options.setsToWin || setsXYZ >= options.setsToWin;
      if (alreadyWon || rubberBlocked) {
        sets.push(presentSet(set, alreadyWon && !rubberBlocked ? "NOT_REQUIRED" : "PENDING"));
        continue;
      }
      if (set.pointsABC == null || set.pointsXYZ == null) {
        sets.push(presentSet(set, "PENDING"));
        rubberBlocked = true;
        continue;
      }
      if (options.setsOnly) {
        const marker = (set.pointsABC === 1 && set.pointsXYZ === 0) || (set.pointsABC === 0 && set.pointsXYZ === 1);
        if (!marker) throw new Error("Wynik setów jest niekompletny");
      } else {
        const error = setScoreError(set.pointsABC, set.pointsXYZ, setTarget, winBy);
        if (error) throw new Error(error);
      }
      if (set.pointsABC > set.pointsXYZ) setsABC += 1;
      else setsXYZ += 1;
      sets.push({ ...set, status: "COMPLETED" });
    }

    const rubberWon = setsABC >= options.setsToWin || setsXYZ >= options.setsToWin;
    const started = sets.some((set) => set.status === "COMPLETED");
    const winnerSide: Side | null = rubberWon ? (setsABC > setsXYZ ? "ABC" : "XYZ") : null;
    if (winnerSide === "ABC") scoreABC += 1;
    if (winnerSide === "XYZ") scoreXYZ += 1;
    if (!rubberWon) blocked = true;
    projected.push({
      order: rubber.order,
      slotABC: rubber.slotABC,
      slotXYZ: rubber.slotXYZ,
      condition: rubber.condition,
      status: rubberWon ? "COMPLETED" : started ? "IN_PROGRESS" : "PENDING",
      setsABC,
      setsXYZ,
      winnerSide,
      sets,
    });
  }

  const winnerSide: Side | null =
    scoreABC >= options.rubbersToWin ? "ABC" : scoreXYZ >= options.rubbersToWin ? "XYZ" : null;
  const started = projected.some((rubber) => rubber.status === "COMPLETED" || rubber.status === "IN_PROGRESS");
  return {
    rubbers: projected,
    scoreABC,
    scoreXYZ,
    winnerSide,
    status: winnerSide ? "COMPLETED" : started ? "IN_PROGRESS" : "PENDING",
  };
}

function presentSet(set: SetDraft, status: ProjectedSet["status"]): ProjectedSet {
  if (status === "COMPLETED") return { ...set, status };
  return { number: set.number, pointsABC: null, pointsXYZ: null, status };
}

export type ScoreConflict = {
  rubberOrder: number;
  setNumber: number;
  pointsABC: number;
  pointsXYZ: number;
};

export function conflictsFromProjection(before: RubberDraft[], after: ProjectedMatch): ScoreConflict[] {
  const conflicts: ScoreConflict[] = [];
  for (const rubber of after.rubbers) {
    const previous = before.find((item) => item.order === rubber.order);
    for (const set of rubber.sets) {
      const previousSet = previous?.sets.find((item) => item.number === set.number);
      if (previousSet && previousSet.pointsABC != null && previousSet.pointsXYZ != null && set.status !== "COMPLETED") {
        conflicts.push({
          rubberOrder: rubber.order,
          setNumber: set.number,
          pointsABC: previousSet.pointsABC,
          pointsXYZ: previousSet.pointsXYZ,
        });
      }
    }
  }
  return conflicts;
}
