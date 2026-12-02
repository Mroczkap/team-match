import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { actorFromToken, createUser, listUsers, login, logout, type Actor } from "./auth.js";
import type { DB } from "./db.js";
import { AppError } from "./errors.js";
import {
  addPlayer,
  confirmDraw,
  deletePlayer,
  deleteSchool,
  generateGroupMatches,
  generateRoster,
  previewDraw,
  resetTournament,
  rollbackDraw,
  saveSetup,
  updatePlayer,
  updateSchool,
  type SetupInput,
} from "./manage.js";
import { declareWalkover, finalizeGroup, generateBracket, refreshProgress, resolveTie, saveLineup, saveRubberSets, saveSet, startMatch, swapSides } from "./scoring.js";
import { withTx } from "./db.js";
import {
  categoryBundle,
  listAudit,
  listMatches,
  matchDetail,
  matchesCsv,
  overview,
  publicState,
  rankingCsv,
  standingsCsv,
  structure,
} from "./views.js";
import { loadDemo } from "./seed.js";
import { assertRole } from "./auth.js";

function tokenOf(req: Request): string | null {
  const header = req.header("authorization");
  if (header?.toLowerCase().startsWith("bearer ")) return header.slice(7).trim();
  return null;
}

async function actorOf(db: DB, req: Request): Promise<Actor | null> {
  return await actorFromToken(db, tokenOf(req));
}

function asyncRoute(handler: (req: Request, res: Response) => Promise<void> | void) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(handler(req, res)).catch(next);
  };
}

export function createApp(db: DB) {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.post("/api/auth/login", asyncRoute(async (req, res) => {
    const result = await login(db, String(req.body?.username ?? ""), String(req.body?.password ?? ""));
    res.json(result);
  }));
  app.post("/api/auth/logout", asyncRoute(async (req, res) => {
    await logout(db, tokenOf(req));
    res.status(204).end();
  }));
  app.get("/api/auth/me", asyncRoute(async (req, res) => {
    res.json({ user: await actorOf(db, req) });
  }));

  app.get("/api/public/state", asyncRoute(async (_req, res) => {
    res.json(await publicState(db));
  }));

  app.get("/api/tournament", asyncRoute(async (_req, res) => {
    res.json(await overview(db));
  }));
  app.get("/api/structure", asyncRoute(async (_req, res) => {
    res.json(await structure(db));
  }));
  app.put("/api/tournament/setup", asyncRoute(async (req, res) => {
    res.json(await saveSetup(db, await actorOf(db, req), req.body as SetupInput));
  }));
  app.post("/api/tournament/reset", asyncRoute(async (req, res) => {
    await resetTournament(db, await actorOf(db, req));
    res.status(204).end();
  }));
  app.post("/api/tournament/demo", asyncRoute(async (req, res) => {
    assertRole(await actorOf(db, req), ["ADMIN"]);
    await loadDemo(db);
    res.json(await overview(db));
  }));
  app.post("/api/tournament/roster", asyncRoute(async (req, res) => {
    res.json(await generateRoster(db, await actorOf(db, req), req.body ?? {}));
  }));

  app.put("/api/schools/:id", asyncRoute(async (req, res) => {
    await updateSchool(db, await actorOf(db, req), String(req.params.id), String(req.body?.name ?? ""));
    res.json(await structure(db));
  }));
  app.delete("/api/schools/:id", asyncRoute(async (req, res) => {
    await deleteSchool(db, await actorOf(db, req), String(req.params.id));
    res.json(await structure(db));
  }));
  app.post("/api/teams/:teamId/players", asyncRoute(async (req, res) => {
    await addPlayer(db, await actorOf(db, req), String(req.params.teamId), String(req.body?.firstName ?? ""), String(req.body?.lastName ?? ""));
    res.json(await structure(db));
  }));
  app.put("/api/players/:id", asyncRoute(async (req, res) => {
    await updatePlayer(db, await actorOf(db, req), String(req.params.id), {
      firstName: String(req.body?.firstName ?? ""),
      lastName: String(req.body?.lastName ?? ""),
      eligible: Boolean(req.body?.eligible),
    });
    res.json(await structure(db));
  }));
  app.delete("/api/players/:id", asyncRoute(async (req, res) => {
    await deletePlayer(db, await actorOf(db, req), String(req.params.id));
    res.json(await structure(db));
  }));

  app.post("/api/categories/:id/draw/preview", asyncRoute(async (req, res) => {
    const seed = req.body?.seed == null || req.body.seed === "" ? undefined : Number(req.body.seed);
    res.json({ assignments: await previewDraw(db, await actorOf(db, req), String(req.params.id), seed) });
  }));
  app.post("/api/categories/:id/draw/confirm", asyncRoute(async (req, res) => {
    res.json(await confirmDraw(db, await actorOf(db, req), String(req.params.id), req.body?.assignments ?? []));
  }));
  app.post("/api/categories/:id/draw/rollback", asyncRoute(async (req, res) => {
    await rollbackDraw(db, await actorOf(db, req), String(req.params.id));
    res.json(await structure(db));
  }));
  app.post("/api/categories/:id/matches/generate", asyncRoute(async (req, res) => {
    res.json(await generateGroupMatches(db, await actorOf(db, req), String(req.params.id)));
  }));
  app.post("/api/categories/:id/bracket", asyncRoute(async (req, res) => {
    const actor = await actorOf(db, req);
    assertRole(actor, ["ADMIN", "HEAD_REFEREE"]);
    await withTx(db, async () => {
      await generateBracket(db, String(req.params.id));
      await refreshProgress(db);
    });
    res.json(await categoryBundle(db, String(req.params.id)));
  }));

  app.get("/api/matches", asyncRoute(async (req, res) => {
    res.json(await listMatches(db, {
      categoryId: stringQuery(req.query.categoryId),
      groupId: stringQuery(req.query.groupId),
      status: stringQuery(req.query.status),
      stage: stringQuery(req.query.stage),
      tableId: stringQuery(req.query.tableId),
    }));
  }));
  app.get("/api/matches/:id", asyncRoute(async (req, res) => {
    res.json(await matchDetail(db, String(req.params.id), await actorOf(db, req)));
  }));
  app.post("/api/matches/:id/lineup", asyncRoute(async (req, res) => {
    await saveLineup(db, await actorOf(db, req), String(req.params.id), req.body?.slots ?? {}, Number(req.body?.expectedVersion), req.body?.reason ?? null);
    res.json(await matchDetail(db, String(req.params.id), await actorOf(db, req)));
  }));
  app.post("/api/matches/:id/swap", asyncRoute(async (req, res) => {
    await swapSides(db, await actorOf(db, req), String(req.params.id), Number(req.body?.expectedVersion));
    res.json(await matchDetail(db, String(req.params.id), await actorOf(db, req)));
  }));
  app.post("/api/matches/:id/start", asyncRoute(async (req, res) => {
    await startMatch(db, await actorOf(db, req), String(req.params.id), Number(req.body?.expectedVersion), String(req.body?.tableId ?? ""));
    res.json(await matchDetail(db, String(req.params.id), await actorOf(db, req)));
  }));
  app.post("/api/matches/:id/walkover", asyncRoute(async (req, res) => {
    await declareWalkover(db, await actorOf(db, req), {
      matchId: String(req.params.id),
      losingSide: req.body?.losingSide,
      reason: String(req.body?.reason ?? ""),
      expectedVersion: Number(req.body?.expectedVersion),
      acknowledgePartial: Boolean(req.body?.acknowledgePartial),
    });
    res.json(await matchDetail(db, String(req.params.id), await actorOf(db, req)));
  }));
  app.post("/api/rubbers/:id/sets", asyncRoute(async (req, res) => {
    const saved = await saveSet(db, await actorOf(db, req), {
      rubberId: String(req.params.id),
      setNumber: Number(req.body?.setNumber),
      pointsABC: req.body?.pointsABC,
      pointsXYZ: req.body?.pointsXYZ,
      expectedVersion: Number(req.body?.expectedVersion),
      reason: req.body?.reason ?? null,
      confirmCancelDependents: Boolean(req.body?.confirmCancelDependents),
      controlledMatchIds: Array.isArray(req.body?.controlledMatchIds) ? req.body.controlledMatchIds : [],
    });
    res.json({ ...saved, match: await matchDetail(db, saved.matchId, await actorOf(db, req)) });
  }));
  app.post("/api/rubbers/:id/result", asyncRoute(async (req, res) => {
    const saved = await saveRubberSets(db, await actorOf(db, req), {
      rubberId: String(req.params.id),
      setsABC: req.body?.setsABC,
      setsXYZ: req.body?.setsXYZ,
      expectedVersion: Number(req.body?.expectedVersion),
      reason: req.body?.reason ?? null,
      confirmCancelDependents: Boolean(req.body?.confirmCancelDependents),
      controlledMatchIds: Array.isArray(req.body?.controlledMatchIds) ? req.body.controlledMatchIds : [],
    });
    res.json({ ...saved, match: await matchDetail(db, saved.matchId, await actorOf(db, req)) });
  }));

  app.get("/api/categories/:id/bundle", asyncRoute(async (req, res) => {
    res.json(await categoryBundle(db, String(req.params.id)));
  }));
  app.post("/api/groups/:id/resolve-tie", asyncRoute(async (req, res) => {
    await resolveTie(db, await actorOf(db, req), String(req.params.id), req.body?.orderedTeamIds ?? [], String(req.body?.reason ?? ""));
    res.json({ ok: true });
  }));
  app.post("/api/groups/:id/finalize", asyncRoute(async (req, res) => {
    await finalizeGroup(db, await actorOf(db, req), String(req.params.id));
    res.json({ ok: true });
  }));

  app.get("/api/audit", asyncRoute(async (req, res) => {
    assertRole(await actorOf(db, req), ["ADMIN", "HEAD_REFEREE"]);
    res.json(await listAudit(db));
  }));
  app.get("/api/users", asyncRoute(async (req, res) => {
    assertRole(await actorOf(db, req), ["ADMIN"]);
    res.json(await listUsers(db));
  }));
  app.post("/api/users", asyncRoute(async (req, res) => {
    res.status(201).json(await createUser(db, await actorOf(db, req), req.body));
  }));

  app.get("/api/export/standings.csv", asyncRoute(async (req, res) => {
    assertRole(await actorOf(db, req), ["ADMIN", "HEAD_REFEREE", "REFEREE", "VIEWER"]);
    sendCsv(res, "tabele.csv", await standingsCsv(db));
  }));
  app.get("/api/export/matches.csv", asyncRoute(async (req, res) => {
    assertRole(await actorOf(db, req), ["ADMIN", "HEAD_REFEREE", "REFEREE", "VIEWER"]);
    sendCsv(res, "mecze.csv", await matchesCsv(db));
  }));
  app.get("/api/export/ranking.csv", asyncRoute(async (req, res) => {
    assertRole(await actorOf(db, req), ["ADMIN", "HEAD_REFEREE", "REFEREE", "VIEWER"]);
    sendCsv(res, "klasyfikacja.csv", await rankingCsv(db));
  }));

  const clientDir = [path.resolve("public"), path.resolve("dist/client")].find((dir) => existsSync(path.join(dir, "index.html")));
  if (clientDir) {
    app.use(express.static(clientDir));
    app.use((req, res, next) => {
      if (req.path.startsWith("/api")) return next();
      res.sendFile(path.join(clientDir, "index.html"));
    });
  }

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof AppError) {
      res.status(error.status).json({ error: error.message, code: error.code, details: error.details ?? null });
      return;
    }
    console.error(error);
    res.status(500).json({ error: "Błąd serwera", code: "INTERNAL" });
  });

  return app;
}

function stringQuery(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function sendCsv(res: Response, filename: string, body: string) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(body);
}
