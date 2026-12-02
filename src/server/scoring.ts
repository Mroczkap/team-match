import { conflictsFromProjection, projectMatch, type RubberDraft } from "../domain/projectMatch.js";
import { bracketDefinitions, buildRanking, parseSource } from "../domain/bracket.js";
import { LINEUP_SLOTS, rubberSetsError, rubbersToWin, setMarkers, setsToWin, setScoreError, type LineupSlot, type RulesConfig, type Side } from "../domain/rules.js";
import { computeStandings } from "../domain/standings.js";
import { assertCanScore, assertRole, type Actor } from "./auth.js";
import { all, get, nowIso, run, withTx, type DB } from "./db.js";
import { AppError } from "./errors.js";
import {
  assertVersion,
  categoryMatches,
  clearMatchPlay,
  finishedGroupMatches,
  groupTeamIds,
  hasScore,
  id,
  insertSkeleton,
  isFinished,
  isLockedMatch,
  loserOf,
  matchById,
  mustTournament,
  nextMatchNumber,
  resolutionsOf,
  rubbersOf,
  rulesOf,
  setsOf,
  teamNames,
  writeAudit,
  type PlayerRow,
  type RubberRow,
  type SetRow,
} from "./model.js";
type SaveSetInput = {
  rubberId: string;
  setNumber: number;
  pointsABC: number;
  pointsXYZ: number;
  expectedVersion: number;
  reason?: string | null;
  confirmCancelDependents?: boolean;
  controlledMatchIds?: string[];
};

function drafts(rubbers: RubberRow[], sets: SetRow[]): RubberDraft[] {
  return rubbers.map((rubber) => ({
    order: rubber.sort_order,
    slotABC: rubber.slot_abc,
    slotXYZ: rubber.slot_xyz,
    condition: rubber.play_condition,
    sets: sets
      .filter((set) => set.rubber_id === rubber.id)
      .map((set) => ({ number: set.set_number, pointsABC: set.points_abc, pointsXYZ: set.points_xyz })),
  }));
}

function options(rules: RulesConfig) {
  return {
    setsToWin: setsToWin(rules.setsFormat),
    rubbersToWin: rubbersToWin(rules.teamMatchLength),
    setsOnly: rules.enterSetPoints === false,
  };
}

async function lineupCount(db: DB, matchId: string): Promise<number> {
  const row = await get<{ count: number }>(db, "SELECT COUNT(*) AS count FROM lineups WHERE match_id = ?", matchId);
  return row?.count ?? 0;
}

async function assertLineupReady(db: DB, matchId: string): Promise<void> {
  if (await lineupCount(db, matchId) !== LINEUP_SLOTS.length) {
    throw new AppError(422, "LINEUP", "Przed wynikiem przypisz trzech różnych zawodników po obu stronach");
  }
}

async function persistProjection(db: DB, rubbers: RubberRow[], projected: ReturnType<typeof projectMatch>): Promise<void> {
  for (const rubber of projected.rubbers) {
    const row = rubbers.find((item) => item.sort_order === rubber.order);
    if (!row) continue;
    await run(
      db,
      "UPDATE rubbers SET status = ?, sets_abc = ?, sets_xyz = ?, winner_side = ? WHERE id = ?",
      rubber.status,
      rubber.setsABC,
      rubber.setsXYZ,
      rubber.winnerSide,
      row.id,
    );
    for (const set of rubber.sets) {
      await run(
        db,
        "UPDATE sets SET points_abc = ?, points_xyz = ?, status = ? WHERE rubber_id = ? AND set_number = ?",
        set.pointsABC,
        set.pointsXYZ,
        set.status,
        row.id,
        set.number,
      );
    }
  }
}

async function playersByTeam(db: DB, teamId: string): Promise<PlayerRow[]> {
  return await all<PlayerRow>(db, "SELECT * FROM players WHERE team_id = ? ORDER BY sort_order, last_name", teamId);
}

export async function saveLineup(
  db: DB,
  actor: Actor | null,
  matchId: string,
  slots: Partial<Record<LineupSlot, string>>,
  expectedVersion: number,
  reason?: string | null,
): Promise<void> {
  if (!actor) throw new AppError(403, "FORBIDDEN", "Wymagane logowanie");
  await withTx(db, async () => {
    const match = await matchById(db, matchId);
    assertVersion(match, expectedVersion);
    assertCanScore(actor, match.referee_id);
    if (!match.team_abc_id || !match.team_xyz_id) throw new AppError(422, "LINEUP", "Mecz nie ma jeszcze obu drużyn");
    const scored = await hasScore(db, match.id);
    const started = match.status === "IN_PROGRESS" || match.status === "COMPLETED" || match.status === "WALKOVER";
    if (scored || match.status === "COMPLETED" || match.status === "WALKOVER") {
      throw new AppError(422, "LINEUP_LOCKED", "Skład jest zablokowany, bo mecz ma już wynik");
    }
    if (started && actor.role === "REFEREE") {
      throw new AppError(403, "FORBIDDEN", "Po rozpoczęciu skład koryguje sędzia główny");
    }
    if (started && !reason?.trim()) {
      throw new AppError(422, "VALIDATION", "Korekta składu wymaga uzasadnienia");
    }
    const accepted = new Map<LineupSlot, PlayerRow>();
    const seen = new Set<string>();
    for (const slot of LINEUP_SLOTS) {
      const playerId = slots[slot];
      if (!playerId) throw new AppError(422, "VALIDATION", `Wskaż zawodnika na pozycji ${slot}`);
      const player = await get<PlayerRow>(db, "SELECT * FROM players WHERE id = ?", playerId);
      if (!player || player.eligible !== 1) throw new AppError(422, "VALIDATION", `Zawodnik na pozycji ${slot} jest niedostępny`);
      const expectedTeam = slot === "A" || slot === "B" || slot === "C" ? match.team_abc_id : match.team_xyz_id;
      if (player.team_id !== expectedTeam) {
        throw new AppError(422, "VALIDATION", "Zawodnik musi pochodzić z drużyny tej strony meczu");
      }
      if (seen.has(player.id)) throw new AppError(422, "VALIDATION", "Ten sam zawodnik nie może zagrać na dwóch pozycjach");
      seen.add(player.id);
      accepted.set(slot, player);
    }
    await run(db, "DELETE FROM lineups WHERE match_id = ?", match.id);
    for (const slot of LINEUP_SLOTS) {
      await run(db, "INSERT INTO lineups (match_id, slot, player_id) VALUES (?, ?, ?)", match.id, slot, accepted.get(slot)!.id);
    }
    const status = match.status === "IN_PROGRESS" ? "IN_PROGRESS" : "READY";
    await run(db, "UPDATE matches SET status = ?, version = version + 1 WHERE id = ?", status, match.id);
    await writeAudit(db, actor, { entityType: "match", entityId: match.id, action: "SAVE_LINEUP", after: slots, reason });
  });
}

export async function swapSides(db: DB, actor: Actor | null, matchId: string, expectedVersion: number): Promise<void> {
  assertRole(actor, ["ADMIN", "HEAD_REFEREE", "REFEREE"]);
  await withTx(db, async () => {
    const match = await matchById(db, matchId);
    assertVersion(match, expectedVersion);
    assertCanScore(actor, match.referee_id);
    if (await isLockedMatch(db, match) || match.status === "READY") {
      if (await hasScore(db, match.id) || match.status === "IN_PROGRESS" || isFinished(match)) {
        throw new AppError(422, "LOCKED", "Stron nie można zamienić po rozpoczęciu meczu");
      }
    }
    if (await hasScore(db, match.id) || match.status === "IN_PROGRESS" || isFinished(match)) {
      throw new AppError(422, "LOCKED", "Stron nie można zamienić po rozpoczęciu meczu");
    }
    const lineups = await all<{ slot: string; player_id: string }>(db, "SELECT slot, player_id FROM lineups WHERE match_id = ?", match.id);
    const swapped: Record<string, string> = { A: "X", B: "Y", C: "Z", X: "A", Y: "B", Z: "C" };
    await run(db, "DELETE FROM lineups WHERE match_id = ?", match.id);
    for (const row of lineups) {
      await run(db, "INSERT INTO lineups (match_id, slot, player_id) VALUES (?, ?, ?)", match.id, swapped[row.slot], row.player_id);
    }
    await run(
      db,
      "UPDATE matches SET team_abc_id = ?, team_xyz_id = ?, version = version + 1 WHERE id = ?",
      match.team_xyz_id,
      match.team_abc_id,
      match.id,
    );
    await writeAudit(db, actor, { entityType: "match", entityId: match.id, action: "SWAP_SIDES" });
  });
}

async function fillOpenLineup(db: DB, actor: Actor, match: Awaited<ReturnType<typeof matchById>>): Promise<void> {
  const count = await lineupCount(db, match.id);
  if (count === LINEUP_SLOTS.length) return;
  if (count > 0) throw new AppError(422, "LINEUP", "Przed startem dokończ skład — brakuje zawodników");
  if (!match.team_abc_id || !match.team_xyz_id) throw new AppError(422, "LINEUP", "Mecz nie ma jeszcze obu drużyn");
  const abc = (await all<PlayerRow>(
    db,
    "SELECT * FROM players WHERE team_id = ? AND eligible = 1 ORDER BY sort_order, last_name, first_name",
    match.team_abc_id,
  )).slice(0, 3);
  const xyz = (await all<PlayerRow>(
    db,
    "SELECT * FROM players WHERE team_id = ? AND eligible = 1 ORDER BY sort_order, last_name, first_name",
    match.team_xyz_id,
  )).slice(0, 3);
  if (abc.length < 3 || xyz.length < 3) {
    throw new AppError(422, "LINEUP", "W drużynie brakuje trzech uprawnionych zawodników");
  }
  const assigned: Record<LineupSlot, string> = {
    A: abc[0].id,
    B: abc[1].id,
    C: abc[2].id,
    X: xyz[0].id,
    Y: xyz[1].id,
    Z: xyz[2].id,
  };
  for (const slot of LINEUP_SLOTS) {
    await run(db, "INSERT INTO lineups (match_id, slot, player_id) VALUES (?, ?, ?)", match.id, slot, assigned[slot]);
  }
  await writeAudit(db, actor, { entityType: "match", entityId: match.id, action: "SAVE_LINEUP", after: assigned });
}

export async function startMatch(db: DB, actor: Actor | null, matchId: string, expectedVersion: number, tableId: string): Promise<void> {
  if (!tableId) throw new AppError(422, "VALIDATION", "Wybierz stół");
  await withTx(db, async () => {
    const match = await matchById(db, matchId);
    assertVersion(match, expectedVersion);
    if (!actor) throw new AppError(403, "FORBIDDEN", "Wymagane logowanie");
    assertCanScore(actor, match.referee_id);
    await fillOpenLineup(db, actor, match);
    await assertLineupReady(db, match.id);
    if (isFinished(match)) throw new AppError(422, "STATE", "Mecz jest już zakończony");
    if (match.status === "IN_PROGRESS") throw new AppError(422, "STATE", "Mecz już trwa");
    if (!await get(db, "SELECT id FROM court_tables WHERE id = ? AND active = 1", tableId)) {
      throw new AppError(422, "VALIDATION", "Wybierz czynny stół");
    }
    const busyTable = await get(
      db,
      "SELECT id FROM matches WHERE table_id = ? AND status = 'IN_PROGRESS' AND id <> ? LIMIT 1",
      tableId,
      match.id,
    );
    if (busyTable) throw new AppError(409, "COLLISION", "Ten stół jest jeszcze zajęty innym meczem");
    const live = await all<{ team_abc_id: string | null; team_xyz_id: string | null }>(
      db,
      "SELECT team_abc_id, team_xyz_id FROM matches WHERE status = 'IN_PROGRESS' AND id <> ?",
      match.id,
    );
    const playing = new Set(live.flatMap((row) => [row.team_abc_id, row.team_xyz_id]).filter((teamId): teamId is string => Boolean(teamId)));
    if ((match.team_abc_id && playing.has(match.team_abc_id)) || (match.team_xyz_id && playing.has(match.team_xyz_id))) {
      throw new AppError(409, "COLLISION", "Jedna z drużyn gra już na innym stole");
    }
    await run(
      db,
      "UPDATE matches SET table_id = ?, status = 'IN_PROGRESS', started_at = COALESCE(started_at, ?), version = version + 1 WHERE id = ?",
      tableId,
      nowIso(),
      match.id,
    );
    await run(
      db,
      `UPDATE rubbers SET status = 'IN_PROGRESS'
       WHERE match_id = ? AND status = 'PENDING'
         AND sort_order = (SELECT MIN(sort_order) FROM rubbers WHERE match_id = ? AND status = 'PENDING')`,
      match.id,
      match.id,
    );
    await refreshProgress(db);
    await writeAudit(db, actor, { entityType: "match", entityId: match.id, action: "START_MATCH" });
  });
}

export async function saveSet(db: DB, actor: Actor | null, input: SaveSetInput) {
  if (!actor) throw new AppError(403, "FORBIDDEN", "Wymagane logowanie");
  if (typeof input.pointsABC !== "number" || typeof input.pointsXYZ !== "number") {
    throw new AppError(422, "VALIDATION", "Podaj wynik punktowy obu stron");
  }
  return await withTx(db, async () => {
    const rubber = await get<RubberRow>(db, "SELECT * FROM rubbers WHERE id = ?", input.rubberId);
    if (!rubber) throw new AppError(404, "NOT_FOUND", "Nie znaleziono pojedynku");
    const match = await matchById(db, rubber.match_id);
    assertVersion(match, input.expectedVersion);
    assertCanScore(actor, match.referee_id);
    if (match.status === "WALKOVER" || match.status === "CANCELLED" || match.decision_type === "BYE") {
      throw new AppError(422, "STATE", "Do tego meczu nie można dopisać seta");
    }
    if (!match.team_abc_id || !match.team_xyz_id) throw new AppError(422, "STATE", "Mecz nie ma jeszcze obu drużyn");
    await assertLineupReady(db, match.id);
    const rules = rulesOf(await mustTournament(db));
    if (rules.enterSetPoints === false) {
      throw new AppError(422, "SETS_ONLY", "W tym turnieju podaje się wynik setów, bez punktów");
    }
    const scoreError = setScoreError(input.pointsABC, input.pointsXYZ, rules.setTarget, rules.winBy);
    if (scoreError) throw new AppError(422, "VALIDATION", scoreError);

    const rubbers = await rubbersOf(db, match.id);
    const beforeSets = await setsOf(db, match.id);
    const before = drafts(rubbers, beforeSets);
    const current = projectMatch(before, options(rules));
    for (const earlier of current.rubbers) {
      if (earlier.order >= rubber.sort_order) break;
      if (earlier.status !== "COMPLETED" && earlier.status !== "NOT_REQUIRED") {
        throw new AppError(422, "SEQUENCE", `Najpierw zakończ pojedynek ${earlier.order}`);
      }
    }
    const currentRubber = current.rubbers.find((item) => item.order === rubber.sort_order);
    if (!currentRubber || currentRubber.status === "NOT_REQUIRED") {
      throw new AppError(422, "NOT_REQUIRED", "Ten pojedynek nie jest rozgrywany");
    }
    const currentSet = currentRubber.sets.find((set) => set.number === input.setNumber);
    if (!currentSet || currentSet.status === "NOT_REQUIRED") {
      throw new AppError(422, "NOT_REQUIRED", "Ten set nie jest rozgrywany");
    }
    if (currentSet.status === "PENDING") {
      const firstOpen = currentRubber.sets.find((set) => set.status === "PENDING");
      if (firstOpen && firstOpen.number !== input.setNumber) {
        throw new AppError(422, "SEQUENCE", "Sety w pojedynku zapisuje się po kolei");
      }
    }
    const previous = beforeSets.find((set) => set.rubber_id === rubber.id && set.set_number === input.setNumber);
    const changing = previous?.points_abc != null && (previous.points_abc !== input.pointsABC || previous.points_xyz !== input.pointsXYZ);
    if (changing && actor.role === "REFEREE") {
      throw new AppError(403, "FORBIDDEN", "Korektę wyniku zapisuje sędzia główny");
    }
    if ((changing || (input.controlledMatchIds?.length ?? 0) > 0) && !input.reason?.trim()) {
      throw new AppError(422, "VALIDATION", "Korekta wymaga uzasadnienia");
    }
    if ((input.controlledMatchIds?.length ?? 0) > 0) assertRole(actor, ["ADMIN", "HEAD_REFEREE"]);

    const draft = before.map((item) => ({
      ...item,
      sets: item.sets.map((set) => ({ ...set })),
    }));
    const edited = draft.find((item) => item.order === rubber.sort_order)?.sets.find((set) => set.number === input.setNumber);
    if (!edited) throw new AppError(422, "VALIDATION", "Nieprawidłowy numer seta");
    edited.pointsABC = input.pointsABC;
    edited.pointsXYZ = input.pointsXYZ;
    let projected = projectMatch(draft, options(rules));
    const saved = projected.rubbers.find((item) => item.order === rubber.sort_order)?.sets.find((set) => set.number === input.setNumber);
    if (!saved || saved.status === "NOT_REQUIRED") {
      throw new AppError(422, "NOT_REQUIRED", "Ten set nie jest rozgrywany");
    }
    const conflicts = conflictsFromProjection(before, projected);
    if (conflicts.length > 0 && !input.confirmCancelDependents) {
      throw new AppError(409, "DEPENDENT_RESULTS", "Zmiana unieważnia późniejsze wyniki. Potwierdź ich anulowanie.", { conflicts });
    }
    if (conflicts.length > 0) {
      for (const conflict of conflicts) {
        const set = draft.find((item) => item.order === conflict.rubberOrder)?.sets.find((item) => item.number === conflict.setNumber);
        if (set) {
          set.pointsABC = null;
          set.pointsXYZ = null;
        }
      }
      projected = projectMatch(draft, options(rules));
    }
    await persistProjection(db, rubbers, projected);
    const winnerId = projected.winnerSide === "ABC" ? match.team_abc_id : projected.winnerSide === "XYZ" ? match.team_xyz_id : null;
    const status = projected.winnerSide ? "COMPLETED" : projected.status === "IN_PROGRESS" ? "IN_PROGRESS" : await lineupCount(db, match.id) === 6 ? "READY" : "SCHEDULED";
    const stamp = nowIso();
    await run(
      db,
      `UPDATE matches SET status = ?, score_abc = ?, score_xyz = ?, winner_team_id = ?, decision_type = ?,
        started_at = CASE WHEN ? THEN COALESCE(started_at, ?) ELSE started_at END,
        finished_at = ?, version = version + 1 WHERE id = ?`,
      status,
      projected.status === "PENDING" ? null : projected.scoreABC,
      projected.status === "PENDING" ? null : projected.scoreXYZ,
      winnerId,
      projected.winnerSide ? "PLAYED" : null,
      status === "IN_PROGRESS" || status === "COMPLETED" ? 1 : 0,
      stamp,
      status === "COMPLETED" ? stamp : null,
      match.id,
    );
    await writeAudit(db, actor, {
      entityType: "set",
      entityId: input.rubberId,
      action: changing ? "CORRECT_SET" : "SAVE_SET",
      after: { setNumber: input.setNumber, pointsABC: input.pointsABC, pointsXYZ: input.pointsXYZ, score: [projected.scoreABC, projected.scoreXYZ] },
      reason: input.reason,
    });
    await syncBracket(db, actor, match.category_id, input.controlledMatchIds ?? [], input.reason ?? null);
    await refreshProgress(db);
    const updated = await matchById(db, match.id);
    return { matchId: match.id, version: updated.version, scoreABC: projected.scoreABC, scoreXYZ: projected.scoreXYZ, status: updated.status };
  });
}

export async function saveRubberSets(
  db: DB,
  actor: Actor | null,
  input: {
    rubberId: string;
    setsABC: number;
    setsXYZ: number;
    expectedVersion: number;
    reason?: string | null;
    confirmCancelDependents?: boolean;
    controlledMatchIds?: string[];
  },
) {
  if (!actor) throw new AppError(403, "FORBIDDEN", "Wymagane logowanie");
  if (typeof input.setsABC !== "number" || typeof input.setsXYZ !== "number") {
    throw new AppError(422, "VALIDATION", "Podaj wynik setów obu stron");
  }
  return await withTx(db, async () => {
    const rubber = await get<RubberRow>(db, "SELECT * FROM rubbers WHERE id = ?", input.rubberId);
    if (!rubber) throw new AppError(404, "NOT_FOUND", "Nie znaleziono pojedynku");
    const match = await matchById(db, rubber.match_id);
    assertVersion(match, input.expectedVersion);
    assertCanScore(actor, match.referee_id);
    if (match.status === "WALKOVER" || match.status === "CANCELLED" || match.decision_type === "BYE") {
      throw new AppError(422, "STATE", "Do tego meczu nie można dopisać wyniku");
    }
    if (!match.team_abc_id || !match.team_xyz_id) throw new AppError(422, "STATE", "Mecz nie ma jeszcze obu drużyn");
    await assertLineupReady(db, match.id);
    const rules = rulesOf(await mustTournament(db));
    if (rules.enterSetPoints !== false) {
      throw new AppError(422, "POINTS_MODE", "W tym turnieju wpisuje się punkty każdego seta");
    }
    const scoreError = rubberSetsError(input.setsABC, input.setsXYZ, setsToWin(rules.setsFormat));
    if (scoreError) throw new AppError(422, "VALIDATION", scoreError);

    const rubbers = await rubbersOf(db, match.id);
    const beforeSets = await setsOf(db, match.id);
    const before = drafts(rubbers, beforeSets);
    const current = projectMatch(before, options(rules));
    for (const earlier of current.rubbers) {
      if (earlier.order >= rubber.sort_order) break;
      if (earlier.status !== "COMPLETED" && earlier.status !== "NOT_REQUIRED") {
        throw new AppError(422, "SEQUENCE", `Najpierw zakończ pojedynek ${earlier.order}`);
      }
    }
    const currentRubber = current.rubbers.find((item) => item.order === rubber.sort_order);
    if (!currentRubber || currentRubber.status === "NOT_REQUIRED") {
      throw new AppError(422, "NOT_REQUIRED", "Ten pojedynek nie jest rozgrywany");
    }
    const changing = currentRubber.status === "COMPLETED" && (currentRubber.setsABC !== input.setsABC || currentRubber.setsXYZ !== input.setsXYZ);
    if (changing && actor.role === "REFEREE") {
      throw new AppError(403, "FORBIDDEN", "Korektę wyniku zapisuje sędzia główny");
    }
    if ((changing || (input.controlledMatchIds?.length ?? 0) > 0) && !input.reason?.trim()) {
      throw new AppError(422, "VALIDATION", "Korekta wymaga uzasadnienia");
    }
    if ((input.controlledMatchIds?.length ?? 0) > 0) assertRole(actor, ["ADMIN", "HEAD_REFEREE"]);

    const draft = before.map((item) => ({ ...item, sets: item.sets.map((set) => ({ ...set })) }));
    const edited = draft.find((item) => item.order === rubber.sort_order);
    if (!edited) throw new AppError(422, "VALIDATION", "Nieprawidłowy pojedynek");
    const markers = setMarkers(input.setsABC, input.setsXYZ);
    edited.sets = [...edited.sets].sort((left, right) => left.number - right.number).map((set, index) => {
      const marker = markers[index];
      if (!marker) return { ...set, pointsABC: null, pointsXYZ: null };
      return { ...set, pointsABC: marker[0], pointsXYZ: marker[1] };
    });
    let projected = projectMatch(draft, options(rules));
    const conflicts = conflictsFromProjection(before, projected).filter((conflict) => conflict.rubberOrder !== rubber.sort_order);
    if (conflicts.length > 0 && !input.confirmCancelDependents) {
      throw new AppError(409, "DEPENDENT_RESULTS", "Zmiana unieważnia późniejsze wyniki. Potwierdź ich anulowanie.", { conflicts });
    }
    if (conflicts.length > 0) {
      for (const conflict of conflicts) {
        const set = draft.find((item) => item.order === conflict.rubberOrder)?.sets.find((item) => item.number === conflict.setNumber);
        if (set && conflict.rubberOrder !== rubber.sort_order) {
          set.pointsABC = null;
          set.pointsXYZ = null;
        }
      }
      projected = projectMatch(draft, options(rules));
    }
    await persistProjection(db, rubbers, projected);
    const winnerId = projected.winnerSide === "ABC" ? match.team_abc_id : projected.winnerSide === "XYZ" ? match.team_xyz_id : null;
    const status = projected.winnerSide ? "COMPLETED" : projected.status === "IN_PROGRESS" ? "IN_PROGRESS" : await lineupCount(db, match.id) === 6 ? "READY" : "SCHEDULED";
    const stamp = nowIso();
    await run(
      db,
      `UPDATE matches SET status = ?, score_abc = ?, score_xyz = ?, winner_team_id = ?, decision_type = ?,
        started_at = CASE WHEN ? THEN COALESCE(started_at, ?) ELSE started_at END,
        finished_at = ?, version = version + 1 WHERE id = ?`,
      status,
      projected.status === "PENDING" ? null : projected.scoreABC,
      projected.status === "PENDING" ? null : projected.scoreXYZ,
      winnerId,
      projected.winnerSide ? "PLAYED" : null,
      status === "IN_PROGRESS" || status === "COMPLETED" ? 1 : 0,
      stamp,
      status === "COMPLETED" ? stamp : null,
      match.id,
    );
    await writeAudit(db, actor, {
      entityType: "rubber",
      entityId: input.rubberId,
      action: changing ? "CORRECT_RUBBER" : "SAVE_RUBBER",
      after: { setsABC: input.setsABC, setsXYZ: input.setsXYZ, score: [projected.scoreABC, projected.scoreXYZ] },
      reason: input.reason,
    });
    await syncBracket(db, actor, match.category_id, input.controlledMatchIds ?? [], input.reason ?? null);
    await refreshProgress(db);
    const updated = await matchById(db, match.id);
    return { matchId: match.id, version: updated.version, scoreABC: projected.scoreABC, scoreXYZ: projected.scoreXYZ, status: updated.status };
  });
}

export async function declareWalkover(
  db: DB,
  actor: Actor | null,
  input: { matchId: string; losingSide: Side; reason: string; expectedVersion: number; acknowledgePartial?: boolean },
) {
  assertRole(actor, ["ADMIN", "HEAD_REFEREE"]);
  if (input.losingSide !== "ABC" && input.losingSide !== "XYZ") {
    throw new AppError(422, "VALIDATION", "Wskaż stronę przegrywającą walkowerem");
  }
  if (!input.reason?.trim()) throw new AppError(422, "VALIDATION", "Walkower wymaga powodu");
  return await withTx(db, async () => {
    const match = await matchById(db, input.matchId);
    assertVersion(match, input.expectedVersion);
    if (!match.team_abc_id || !match.team_xyz_id) throw new AppError(422, "STATE", "Mecz nie ma jeszcze obu drużyn");
    if (isFinished(match) && match.status !== "IN_PROGRESS") {
      throw new AppError(422, "STATE", "Ten mecz jest już rozstrzygnięty");
    }
    const partial = await hasScore(db, match.id);
    if (partial && !input.acknowledgePartial) {
      throw new AppError(422, "PARTIAL", "Mecz jest rozegrany częściowo. Sędzia główny musi potwierdzić przerwanie.");
    }
    const rules = rulesOf(await mustTournament(db));
    const target = rubbersToWin(rules.teamMatchLength);
    const scoreABC = input.losingSide === "ABC" ? 0 : target;
    const scoreXYZ = input.losingSide === "XYZ" ? 0 : target;
    const winnerId = input.losingSide === "ABC" ? match.team_xyz_id : match.team_abc_id;
    if (!partial) {
      for (const rubber of await rubbersOf(db, match.id)) {
        await run(db, "UPDATE rubbers SET status = 'NOT_REQUIRED', sets_abc = 0, sets_xyz = 0, winner_side = NULL WHERE id = ?", rubber.id);
        await run(db, "UPDATE sets SET points_abc = NULL, points_xyz = NULL, status = 'NOT_REQUIRED' WHERE rubber_id = ?", rubber.id);
      }
    } else {
      for (const rubber of await rubbersOf(db, match.id)) {
        if (rubber.status === "COMPLETED") continue;
        await run(db, "UPDATE rubbers SET status = 'NOT_REQUIRED', winner_side = NULL WHERE id = ?", rubber.id);
        await run(
          db,
          "UPDATE sets SET status = 'NOT_REQUIRED' WHERE rubber_id = ? AND points_abc IS NULL",
          rubber.id,
        );
      }
    }
    await run(
      db,
      `UPDATE matches SET status = 'WALKOVER', score_abc = ?, score_xyz = ?, winner_team_id = ?, decision_type = 'WALKOVER',
        losing_side = ?, walkover_reason = ?, finished_at = ?, version = version + 1 WHERE id = ?`,
      scoreABC,
      scoreXYZ,
      winnerId,
      input.losingSide,
      input.reason.trim(),
      nowIso(),
      match.id,
    );
    await writeAudit(db, actor, { entityType: "match", entityId: match.id, action: "WALKOVER", after: { losingSide: input.losingSide, scoreABC, scoreXYZ }, reason: input.reason });
    await syncBracket(db, actor, match.category_id, [], input.reason);
    await refreshProgress(db);
    return { scoreABC, scoreXYZ, winnerId };
  });
}

export async function standingsForGroup(db: DB, groupId: string) {
  const tournament = await mustTournament(db);
  const rules = rulesOf(tournament);
  const teamIds = await groupTeamIds(db, groupId);
  const names = await teamNames(db);
  const unfinished = await get<{ count: number }>(
    db,
    "SELECT COUNT(*) AS count FROM matches WHERE group_id = ? AND status NOT IN ('COMPLETED', 'WALKOVER', 'CANCELLED')",
    groupId,
  );
  const open = (unfinished?.count ?? 0) > 0;
  const result = computeStandings(teamIds, await finishedGroupMatches(db, groupId), rules, await resolutionsOf(db, groupId), open);
  return {
    provisional: open,
    needsReferee: !open && !result.fullyDecided,
    fullyDecided: result.fullyDecided,
    log: result.log,
    advanceCount: rules.groupCount === 1 ? 0 : 2,
    rows: result.rows.map((row) => ({
      ...row,
      teamName: names.get(row.teamId)?.name ?? row.teamId,
      schoolName: names.get(row.teamId)?.school ?? "",
      advances: rules.groupCount > 1 && row.placeTo <= 2 && row.decided,
    })),
  };
}

export async function resolveTie(
  db: DB,
  actor: Actor | null,
  groupId: string,
  orderedTeamIds: string[],
  reason: string,
): Promise<void> {
  assertRole(actor, ["ADMIN", "HEAD_REFEREE"]);
  if (!reason?.trim() || reason.trim().length < 3) throw new AppError(422, "VALIDATION", "Podaj uzasadnienie decyzji");
  await withTx(db, async () => {
    const view = await standingsForGroup(db, groupId);
    if (view.provisional) throw new AppError(422, "STATE", "Najpierw zakończ wszystkie mecze grupy");
    const band = view.rows.filter((row) => !row.decided);
    const uniqueBands = new Map<string, string[]>();
    for (const row of band) {
      const key = `${row.placeFrom}-${row.placeTo}`;
      uniqueBands.set(key, [...(uniqueBands.get(key) ?? []), row.teamId]);
    }
    const target = [...uniqueBands.values()].find((teamIds) => [...teamIds].sort().join() === [...orderedTeamIds].sort().join());
    if (!target) throw new AppError(422, "STATE", "Ta grupa nie ma takiego nierozstrzygniętego remisu");
    await run(db, "DELETE FROM ranking_resolutions WHERE group_id = ? AND affected_team_ids = ?", groupId, JSON.stringify([...target].sort()));
    await run(
      db,
      `INSERT INTO ranking_resolutions (id, group_id, affected_team_ids, ordered_team_ids, method, reason, decided_by, decided_at)
       VALUES (?, ?, ?, ?, 'REFEREE', ?, ?, ?)`,
      id(),
      groupId,
      JSON.stringify([...target].sort()),
      JSON.stringify(orderedTeamIds),
      reason.trim(),
      actor.id,
      nowIso(),
    );
    await writeAudit(db, actor, { entityType: "group", entityId: groupId, action: "RESOLVE_TIE", after: orderedTeamIds, reason });
  });
}

async function orderOfFinalizedGroup(db: DB, groupId: string): Promise<string[]> {
  const view = await standingsForGroup(db, groupId);
  if (view.provisional || !view.fullyDecided || view.needsReferee) {
    throw new AppError(409, "STANDINGS_UNRESOLVED", "Klasyfikacja grupy nie jest jednoznaczna", { groupId });
  }
  return view.rows.map((row) => row.teamId);
}

export async function syncBracket(
  db: DB,
  actor: Actor | null,
  categoryId: string,
  controlledMatchIds: string[],
  reason: string | null,
): Promise<void> {
  const groups = await all<{ id: string; code: string; status: string }>(
    db,
    "SELECT id, code, status FROM event_groups WHERE category_id = ? ORDER BY code",
    categoryId,
  );
  if (groups.length === 0 || groups.some((group) => group.status !== "FINALIZED")) return;
  const orders = new Map<string, string[]>();
  for (const group of groups) orders.set(group.code, await orderOfFinalizedGroup(db, group.id));
  const matches = (await categoryMatches(db, categoryId)).filter((match) => match.stage !== "GROUP");
  const byKey = new Map(matches.map((match) => [match.bracket_key ?? "", match]));
  const resolve = (source: string): { state: "team"; teamId: string } | { state: "missing" } | { state: "pending" } => {
    const parsed = parseSource(source);
    if (parsed.type === "place") {
      const teamId = orders.get(parsed.group)?.[parsed.place - 1];
      return teamId ? { state: "team", teamId } : { state: "missing" };
    }
    const feeder = byKey.get(parsed.key);
    if (!feeder || !isFinished(feeder)) return { state: "pending" };
    const teamId = parsed.type === "winner" ? feeder.winner_team_id : loserOf(feeder);
    return teamId ? { state: "team", teamId } : { state: "missing" };
  };

  for (const original of matches) {
    const match = byKey.get(original.bracket_key ?? "") ?? original;
    if (!match.source_abc || !match.source_xyz) continue;
    const abc = resolve(match.source_abc);
    const xyz = resolve(match.source_xyz);
    const nextAbc = abc.state === "team" ? abc.teamId : null;
    const nextXyz = xyz.state === "team" ? xyz.teamId : null;
    const bye = (abc.state === "missing" && xyz.state === "team") || (xyz.state === "missing" && abc.state === "team");
    const changed = nextAbc !== match.team_abc_id || nextXyz !== match.team_xyz_id;
    if (!changed && !(bye && match.decision_type !== "BYE")) continue;
    if (changed && await isLockedMatch(db, match)) {
      if (!controlledMatchIds.includes(match.id)) {
        throw new AppError(409, "BRACKET_LOCKED", "Zmiana wpływa na rozpoczęty mecz drabinki i wymaga kontrolowanej korekty sędziego głównego.", {
          matches: [{ id: match.id, label: match.label, status: match.status, bracketKey: match.bracket_key }],
        });
      }
      if (!reason?.trim()) throw new AppError(422, "VALIDATION", "Kontrolowana korekta wymaga uzasadnienia");
      await clearMatchPlay(db, match.id);
      await writeAudit(db, actor, { entityType: "match", entityId: match.id, action: "BRACKET_CORRECTION", reason });
    } else if (changed) {
      await run(db, "DELETE FROM lineups WHERE match_id = ?", match.id);
    }
    const winnerId = bye ? nextAbc ?? nextXyz : null;
    if (bye && winnerId && !await isLockedMatch(db, match)) {
      for (const rubber of await rubbersOf(db, match.id)) {
        await run(db, "UPDATE rubbers SET status = 'NOT_REQUIRED', sets_abc = 0, sets_xyz = 0, winner_side = NULL WHERE id = ?", rubber.id);
        await run(db, "UPDATE sets SET points_abc = NULL, points_xyz = NULL, status = 'NOT_REQUIRED' WHERE rubber_id = ?", rubber.id);
      }
      await run(
        db,
        `UPDATE matches SET team_abc_id = ?, team_xyz_id = ?, status = 'COMPLETED', decision_type = 'BYE', winner_team_id = ?,
          score_abc = NULL, score_xyz = NULL, finished_at = ?, version = version + 1 WHERE id = ?`,
        nextAbc,
        nextXyz,
        winnerId,
        nowIso(),
        match.id,
      );
      match.team_abc_id = nextAbc;
      match.team_xyz_id = nextXyz;
      match.winner_team_id = winnerId;
      match.status = "COMPLETED";
      match.decision_type = "BYE";
      continue;
    }
    const status = nextAbc && nextXyz ? "SCHEDULED" : "PENDING_PARTICIPANTS";
    await run(
      db,
      `UPDATE matches SET team_abc_id = ?, team_xyz_id = ?, status = ?, winner_team_id = NULL, score_abc = NULL, score_xyz = NULL,
        decision_type = NULL, finished_at = NULL, started_at = NULL, version = version + 1 WHERE id = ?`,
      nextAbc,
      nextXyz,
      status,
      match.id,
    );
    match.team_abc_id = nextAbc;
    match.team_xyz_id = nextXyz;
    match.winner_team_id = null;
    match.status = status;
    match.decision_type = null;
  }
}

export async function finalizeGroup(db: DB, actor: Actor | null, groupId: string): Promise<void> {
  assertRole(actor, ["ADMIN", "HEAD_REFEREE"]);
  await withTx(db, async () => {
    const group = await get<{ id: string; category_id: string; status: string }>(db, "SELECT * FROM event_groups WHERE id = ?", groupId);
    if (!group) throw new AppError(404, "NOT_FOUND", "Nie znaleziono grupy");
    const open = await get<{ count: number }>(
      db,
      "SELECT COUNT(*) AS count FROM matches WHERE group_id = ? AND status NOT IN ('COMPLETED', 'WALKOVER')",
      groupId,
    );
    if ((open?.count ?? 0) > 0) throw new AppError(422, "STATE", "Najpierw zakończ wszystkie mecze grupy");
    const view = await standingsForGroup(db, groupId);
    if (!view.fullyDecided || view.needsReferee) {
      throw new AppError(422, "TIE", "Przed zatwierdzeniem sędzia główny musi rozstrzygnąć remis");
    }
    await run(db, "UPDATE event_groups SET status = 'FINALIZED' WHERE id = ?", groupId);
    const categoryGroups = await all<{ id: string; status: string }>(
      db,
      "SELECT id, status FROM event_groups WHERE category_id = ?",
      group.category_id,
    );
    if (categoryGroups.every((item) => item.status === "FINALIZED" || item.id === groupId)) {
      await generateBracket(db, group.category_id);
      await syncBracket(db, actor, group.category_id, [], null);
    }
    await refreshProgress(db);
    await writeAudit(db, actor, { entityType: "group", entityId: groupId, action: "FINALIZE_GROUP" });
  });
}

export async function generateBracket(db: DB, categoryId: string): Promise<void> {
  const tournament = await mustTournament(db);
  const rules = rulesOf(tournament);
  const groups = await all<{ id: string; code: string }>(db, "SELECT id, code FROM event_groups WHERE category_id = ?", categoryId);
  const sizes: Record<string, number> = {};
  for (const group of groups) sizes[group.code] = (await groupTeamIds(db, group.id)).length;
  for (const definition of bracketDefinitions(rules.groupCount, sizes, rules.classificationMatches)) {
    const matchId = `k:${categoryId}:${definition.bracketKey}`;
    if (await get(db, "SELECT id FROM matches WHERE id = ?", matchId)) continue;
    await insertSkeleton(db, rules, {
      id: matchId,
      tournamentId: tournament.id,
      categoryId,
      number: await nextMatchNumber(db, tournament.id),
      stage: definition.stage,
      round: definition.round,
      bracketKey: definition.bracketKey,
      label: definition.label,
      sourceAbc: definition.sourceABC,
      sourceXyz: definition.sourceXYZ,
      dependsOn: definition.dependsOn,
      status: "PENDING_PARTICIPANTS",
    });
  }
}

export async function categoryRanking(db: DB, categoryId: string) {
  const rules = rulesOf(await mustTournament(db));
  const names = await teamNames(db);
  const groups = await all<{ id: string; code: string; status: string }>(
    db,
    "SELECT id, code, status FROM event_groups WHERE category_id = ? ORDER BY code",
    categoryId,
  );
  const matches = (await categoryMatches(db, categoryId)).filter((match) => match.stage !== "GROUP");
  const groupRows: Array<{ code: string; teamIds: string[] }> = [];
  for (const group of groups) {
    groupRows.push({ code: group.code, teamIds: (await standingsForGroup(db, group.id)).rows.map((row) => row.teamId) });
  }
  const ranking = buildRanking({
    groupCount: rules.groupCount,
    classificationMatches: rules.classificationMatches,
    groups: groupRows,
    matches: matches.map((match) => ({
      bracketKey: match.bracket_key ?? "",
      done: isFinished(match),
      winnerId: match.winner_team_id,
      loserId: loserOf(match),
    })),
  });
  const groupsFinalized = groups.length > 0 && groups.every((group) => group.status === "FINALIZED");
  return {
    complete: groupsFinalized && ranking.complete && (rules.groupCount === 1 || matches.length > 0),
    slots: ranking.slots.map((slot) => ({
      ...slot,
      teamName: slot.teamId ? (names.get(slot.teamId)?.name ?? null) : null,
      schoolName: slot.teamId ? (names.get(slot.teamId)?.school ?? null) : null,
    })),
  };
}

export async function refreshProgress(db: DB): Promise<void> {
  const tournament = await mustTournament(db);
  const categories = await all<{ id: string; status: string }>(db, "SELECT id, status FROM categories WHERE tournament_id = ?", tournament.id);
  for (const category of categories) {
    if (category.status === "DRAFT") continue;
    const complete = (await categoryRanking(db, category.id)).complete;
    if (complete && category.status !== "FINALIZED") {
      await run(db, "UPDATE categories SET status = 'FINALIZED' WHERE id = ?", category.id);
    } else if (!complete && category.status === "FINALIZED") {
      await run(db, "UPDATE categories SET status = 'ACTIVE' WHERE id = ?", category.id);
    }
  }
  const fresh = await all<{ status: string }>(db, "SELECT status FROM categories WHERE tournament_id = ?", tournament.id);
  const started = await get(
    db,
    "SELECT id FROM matches WHERE tournament_id = ? AND status IN ('IN_PROGRESS', 'COMPLETED', 'WALKOVER') LIMIT 1",
    tournament.id,
  );
  if (fresh.length > 0 && fresh.every((category) => category.status === "FINALIZED")) {
    await run(db, "UPDATE tournaments SET status = 'COMPLETED', updated_at = ? WHERE id = ?", nowIso(), tournament.id);
  } else if (tournament.status === "COMPLETED" || (tournament.status === "DRAW_CONFIRMED" && started)) {
    await run(db, "UPDATE tournaments SET status = 'IN_PROGRESS', updated_at = ? WHERE id = ?", nowIso(), tournament.id);
  }
}

export { playersByTeam };
