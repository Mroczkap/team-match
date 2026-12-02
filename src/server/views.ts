import { maxSets, rubbersToWin, setsToWin, type LineupSlot } from "../domain/rules.js";
import type { Actor } from "./auth.js";
import { all, get, type DB } from "./db.js";
import { AppError } from "./errors.js";
import {
  hasScore,
  isFinished,
  mustTournament,
  publicTournament,
  rulesOf,
  teamNames,
  type MatchRow,
} from "./model.js";
import { categoryRanking, playersByTeam, standingsForGroup } from "./scoring.js";

type SummaryRow = MatchRow & {
  category_name: string;
  group_code: string | null;
  abc_name: string | null;
  xyz_name: string | null;
  table_name: string | null;
  referee_name: string | null;
};

const MATCH_SELECT = `
  SELECT m.*, c.name AS category_name, g.code AS group_code,
    ta.display_name AS abc_name, tx.display_name AS xyz_name,
    ct.name AS table_name, u.display_name AS referee_name
  FROM matches m
  JOIN categories c ON c.id = m.category_id
  LEFT JOIN event_groups g ON g.id = m.group_id
  LEFT JOIN teams ta ON ta.id = m.team_abc_id
  LEFT JOIN teams tx ON tx.id = m.team_xyz_id
  LEFT JOIN court_tables ct ON ct.id = m.table_id
  LEFT JOIN users u ON u.id = m.referee_id
`;

function summarize(row: SummaryRow) {
  return {
    id: row.id,
    number: row.match_number,
    stage: row.stage,
    round: row.round_number,
    bracketKey: row.bracket_key,
    label: row.label,
    status: row.status,
    version: row.version,
    categoryId: row.category_id,
    categoryName: row.category_name,
    groupId: row.group_id,
    groupCode: row.group_code,
    teamABC: row.team_abc_id ? { id: row.team_abc_id, name: row.abc_name } : null,
    teamXYZ: row.team_xyz_id ? { id: row.team_xyz_id, name: row.xyz_name } : null,
    scoreABC: row.score_abc,
    scoreXYZ: row.score_xyz,
    winnerTeamId: row.winner_team_id,
    decisionType: row.decision_type,
    tableId: row.table_id,
    tableName: row.table_name,
    refereeId: row.referee_id,
    refereeName: row.referee_name,
    scheduledAt: row.scheduled_at,
    plannedDuration: row.planned_duration,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    sourceABC: row.source_abc,
    sourceXYZ: row.source_xyz,
    delayed: false,
  };
}

type CourtPlayer = { slot: string; firstName: string; lastName: string };

async function attachCourtPlayers<T extends { id: string; status: string; teamABC: { id: string } | null; teamXYZ: { id: string } | null }>(db: DB, matches: T[]) {
  const lineupRows = await all<{ match_id: string; slot: string; first_name: string; last_name: string }>(
    db,
    `SELECT l.match_id, l.slot, p.first_name, p.last_name
     FROM lineups l JOIN players p ON p.id = l.player_id`,
  );
  const squadRows = await all<{ team_id: string; first_name: string; last_name: string }>(
    db,
    "SELECT team_id, first_name, last_name FROM players WHERE eligible = 1 ORDER BY sort_order, last_name, first_name",
  );
  const rubberRows = await all<{ match_id: string; slot_abc: string; slot_xyz: string; status: string; sort_order: number }>(
    db,
    "SELECT match_id, slot_abc, slot_xyz, status, sort_order FROM rubbers WHERE status IN ('IN_PROGRESS', 'PENDING') ORDER BY sort_order",
  );
  const lineups = new Map<string, Map<string, { firstName: string; lastName: string }>>();
  for (const row of lineupRows) {
    const slots = lineups.get(row.match_id) ?? new Map<string, { firstName: string; lastName: string }>();
    slots.set(row.slot, { firstName: row.first_name, lastName: row.last_name });
    lineups.set(row.match_id, slots);
  }
  const squads = new Map<string, Array<{ firstName: string; lastName: string }>>();
  for (const row of squadRows) {
    const list = squads.get(row.team_id) ?? [];
    list.push({ firstName: row.first_name, lastName: row.last_name });
    squads.set(row.team_id, list);
  }
  const currentRubber = new Map<string, { slotABC: string; slotXYZ: string; live: boolean }>();
  for (const row of rubberRows) {
    const current = currentRubber.get(row.match_id);
    const live = row.status === "IN_PROGRESS";
    if (!current || (live && !current.live)) currentRubber.set(row.match_id, { slotABC: row.slot_abc, slotXYZ: row.slot_xyz, live });
  }
  const tournament = await get<Parameters<typeof publicTournament>[0]>(db, "SELECT * FROM tournaments LIMIT 1");
  const limit = tournament ? rulesOf(tournament).playersPerTeam : 3;
  return matches.map((match) => {
    const lined = lineups.get(match.id);
    const side = (slots: string[], teamId: string | undefined): CourtPlayer[] => {
      if (lined && slots.some((slot) => lined.has(slot))) {
        return slots.flatMap((slot) => {
          const player = lined.get(slot);
          return player ? [{ slot, firstName: player.firstName, lastName: player.lastName }] : [];
        });
      }
      return (teamId ? squads.get(teamId) ?? [] : []).slice(0, limit).map((player, index) => ({
        slot: slots[index] ?? "",
        firstName: player.firstName,
        lastName: player.lastName,
      }));
    };
    const abc = side(["A", "B", "C"], match.teamABC?.id);
    const xyz = side(["X", "Y", "Z"], match.teamXYZ?.id);
    const rubber = currentRubber.get(match.id);
    const playing = (players: CourtPlayer[], slot: string | undefined) => players.find((player) => player.slot === slot) ?? null;
    const nowABC = playing(abc, rubber?.slotABC);
    const nowXYZ = playing(xyz, rubber?.slotXYZ);
    return {
      ...match,
      players: {
        abc,
        xyz,
        now: nowABC && nowXYZ ? { abc: nowABC, xyz: nowXYZ } : null,
      },
    };
  });
}

export async function listMatches(db: DB, filters: { categoryId?: string; groupId?: string; status?: string; stage?: string; tableId?: string }) {
  const rows = await all<SummaryRow>(db, `${MATCH_SELECT} ORDER BY m.match_number`);
  const matches = rows
    .filter((row) => !filters.categoryId || row.category_id === filters.categoryId)
    .filter((row) => !filters.groupId || row.group_id === filters.groupId)
    .filter((row) => !filters.status || row.status === filters.status)
    .filter((row) => !filters.stage || row.stage === filters.stage)
    .filter((row) => !filters.tableId || row.table_id === filters.tableId)
    .map(summarize);
  return await attachCourtPlayers(db, matches);
}

export async function matchDetail(db: DB, matchId: string, actor: Actor | null) {
  const mapPlayer = (player: { id: string; first_name: string; last_name: string; eligible: number }) => ({
    id: player.id,
    firstName: player.first_name,
    lastName: player.last_name,
    eligible: player.eligible === 1,
  });
  const row = await get<SummaryRow>(db, `${MATCH_SELECT} WHERE m.id = ?`, matchId);
  if (!row) throw new AppError(404, "NOT_FOUND", "Nie znaleziono meczu");
  const rules = rulesOf(await mustTournament(db));
  const lineupRows = await all<{ slot: LineupSlot; player_id: string; first_name: string; last_name: string }>(
    db,
    `SELECT l.slot, l.player_id, p.first_name, p.last_name
     FROM lineups l JOIN players p ON p.id = l.player_id WHERE l.match_id = ?`,
    matchId,
  );
  const lineup = { A: null, B: null, C: null, X: null, Y: null, Z: null } as Record<LineupSlot, { playerId: string; firstName: string; lastName: string } | null>;
  for (const item of lineupRows) {
    lineup[item.slot] = { playerId: item.player_id, firstName: item.first_name, lastName: item.last_name };
  }
  const rubbers = await all<{
    id: string;
    sort_order: number;
    slot_abc: string;
    slot_xyz: string;
    play_condition: string;
    status: string;
    sets_abc: number;
    sets_xyz: number;
    winner_side: string | null;
  }>(db, "SELECT * FROM rubbers WHERE match_id = ? ORDER BY sort_order", matchId);
  const sets = await all<{ id: string; rubber_id: string; set_number: number; points_abc: number | null; points_xyz: number | null; status: string }>(
    db,
    `SELECT s.* FROM sets s JOIN rubbers r ON r.id = s.rubber_id WHERE r.match_id = ? ORDER BY s.set_number`,
    matchId,
  );
  const canManage = actor?.role === "ADMIN" || actor?.role === "HEAD_REFEREE";
  const canReferee = canManage || (actor?.role === "REFEREE" && (!row.referee_id || row.referee_id === actor.id));
  const finished = isFinished(row);
  const scored = await hasScore(db, matchId);
  return {
    ...summarize(row),
    losingSide: row.losing_side,
    walkoverReason: row.walkover_reason,
    lineup,
    playersABC: row.team_abc_id ? (await playersByTeam(db, row.team_abc_id)).map(mapPlayer) : [],
    playersXYZ: row.team_xyz_id ? (await playersByTeam(db, row.team_xyz_id)).map(mapPlayer) : [],
    rubbers: rubbers.map((rubber) => ({
      id: rubber.id,
      order: rubber.sort_order,
      slotABC: rubber.slot_abc,
      slotXYZ: rubber.slot_xyz,
      condition: rubber.play_condition,
      status: rubber.status,
      setsABC: rubber.sets_abc,
      setsXYZ: rubber.sets_xyz,
      winnerSide: rubber.winner_side,
      sets: sets
        .filter((set) => set.rubber_id === rubber.id)
        .map((set) => ({ id: set.id, number: set.set_number, pointsABC: set.points_abc, pointsXYZ: set.points_xyz, status: set.status })),
    })),
    flags: {
      score: Boolean(canReferee && !finished && row.team_abc_id && row.team_xyz_id),
      correct: Boolean(canManage && row.decision_type !== "WALKOVER" && row.decision_type !== "BYE"),
      lineup: Boolean(canReferee && !scored && !finished),
      walkover: Boolean(canManage && !finished),
      swap: Boolean(canReferee && !scored && !finished && row.status !== "IN_PROGRESS"),
      start: Boolean(canReferee && !finished && row.status !== "IN_PROGRESS"),
    },
    setsToWin: setsToWin(rules.setsFormat),
    rubbersToWin: rubbersToWin(rules.teamMatchLength),
    maxSets: maxSets(rules.setsFormat),
    enterSetPoints: rules.enterSetPoints !== false,
    serviceHint: "Serwis zmienia się co 2 punkty, od 10:10 co 1. W secie decydującym zmiana stron następuje, gdy któryś zawodnik osiągnie 5 punktów.",
  };
}

export async function structure(db: DB) {
  const tournament = await get<Parameters<typeof publicTournament>[0]>(db, "SELECT * FROM tournaments LIMIT 1");
  const categories = await all<{ id: string; name: string; sort_order: number; status: string; team_count: number | null }>(db, "SELECT id, name, sort_order, status, team_count FROM categories ORDER BY sort_order");
  const schools = (await all<{ id: string; name: string; sort_order: number }>(db, "SELECT id, name, sort_order FROM schools ORDER BY sort_order, name")).map((school) => ({
    id: school.id,
    name: school.name,
    sortOrder: school.sort_order,
  }));
  const teams = (await all<{ id: string; category_id: string; school_id: string; display_name: string }>(db, "SELECT id, category_id, school_id, display_name FROM teams")).map((team) => ({
    id: team.id,
    categoryId: team.category_id,
    schoolId: team.school_id,
    displayName: team.display_name,
  }));
  const players = (await all<{ id: string; team_id: string; first_name: string; last_name: string; eligible: number; sort_order: number }>(
    db,
    "SELECT id, team_id, first_name, last_name, eligible, sort_order FROM players ORDER BY sort_order",
  )).map((player) => ({
    id: player.id,
    teamId: player.team_id,
    firstName: player.first_name,
    lastName: player.last_name,
    eligible: player.eligible === 1,
    sortOrder: player.sort_order,
  }));
  const referees = (await all<{ id: string; display_name: string; role: string }>(
    db,
    "SELECT id, display_name, role FROM users WHERE role IN ('HEAD_REFEREE', 'REFEREE') ORDER BY display_name",
  )).map((user) => ({ id: user.id, displayName: user.display_name, role: user.role }));
  const tables = (await all<{ id: string; name: string; active: number; sort_order: number }>(db, "SELECT id, name, active, sort_order FROM court_tables ORDER BY sort_order")).map((table) => ({
    id: table.id,
    name: table.name,
    active: table.active === 1,
    sortOrder: table.sort_order,
  }));
  const memberships = await all<{ id: string; category_id: string; code: string; status: string; team_id: string; draw_position: number }>(
    db,
    `SELECT g.id, g.category_id, g.code, g.status, m.team_id, m.draw_position
     FROM event_groups g JOIN group_memberships m ON m.group_id = g.id
     ORDER BY g.code, m.draw_position`,
  );
  const groups = new Map<string, { id: string; categoryId: string; code: string; status: string; teams: Array<{ teamId: string; position: number }> }>();
  for (const row of memberships) {
    const group = groups.get(row.id) ?? { id: row.id, categoryId: row.category_id, code: row.code, status: row.status, teams: [] };
    group.teams.push({ teamId: row.team_id, position: row.draw_position });
    groups.set(row.id, group);
  }
  return {
    tournament: tournament ? publicTournament(tournament) : null,
    categories,
    schools,
    teams,
    players,
    tables,
    groups: [...groups.values()],
    referees,
  };
}

export async function overview(db: DB) {
  const data = await structure(db);
  const matches = await listMatches(db, {});
  const categories = data.categories.map((category) => {
    const own = matches.filter((match) => match.categoryId === category.id);
    return {
      ...category,
      matchesTotal: own.length,
      matchesDone: own.filter((match) => match.status === "COMPLETED" || match.status === "WALKOVER").length,
    };
  });
  return {
    tournament: data.tournament,
    categories,
    counts: { schools: data.schools.length, teams: data.teams.length, players: data.players.length, tables: data.tables.filter((table) => table.active).length },
    active: matches.filter((match) => match.status === "IN_PROGRESS"),
    queue: matches.filter((match) => (match.status === "SCHEDULED" || match.status === "READY") && match.teamABC && match.teamXYZ),
    tables: data.tables.filter((table) => table.active).map((table) => {
      const live = matches.find((match) => match.tableId === table.id && match.status === "IN_PROGRESS") ?? null;
      return { id: table.id, name: table.name, occupied: Boolean(live), match: live };
    }),
  };
}

export async function categoryBundle(db: DB, categoryId: string) {
  const groups = await all<{ id: string; code: string; status: string }>(db, "SELECT id, code, status FROM event_groups WHERE category_id = ? ORDER BY code", categoryId);
  const groupViews = [];
  for (const group of groups) groupViews.push({ ...group, standings: await standingsForGroup(db, group.id) });
  const bracket = (await listMatches(db, { categoryId })).filter((match) => match.stage !== "GROUP");
  return {
    groups: groupViews,
    bracket,
    ranking: await categoryRanking(db, categoryId),
  };
}

export async function listAudit(db: DB) {
  return await all<{
    id: string;
    actor_id: string | null;
    entity_type: string;
    entity_id: string;
    action: string;
    reason: string | null;
    timestamp: string;
    display_name: string | null;
  }>(
    db,
    `SELECT a.id, a.actor_id, a.entity_type, a.entity_id, a.action, a.reason, a.timestamp, u.display_name
     FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
     ORDER BY a.timestamp DESC LIMIT 200`,
  );
}

function csv(rows: string[][]): string {
  return `\uFEFF${rows.map((row) => row.map((cell) => `"${String(cell ?? "").replaceAll('"', '""')}"`).join(",")).join("\n")}`;
}

export async function standingsCsv(db: DB): Promise<string> {
  const names = await teamNames(db);
  const groups = await all<{ id: string; code: string; category_name: string }>(
    db,
    `SELECT g.id, g.code, c.name AS category_name FROM event_groups g JOIN categories c ON c.id = g.category_id ORDER BY c.sort_order, g.code`,
  );
  const rows = [["Kategoria", "Grupa", "Miejsce", "Drużyna", "M", "Z", "P", "WO", "Pkt", "Pojedynki", "Sety", "Małe punkty", "Podstawa"]];
  for (const group of groups) {
    for (const row of (await standingsForGroup(db, group.id)).rows) {
      const place = row.placeFrom === row.placeTo ? String(row.placeFrom) : `${row.placeFrom}–${row.placeTo}`;
      rows.push([
        group.category_name,
        group.code,
        place,
        names.get(row.teamId)?.name ?? row.teamId,
        String(row.played),
        String(row.wins),
        String(row.losses),
        String(row.walkovers),
        String(row.classificationPoints),
        `${row.rubbersFor}:${row.rubbersAgainst}`,
        `${row.setsFor}:${row.setsAgainst}`,
        `${row.pointsFor}:${row.pointsAgainst}`,
        row.detail,
      ]);
    }
  }
  return csv(rows);
}

export async function matchesCsv(db: DB): Promise<string> {
  const rows = [["Nr", "Kategoria", "Faza", "Grupa", "ABC", "XYZ", "Wynik", "Status", "Stół"]];
  for (const match of await listMatches(db, {})) {
    rows.push([
      String(match.number),
      match.categoryName,
      match.label ?? match.stage,
      match.groupCode ?? "",
      match.teamABC?.name ?? match.sourceABC ?? "",
      match.teamXYZ?.name ?? match.sourceXYZ ?? "",
      match.scoreABC == null ? "" : `${match.scoreABC}:${match.scoreXYZ}`,
      match.status,
      match.tableName ?? "",
    ]);
  }
  return csv(rows);
}

export async function rankingCsv(db: DB): Promise<string> {
  const categories = await all<{ id: string; name: string }>(db, "SELECT id, name FROM categories ORDER BY sort_order");
  const rows = [["Kategoria", "Miejsce", "Drużyna", "Źródło"]];
  for (const category of categories) {
    for (const slot of (await categoryRanking(db, category.id)).slots) {
      const place = slot.placeFrom === slot.placeTo ? String(slot.placeFrom) : `${slot.placeFrom}–${slot.placeTo}`;
      rows.push([category.name, place, slot.teamName ?? (slot.pending ? "oczekuje" : ""), slot.source]);
    }
  }
  return csv(rows);
}

export async function publicState(db: DB) {
  const data = await structure(db);
  const publish = data.tournament?.rules.publishPlayerNames ?? false;
  const standings = [];
  for (const category of data.categories) {
    standings.push({ categoryId: category.id, bundle: await safeBundle(db, category.id) });
  }
  const state = {
    tournament: data.tournament,
    categories: data.categories,
    matches: await listMatches(db, {}),
    tables: data.tables.filter((table) => table.active),
    standings,
    publishPlayerNames: publish,
  };
  return state;
}

async function safeBundle(db: DB, categoryId: string) {
  try {
    return await categoryBundle(db, categoryId);
  } catch {
    return { groups: [], bracket: [], ranking: { complete: false, slots: [] } };
  }
}
