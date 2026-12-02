import { createServer } from "node:http";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ensureDefaultUsers, type Actor } from "../../src/server/auth.js";
import { openDatabase, type DB } from "../../src/server/db.js";
import { AppError } from "../../src/server/errors.js";
import { createApp } from "../../src/server/http.js";
import { confirmDraw, generateGroupMatches, generateRoster, previewDraw, saveSetup } from "../../src/server/manage.js";
import { declareWalkover, finalizeGroup, resolveTie, saveLineup, saveSet, startMatch } from "../../src/server/scoring.js";
import { all, get } from "../../src/server/db.js";
import { categoryBundle, listMatches, matchDetail, structure } from "../../src/server/views.js";

let replica: MongoMemoryReplSet | null = null;

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  process.env.MONGODB_URI = replica.getUri();
});

afterAll(async () => {
  await replica?.stop();
});

const admin: Actor = { id: "user-admin", role: "ADMIN", username: "admin", displayName: "Administrator" };
const head: Actor = { id: "user-glowny", role: "HEAD_REFEREE", username: "glowny", displayName: "Sędzia główny" };
let server: ReturnType<typeof createServer> | null = null;

afterEach(async () => {
  if (!server) return;
  await new Promise((resolve) => server?.close(resolve));
  server = null;
});

async function fresh(): Promise<DB> {
  const db = await openDatabase(":memory:");
  await ensureDefaultUsers(db);
  return db;
}

async function setup(db: DB, patch: Record<string, unknown> = {}) {
  await saveSetup(db, admin, {
    name: "Test",
    date: "2026-12-09",
    categoryNames: ["Klasy I–VI", "Klasy VII–VIII"],
    groupCount: 2,
    setsFormat: 3,
    teamMatchLength: 5,
    playersPerTeam: 3,
    classificationMatches: true,
    slotMinutes: 35,
    publishPlayerNames: false,
    dayStart: "09:00",
    stageBreakMinutes: 15,
    tableCount: 4,
    ...patch,
  });
}

async function roster(db: DB, count: number) {
  await generateRoster(db, admin, {
    count,
    replace: true,
    schools: Array.from({ length: count }, (_, index) => ({ name: `Szkoła ${index + 1}` })),
  });
}

async function draw(db: DB, categoryId: string, seed = 1) {
  await confirmDraw(db, admin, categoryId, await previewDraw(db, admin, categoryId, seed));
}

async function categories(db: DB) {
  return (await structure(db)).categories;
}

async function playSweep(db: DB, matchId: string, winner: "ABC" | "XYZ" = "ABC") {
  let detail = await matchDetail(db, matchId, admin);
  if (!detail.teamABC || !detail.teamXYZ) throw new Error("Brak drużyn");
  await saveLineup(db, admin, matchId, {
    A: detail.playersABC[0].id,
    B: detail.playersABC[1].id,
    C: detail.playersABC[2].id,
    X: detail.playersXYZ[0].id,
    Y: detail.playersXYZ[1].id,
    Z: detail.playersXYZ[2].id,
  }, detail.version);
  for (let order = 1; order <= 3; order += 1) {
    for (const setNumber of [1, 2]) {
      detail = await matchDetail(db, matchId, admin);
      const rubber = detail.rubbers.find((item) => item.order === order);
      if (!rubber || rubber.status === "NOT_REQUIRED") return detail;
      await saveSet(db, admin, {
        rubberId: rubber.id,
        setNumber,
        pointsABC: winner === "ABC" ? 11 : 0,
        pointsXYZ: winner === "ABC" ? 0 : 11,
        expectedVersion: detail.version,
      });
    }
  }
  return await matchDetail(db, matchId, admin);
}

async function playPattern(db: DB, matchId: string, winners: Array<"ABC" | "XYZ">) {
  let detail = await matchDetail(db, matchId, admin);
  await saveLineup(db, admin, matchId, {
    A: detail.playersABC[0].id,
    B: detail.playersABC[1].id,
    C: detail.playersABC[2].id,
    X: detail.playersXYZ[0].id,
    Y: detail.playersXYZ[1].id,
    Z: detail.playersXYZ[2].id,
  }, detail.version);
  for (let index = 0; index < winners.length; index += 1) {
    for (const setNumber of [1, 2]) {
      detail = await matchDetail(db, matchId, admin);
      const rubber = detail.rubbers[index];
      if (!rubber || rubber.status === "NOT_REQUIRED" || rubber.status === "COMPLETED") return detail;
      await saveSet(db, admin, {
        rubberId: rubber.id,
        setNumber,
        pointsABC: winners[index] === "ABC" ? 11 : 0,
        pointsXYZ: winners[index] === "ABC" ? 0 : 11,
        expectedVersion: detail.version,
      });
    }
  }
  return await matchDetail(db, matchId, admin);
}

function codeOf(error: unknown): string {
  return error instanceof AppError ? error.code : "";
}

describe("akceptacja turnieju", () => {
  it("T01–T03 losuje grupy, tworzy unikalny terminarz i nie gubi wyniku", async () => {
    const db = await fresh();
    await setup(db);
    await roster(db, 10);
    const category = (await categories(db))[0];
    await draw(db, category.id, 7);
    const matches = await listMatches(db, { categoryId: category.id, stage: "GROUP" });
    const groups = (await structure(db)).groups.filter((group) => group.categoryId === category.id);
    expect(groups).toHaveLength(2);
    expect(groups.every((group) => group.teams.length === 5)).toBe(true);
    const placed = groups.flatMap((group) => group.teams.map((team) => team.teamId));
    expect(new Set(placed).size).toBe(10);
    expect(matches).toHaveLength(20);
    const perTeam = new Map<string, number>();
    for (const match of matches) {
      for (const teamId of [match.teamABC?.id, match.teamXYZ?.id]) {
        if (!teamId) continue;
        perTeam.set(teamId, (perTeam.get(teamId) ?? 0) + 1);
      }
    }
    expect([...perTeam.values()].every((count) => count === 4)).toBe(true);
    const sample = matches[0];
    await playSweep(db, sample.id);
    expect((await generateGroupMatches(db, admin, category.id)).created).toBe(0);
    expect(await listMatches(db, { categoryId: category.id, stage: "GROUP" })).toHaveLength(20);
    expect((await matchDetail(db, sample.id, admin)).status).toBe("COMPLETED");
  });

  it("T04–T06 oraz przykład protokołu liczy wynik drużynowy", async () => {
    const db = await fresh();
    await setup(db, { categoryNames: ["Jedna"], groupCount: 1 });
    await roster(db, 2);
    await draw(db, (await categories(db))[0].id, 1);
    const match = (await listMatches(db, {}))[0];
    const sweep = await playSweep(db, match.id, "ABC");
    expect(sweep.scoreABC).toBe(3);
    expect(sweep.scoreXYZ).toBe(0);
    expect(sweep.rubbers.filter((rubber) => rubber.status === "NOT_REQUIRED").map((rubber) => rubber.order)).toEqual([4, 5]);
  });

  it("T10 i T11 bronią kolejności gier oraz składu", async () => {
    const db = await fresh();
    await setup(db, { categoryNames: ["Jedna"], groupCount: 1 });
    await roster(db, 2);
    await draw(db, (await categories(db))[0].id, 2);
    const detail = await matchDetail(db, (await listMatches(db, {}))[0].id, admin);
    await saveLineup(db, admin, detail.id, {
      A: detail.playersABC[0].id,
      B: detail.playersABC[1].id,
      C: detail.playersABC[2].id,
      X: detail.playersXYZ[0].id,
      Y: detail.playersXYZ[1].id,
      Z: detail.playersXYZ[2].id,
    }, detail.version);
    const fourth = (await matchDetail(db, detail.id, admin)).rubbers[3];
    expect(codeOf(await catchError(async () => await saveSet(db, admin, { rubberId: fourth.id, setNumber: 1, pointsABC: 11, pointsXYZ: 0, expectedVersion: (await matchDetail(db, detail.id, admin)).version })))).toBe("SEQUENCE");
    expect(codeOf(await catchError(async () => await saveLineup(db, admin, detail.id, {
      A: detail.playersABC[0].id,
      B: detail.playersABC[0].id,
      C: detail.playersABC[2].id,
      X: detail.playersXYZ[0].id,
      Y: detail.playersXYZ[1].id,
      Z: detail.playersXYZ[2].id,
    }, (await matchDetail(db, detail.id, admin)).version)))).toBe("VALIDATION");
    expect(codeOf(await catchError(async () => await saveLineup(db, admin, detail.id, {
      A: detail.playersXYZ[0].id,
      B: detail.playersABC[1].id,
      C: detail.playersABC[2].id,
      X: detail.playersABC[0].id,
      Y: detail.playersXYZ[1].id,
      Z: detail.playersXYZ[2].id,
    }, (await matchDetail(db, detail.id, admin)).version)))).toBe("VALIDATION");
  });

  it("T12 i T13 naliczają punkty za mecz i walkower", async () => {
    const db = await fresh();
    await setup(db, { categoryNames: ["Jedna"], groupCount: 1 });
    await roster(db, 2);
    await draw(db, (await categories(db))[0].id, 3);
    const groupId = (await structure(db)).groups[0].id;
    const match = (await listMatches(db, {}))[0];
    await playSweep(db, match.id, "ABC");
    let table = (await categoryBundle(db, (await categories(db))[0].id)).groups[0].standings;
    expect(table.rows.find((row) => row.teamId === match.teamABC?.id)?.classificationPoints).toBe(2);
    expect(table.rows.find((row) => row.teamId === match.teamXYZ?.id)?.classificationPoints).toBe(1);

    const db2 = await fresh();
    await setup(db2, { categoryNames: ["Jedna"], groupCount: 1 });
    await roster(db2, 2);
    await draw(db2, (await categories(db2))[0].id, 4);
    const walkover = (await listMatches(db2, {}))[0];
    await declareWalkover(db2, head, { matchId: walkover.id, losingSide: "ABC", reason: "nieobecność", expectedVersion: walkover.version });
    const sets = await get(db2, "SELECT id FROM sets WHERE points_abc IS NOT NULL");
    expect(sets).toBeUndefined();
    table = (await categoryBundle(db2, (await categories(db2))[0].id)).groups[0].standings;
    expect(table.rows.find((row) => row.teamId === walkover.teamABC?.id)?.classificationPoints).toBe(0);
    expect(table.rows.find((row) => row.teamId === walkover.teamXYZ?.id)?.classificationPoints).toBe(2);
    expect((await matchDetail(db2, walkover.id, admin)).scoreABC).toBe(0);
    expect((await matchDetail(db2, walkover.id, admin)).scoreXYZ).toBe(3);
    void groupId;
  });

  it("T16 blokuje zatwierdzenie pełnego remisu do decyzji sędziego", async () => {
    const db = await fresh();
    await setup(db, { categoryNames: ["Jedna"], groupCount: 1 });
    await roster(db, 3);
    const categoryId = (await categories(db))[0].id;
    const teams = (await structure(db)).teams.map((team) => team.id);
    await confirmDraw(db, admin, categoryId, [
      { teamId: teams[0], groupCode: "A", position: 1 },
      { teamId: teams[1], groupCode: "A", position: 2 },
      { teamId: teams[2], groupCode: "A", position: 3 },
    ]);
    const beats = new Map<string, string>([[teams[0], teams[1]], [teams[1], teams[2]], [teams[2], teams[0]]]);
    for (const match of await listMatches(db, {})) {
      const winner = beats.get(match.teamABC?.id ?? "") === match.teamXYZ?.id ? "ABC" : "XYZ";
      await playSweep(db, match.id, winner);
    }
    const groupId = (await structure(db)).groups[0].id;
    expect((await categoryBundle(db, categoryId)).groups[0].standings.needsReferee).toBe(true);
    expect(codeOf(await catchError(async () => await finalizeGroup(db, head, groupId)))).toBe("TIE");
    await resolveTie(db, head, groupId, [teams[0], teams[2], teams[1]], "losowanie sędziego");
    await finalizeGroup(db, head, groupId);
    expect((await structure(db)).groups[0].status).toBe("FINALIZED");
  });

  it("T17 i T18 obsadza półfinały, finał i mecz o trzecie miejsce", async () => {
    const db = await fresh();
    await setup(db, { categoryNames: ["Jedna"], classificationMatches: true });
    await roster(db, 4);
    const categoryId = (await categories(db))[0].id;
    await draw(db, categoryId, 5);
    for (const match of await listMatches(db, { stage: "GROUP" })) await playSweep(db, match.id);
    for (const group of (await structure(db)).groups) await finalizeGroup(db, head, group.id);
    const bracket = (await listMatches(db, { categoryId })).filter((match) => match.stage !== "GROUP");
    const sf1 = bracket.find((match) => match.bracketKey === "SF1");
    const sf2 = bracket.find((match) => match.bracketKey === "SF2");
    expect(sf1?.sourceABC).toBe("A1");
    expect(sf1?.sourceXYZ).toBe("B2");
    expect(sf2?.sourceABC).toBe("B1");
    expect(sf2?.sourceXYZ).toBe("A2");
    expect(sf1?.teamABC && sf1.teamXYZ).toBeTruthy();
    await playSweep(db, sf1!.id);
    await playSweep(db, sf2!.id);
    const final = (await listMatches(db, {})).find((match) => match.bracketKey === "F");
    const third = (await listMatches(db, {})).find((match) => match.bracketKey === "THIRD");
    expect(final?.teamABC?.id).toBe(sf1?.teamABC?.id);
    expect(final?.teamXYZ?.id).toBe(sf2?.teamABC?.id);
    expect(third?.teamABC?.id).toBe(sf1?.teamXYZ?.id);
    expect(third?.teamXYZ?.id).toBe(sf2?.teamXYZ?.id);
  });

  it("T20 konflikt wersji nie nadpisuje zapisanego seta", async () => {
    const db = await fresh();
    await setup(db, { categoryNames: ["Jedna"], groupCount: 1 });
    await roster(db, 2);
    await draw(db, (await categories(db))[0].id, 6);
    const match = (await listMatches(db, {}))[0];
    const detail = await matchDetail(db, match.id, admin);
    await saveLineup(db, admin, match.id, {
      A: detail.playersABC[0].id,
      B: detail.playersABC[1].id,
      C: detail.playersABC[2].id,
      X: detail.playersXYZ[0].id,
      Y: detail.playersXYZ[1].id,
      Z: detail.playersXYZ[2].id,
    }, detail.version);
    const ready = await matchDetail(db, match.id, admin);
    await saveSet(db, admin, { rubberId: ready.rubbers[0].id, setNumber: 1, pointsABC: 11, pointsXYZ: 5, expectedVersion: ready.version });
    expect(codeOf(await catchError(async () => await saveSet(db, admin, { rubberId: ready.rubbers[0].id, setNumber: 1, pointsABC: 11, pointsXYZ: 7, expectedVersion: ready.version, reason: "korekta" })))).toBe("VERSION");
    expect((await matchDetail(db, match.id, admin)).rubbers[0].sets[0].pointsXYZ).toBe(5);
  });

  it("T21 nie podmienia rozpoczętego finału bez kontrolowanej korekty", async () => {
    const db = await fresh();
    await setup(db, { categoryNames: ["Jedna"], classificationMatches: false });
    await roster(db, 4);
    const categoryId = (await categories(db))[0].id;
    await draw(db, categoryId, 8);
    for (const match of await listMatches(db, { stage: "GROUP" })) await playSweep(db, match.id);
    for (const group of (await structure(db)).groups) await finalizeGroup(db, head, group.id);
    const sf1 = (await listMatches(db, {})).find((match) => match.bracketKey === "SF1");
    await playPattern(db, sf1!.id, ["ABC", "XYZ", "ABC", "XYZ", "ABC"]);
    const sf2 = (await listMatches(db, {})).find((match) => match.bracketKey === "SF2");
    await playSweep(db, sf2!.id);
    const final = (await listMatches(db, {})).find((match) => match.bracketKey === "F");
    const detail = await matchDetail(db, final!.id, admin);
    await saveLineup(db, admin, final!.id, {
      A: detail.playersABC[0].id,
      B: detail.playersABC[1].id,
      C: detail.playersABC[2].id,
      X: detail.playersXYZ[0].id,
      Y: detail.playersXYZ[1].id,
      Z: detail.playersXYZ[2].id,
    }, detail.version);
    const tableId = (await structure(db)).tables[0].id;
    await startMatch(db, admin, final!.id, (await matchDetail(db, final!.id, admin)).version, tableId);
    const semi = await matchDetail(db, sf1!.id, admin);
    const rubber = semi.rubbers[4];
    const error = await catchError(async () => await saveSet(db, head, {
      rubberId: rubber.id,
      setNumber: 1,
      pointsABC: 0,
      pointsXYZ: 11,
      expectedVersion: semi.version,
      reason: "pomyłka",
    }));
    expect(codeOf(error)).toBe("BRACKET_LOCKED");
    expect((await matchDetail(db, final!.id, admin)).teamABC?.id).toBe(final?.teamABC?.id);
  });

  it("T22 i T23 odrzucają start na zajętym stole i drużynę grającą drugi mecz", async () => {
    const db = await fresh();
    await setup(db, { categoryNames: ["Jedna"], groupCount: 1 });
    await roster(db, 4);
    await draw(db, (await categories(db))[0].id, 9);
    const matches = await listMatches(db, { stage: "GROUP" });
    const tables = (await structure(db)).tables;
    const first = matches[0];
    await startMatch(db, admin, first.id, (await matchDetail(db, first.id, admin)).version, tables[0].id);
    const sameTable = matches.find((match) => match.id !== first.id);
    expect(codeOf(await catchError(async () => await startMatch(db, admin, sameTable!.id, (await matchDetail(db, sameTable!.id, admin)).version, tables[0].id)))).toBe("COLLISION");
    const sameTeam = matches.find((match) => match.id !== first.id && (match.teamABC?.id === first.teamABC?.id || match.teamXYZ?.id === first.teamABC?.id || match.teamABC?.id === first.teamXYZ?.id || match.teamXYZ?.id === first.teamXYZ?.id));
    expect(codeOf(await catchError(async () => await startMatch(db, admin, sameTeam!.id, (await matchDetail(db, sameTeam!.id, admin)).version, tables[1].id)))).toBe("COLLISION");
  });

  it("T24 wynik kategorii I nie zmienia kategorii II", async () => {
    const db = await fresh();
    await setup(db);
    await roster(db, 4);
    const [first, second] = await categories(db);
    await draw(db, first.id, 1);
    await draw(db, second.id, 2);
    const before = (await categoryBundle(db, second.id)).groups[0].standings.rows.map((row) => row.classificationPoints);
    await playSweep(db, (await listMatches(db, { categoryId: first.id }))[0].id);
    const after = (await categoryBundle(db, second.id)).groups[0].standings.rows.map((row) => row.classificationPoints);
    expect(after).toEqual(before);
    expect((await categoryBundle(db, first.id)).groups.flatMap((group) => group.standings.rows).some((row) => row.classificationPoints > 0)).toBe(true);
  });

  it("T25 publiczny zapis jest odrzucany", async () => {
    const db = await fresh();
    const app = createApp(db);
    server = createServer(app);
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", () => resolve()));
    const address = server?.address();
    const port = address && typeof address === "object" ? address.port : 0;
    const response = await fetch(`http://127.0.0.1:${port}/api/rubbers/missing/sets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ setNumber: 1, pointsABC: 11, pointsXYZ: 0, expectedVersion: 1 }),
    });
    expect(response.status).toBe(403);
  });

  it("kategorie mają osobne liczby drużyn", async () => {
    const db = await fresh();
    await setup(db, { categoryTeamCounts: [6, 4] });
    await generateRoster(db, admin, { replace: true, categoryCounts: [6, 4] });
    const data = await structure(db);
    const [first, second] = data.categories;
    expect(data.teams.filter((team) => team.categoryId === first.id)).toHaveLength(6);
    expect(data.teams.filter((team) => team.categoryId === second.id)).toHaveLength(4);
    expect(data.schools).toHaveLength(6);
    expect(first.team_count).toBe(6);
    expect(second.team_count).toBe(4);
  });

  it("T26 bez meczów klasyfikacyjnych daje miejsca wspólne", async () => {
    const db = await fresh();
    await setup(db, { categoryNames: ["Jedna"], classificationMatches: false });
    await roster(db, 10);
    await draw(db, (await categories(db))[0].id, 11);
    expect(await listMatches(db, { stage: "GROUP" })).toHaveLength(20);
    expect(await all(db, "SELECT id FROM matches WHERE bracket_key IS NOT NULL")).toHaveLength(0);
  });
});

async function catchError(fn: () => Promise<unknown> | unknown): Promise<unknown> {
  try {
    await fn();
    return null;
  } catch (error) {
    return error;
  }
}
