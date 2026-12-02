import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { setScoreError, rubberSetsError } from "../domain/rules";
import { ApiError, api, conditionLabel, labelStatus, teamLabel, type MatchDetail, type Player } from "./api";
import { Banner, messageOf, useToast } from "./bits";

const slotsABC = ["A", "B", "C"] as const;
const slotsXYZ = ["X", "Y", "Z"] as const;
type Slot = (typeof slotsABC)[number] | (typeof slotsXYZ)[number];

export function Protocol() {
  const { id = "" } = useParams();
  const toast = useToast();
  const [match, setMatch] = useState<MatchDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [lineup, setLineup] = useState<Record<Slot, string>>({ A: "", B: "", C: "", X: "", Y: "", Z: "" });
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [focus, setFocus] = useState<{ rubberId: string; number: number; side: "abc" | "xyz" } | null>(null);
  const [reason, setReason] = useState("");
  const [walkover, setWalkover] = useState("");
  const [partial, setPartial] = useState(false);
  const [confirmDependents, setConfirmDependents] = useState(false);
  const [lockedIds, setLockedIds] = useState<string[]>([]);

  function remember(detail: MatchDetail) {
    const abc = detail.playersABC.filter((player) => player.eligible);
    const xyz = detail.playersXYZ.filter((player) => player.eligible);
    setMatch(detail);
    setLineup({
      A: detail.lineup.A?.playerId ?? abc[0]?.id ?? "",
      B: detail.lineup.B?.playerId ?? abc[1]?.id ?? "",
      C: detail.lineup.C?.playerId ?? abc[2]?.id ?? "",
      X: detail.lineup.X?.playerId ?? xyz[0]?.id ?? "",
      Y: detail.lineup.Y?.playerId ?? xyz[1]?.id ?? "",
      Z: detail.lineup.Z?.playerId ?? xyz[2]?.id ?? "",
    });
  }

  async function load() {
    remember(await api<MatchDetail>(`/api/matches/${id}`));
  }

  useEffect(() => {
    setMissing(false);
    void load().catch((caught) => {
      setMissing(true);
      toast(messageOf(caught), "error");
    });
  }, [id]);

  function draftKey(rubberId: string, number: number, side: "abc" | "xyz") {
    return `${rubberId}:${number}:${side}`;
  }

  function valueOf(rubberId: string, number: number, side: "abc" | "xyz", stored: number | null) {
    const draft = drafts[draftKey(rubberId, number, side)];
    if (draft !== undefined) return draft;
    return stored == null ? "" : String(stored);
  }

  function writeDigit(digit: string) {
    if (!focus) return;
    const key = draftKey(focus.rubberId, focus.number, focus.side);
    setDrafts((current) => {
      const previous = current[key] ?? "";
      const next = digit === "C" ? "" : `${previous}${digit}`.slice(0, 2);
      return { ...current, [key]: next };
    });
  }

  function applySaved(saved: { match: MatchDetail }, text: string) {
    setMatch(saved.match);
    setDrafts({});
    setConfirmDependents(false);
    setLockedIds([]);
    toast(text);
  }

  function explain(caught: unknown) {
    if (caught instanceof ApiError && caught.code === "DEPENDENT_RESULTS") {
      setConfirmDependents(true);
      toast("Ta zmiana skasuje późniejsze wyniki. Zapisz ponownie, aby potwierdzić.", "error");
      return;
    }
    if (caught instanceof ApiError && caught.code === "BRACKET_LOCKED") {
      const details = caught.details as { matches?: Array<{ id: string }> } | null;
      setLockedIds((details?.matches ?? []).map((item) => item.id));
      toast("Zmiana rusza rozpoczęty mecz drabinki. Podaj powód i zapisz ponownie jako kontrolowaną korektę.", "error");
      return;
    }
    if (caught instanceof ApiError && caught.code === "VERSION") void load();
    toast(messageOf(caught), "error");
  }

  async function saveSet(rubberId: string, setNumber: number, existing: boolean) {
    if (!match) return;
    const rubber = match.rubbers.find((item) => item.id === rubberId);
    const set = rubber?.sets.find((item) => item.number === setNumber);
    if (!rubber || !set) return;
    const pointsABC = Number(valueOf(rubberId, setNumber, "abc", set.pointsABC));
    const pointsXYZ = Number(valueOf(rubberId, setNumber, "xyz", set.pointsXYZ));
    const local = setScoreError(pointsABC, pointsXYZ);
    if (local) {
      toast(local, "error");
      return;
    }
    if (existing && !reason.trim()) {
      toast("Korekta zapisanego seta wymaga uzasadnienia.", "error");
      return;
    }
    try {
      const saved = await api<{ match: MatchDetail }>(`/api/rubbers/${rubberId}/sets`, {
        method: "POST",
        body: JSON.stringify({
          setNumber,
          pointsABC,
          pointsXYZ,
          expectedVersion: match.version,
          reason: reason.trim() || null,
          confirmCancelDependents: confirmDependents,
          controlledMatchIds: lockedIds,
        }),
      });
      applySaved(saved, `Zapisano set ${setNumber}. Wynik meczu ${saved.match.scoreABC ?? 0}:${saved.match.scoreXYZ ?? 0}.`);
    } catch (caught) {
      explain(caught);
    }
  }

  function rubberDraft(rubberId: string, side: "abc" | "xyz", stored: number, completed: boolean) {
    const draft = drafts[`${rubberId}:sets:${side}`];
    if (draft !== undefined) return draft;
    return completed ? String(stored) : "";
  }

  async function saveRubber(rubberId: string, existing: boolean) {
    if (!match) return;
    const rubber = match.rubbers.find((item) => item.id === rubberId);
    if (!rubber) return;
    const setsToWin = (match.maxSets + 1) / 2;
    const setsABC = Number(rubberDraft(rubberId, "abc", rubber.setsABC, rubber.status === "COMPLETED"));
    const setsXYZ = Number(rubberDraft(rubberId, "xyz", rubber.setsXYZ, rubber.status === "COMPLETED"));
    const local = rubberSetsError(setsABC, setsXYZ, setsToWin);
    if (local) {
      toast(local, "error");
      return;
    }
    if (existing && !reason.trim()) {
      toast("Korekta zapisanego pojedynku wymaga uzasadnienia.", "error");
      return;
    }
    try {
      const saved = await api<{ match: MatchDetail }>(`/api/rubbers/${rubberId}/result`, {
        method: "POST",
        body: JSON.stringify({
          setsABC,
          setsXYZ,
          expectedVersion: match.version,
          reason: reason.trim() || null,
          confirmCancelDependents: confirmDependents,
          controlledMatchIds: lockedIds,
        }),
      });
      applySaved(saved, `Zapisano grę ${rubber.order}: ${setsABC}:${setsXYZ}. Wynik meczu ${saved.match.scoreABC ?? 0}:${saved.match.scoreXYZ ?? 0}.`);
    } catch (caught) {
      explain(caught);
    }
  }

  if (!match) return <section><p className="muted">{missing ? "Nie udało się wczytać protokołu." : "Wczytuję protokół…"}</p></section>;
  const score = match.scoreABC == null ? "–:–" : `${match.scoreABC}:${match.scoreXYZ}`;

  return (
    <section className="protocol">
      <header className="page-head">
        <div>
          <p className="kicker">{match.categoryName} · {match.label ?? `grupa ${match.groupCode ?? ""}`}</p>
          <h1>{teamLabel(match.teamABC, match.sourceABC)} — {teamLabel(match.teamXYZ, match.sourceXYZ)}</h1>
        </div>
        <div>
          <div className="score">{score}</div>
          <span className="badge">{labelStatus(match.status)}</span>
        </div>
      </header>
      <p className="muted">{match.enterSetPoints ? `Do ${match.rubbersToWin} wygranych gier, set do 11 z przewagą 2. ${match.serviceHint}` : `Do ${match.rubbersToWin} wygranych gier. Wpisujesz tylko wynik setów, na przykład ${match.maxSets === 1 ? "1:0" : `${(match.maxSets + 1) / 2}:${(match.maxSets + 1) / 2 - 1}`}.`}</p>
      <article className="card grid">
        <h2>Skład</h2>
        <div className="grid cards">
          <SlotColumn title={teamLabel(match.teamABC, match.sourceABC)} slots={slotsABC} players={match.playersABC} lineup={lineup} onChange={(slot, playerId) => setLineup({ ...lineup, [slot]: playerId })} />
          <SlotColumn title={teamLabel(match.teamXYZ, match.sourceXYZ)} slots={slotsXYZ} players={match.playersXYZ} lineup={lineup} onChange={(slot, playerId) => setLineup({ ...lineup, [slot]: playerId })} />
        </div>
        <div className="actions">
          <button className="btn" type="button" disabled={!match.flags.lineup} onClick={() => void api<MatchDetail>(`/api/matches/${match.id}/lineup`, { method: "POST", body: JSON.stringify({ slots: lineup, expectedVersion: match.version, reason: reason || null }) }).then((next) => { remember(next); toast("Skład zapisany."); }).catch((caught) => toast(messageOf(caught), "error"))}>Zapisz skład</button>
          <button className="btn ghost" type="button" disabled={!match.flags.swap} onClick={() => void api<MatchDetail>(`/api/matches/${match.id}/swap`, { method: "POST", body: JSON.stringify({ expectedVersion: match.version }) }).then((next) => { remember(next); toast("Strony zamienione."); }).catch((caught) => toast(messageOf(caught), "error"))}>Zamień strony</button>
          <button className="btn ghost" type="button" disabled={!match.flags.start} onClick={() => void api<MatchDetail>(`/api/matches/${match.id}/start`, { method: "POST", body: JSON.stringify({ expectedVersion: match.version }) }).then(remember).catch((caught) => toast(messageOf(caught), "error"))}>Rozpocznij</button>
          <Link className="btn ghost" to={`/protokol/${match.id}`}>Drukuj</Link>
        </div>
        {!match.flags.lineup ? <p className="muted">Skład jest zamknięty po pierwszym wyniku albo przy braku uprawnień.</p> : null}
      </article>
      {match.rubbers.map((rubber) => {
        const playerABC = match.lineup[rubber.slotABC as Slot];
        const playerXYZ = match.lineup[rubber.slotXYZ as Slot];
        const off = rubber.status === "NOT_REQUIRED" || rubber.status === "PENDING" && rubber.sets.every((set) => set.status !== "PENDING" || match.rubbers.some((earlier) => earlier.order < rubber.order && earlier.status !== "COMPLETED" && earlier.status !== "NOT_REQUIRED"));
        return (
          <article key={rubber.id} className={rubber.status === "NOT_REQUIRED" ? "rubber dim" : "rubber"}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <strong>Gra {rubber.order}: {rubber.slotABC}–{rubber.slotXYZ}</strong>
              <span className="badge">{rubber.setsABC}:{rubber.setsXYZ} · {conditionLabel(rubber.condition)}</span>
            </div>
            <p className="muted">{playerABC ? `${playerABC.firstName} ${playerABC.lastName}` : rubber.slotABC} — {playerXYZ ? `${playerXYZ.firstName} ${playerXYZ.lastName}` : rubber.slotXYZ}</p>
            {match.enterSetPoints ? rubber.sets.map((set) => {
              const disabled = set.status === "NOT_REQUIRED" || rubber.status === "NOT_REQUIRED" || (!match.flags.score && !(match.flags.correct && set.status === "COMPLETED"));
              return (
                <div className="set-row" key={set.id}>
                  <span>Set {set.number}</span>
                  <input inputMode="numeric" className={focus?.rubberId === rubber.id && focus.number === set.number && focus.side === "abc" ? "on" : ""} disabled={disabled} value={valueOf(rubber.id, set.number, "abc", set.pointsABC)} onFocus={() => setFocus({ rubberId: rubber.id, number: set.number, side: "abc" })} onChange={(event) => setDrafts({ ...drafts, [draftKey(rubber.id, set.number, "abc")]: event.target.value.replace(/\D/g, "").slice(0, 2) })} />
                  <span>:</span>
                  <input inputMode="numeric" className={focus?.rubberId === rubber.id && focus.number === set.number && focus.side === "xyz" ? "on" : ""} disabled={disabled} value={valueOf(rubber.id, set.number, "xyz", set.pointsXYZ)} onFocus={() => setFocus({ rubberId: rubber.id, number: set.number, side: "xyz" })} onChange={(event) => setDrafts({ ...drafts, [draftKey(rubber.id, set.number, "xyz")]: event.target.value.replace(/\D/g, "").slice(0, 2) })} />
                  <button className="btn small" type="button" disabled={disabled || off && set.status !== "COMPLETED"} onClick={() => void saveSet(rubber.id, set.number, set.pointsABC != null)}>Zapisz</button>
                </div>
              );
            }) : (
              <div className="set-row">
                <span>Sety</span>
                <input inputMode="numeric" disabled={rubber.status === "NOT_REQUIRED" || off && rubber.status !== "COMPLETED" || (!match.flags.score && !(match.flags.correct && rubber.status === "COMPLETED"))} value={rubberDraft(rubber.id, "abc", rubber.setsABC, rubber.status === "COMPLETED")} onChange={(event) => setDrafts({ ...drafts, [`${rubber.id}:sets:abc`]: event.target.value.replace(/\D/g, "").slice(0, 1) })} />
                <span>:</span>
                <input inputMode="numeric" disabled={rubber.status === "NOT_REQUIRED" || off && rubber.status !== "COMPLETED" || (!match.flags.score && !(match.flags.correct && rubber.status === "COMPLETED"))} value={rubberDraft(rubber.id, "xyz", rubber.setsXYZ, rubber.status === "COMPLETED")} onChange={(event) => setDrafts({ ...drafts, [`${rubber.id}:sets:xyz`]: event.target.value.replace(/\D/g, "").slice(0, 1) })} />
                <button className="btn small" type="button" disabled={rubber.status === "NOT_REQUIRED" || off && rubber.status !== "COMPLETED" || (!match.flags.score && !(match.flags.correct && rubber.status === "COMPLETED"))} onClick={() => void saveRubber(rubber.id, rubber.status === "COMPLETED")}>Zapisz</button>
              </div>
            )}
          </article>
        );
      })}
      {match.enterSetPoints ? (
      <div className="keypad" aria-label="Klawiatura wyników">
        {["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "C"].map((digit) => (
          <button key={digit} type="button" onClick={() => (digit.length === 2 ? setDrafts((current) => focus ? { ...current, [draftKey(focus.rubberId, focus.number, focus.side)]: digit } : current) : writeDigit(digit))}>{digit === "C" ? "Czyść" : digit}</button>
        ))}
      </div>
      ) : null}
      <article className="card grid">
        <label className="field">Powód korekty albo walkoweru<textarea value={reason} onChange={(event) => setReason(event.target.value)} /></label>
        {confirmDependents ? <Banner>Potwierdzenie anulowania późniejszych wyników jest włączone dla następnego zapisu.</Banner> : null}
        {lockedIds.length > 0 ? <Banner>Kontrolowana korekta obejmie {lockedIds.length} mecz(e) drabinki.</Banner> : null}
        <div className="actions">
          <button className="btn danger" type="button" disabled={!match.flags.walkover} onClick={() => setWalkover(walkover === "ABC" ? "" : "ABC")}>Walkower ABC</button>
          <button className="btn danger" type="button" disabled={!match.flags.walkover} onClick={() => setWalkover(walkover === "XYZ" ? "" : "XYZ")}>Walkower XYZ</button>
          <label className="check"><input type="checkbox" checked={partial} onChange={(event) => setPartial(event.target.checked)} /> Przerwany mecz, zostaw rozegrane sety</label>
        </div>
        {walkover ? (
          <button
            className="btn danger"
            type="button"
            onClick={() => void api<MatchDetail>(`/api/matches/${match.id}/walkover`, { method: "POST", body: JSON.stringify({ losingSide: walkover, reason, expectedVersion: match.version, acknowledgePartial: partial }) }).then((next) => { setMatch(next); toast("Walkower zapisany."); }).catch((caught) => { if (caught instanceof ApiError && caught.code === "PARTIAL") setPartial(true); toast(messageOf(caught), "error"); })}
          >
            Potwierdź walkower strony {walkover}
          </button>
        ) : null}
      </article>
    </section>
  );
}

function SlotColumn({ title, slots, players, lineup, onChange }: { title: string; slots: readonly Slot[]; players: Player[]; lineup: Record<Slot, string>; onChange: (slot: Slot, playerId: string) => void }) {
  return (
    <div className="grid">
      <h3>{title}</h3>
      {slots.map((slot) => (
        <label key={slot} className="field">
          {slot}
          <select value={lineup[slot]} onChange={(event) => onChange(slot, event.target.value)}>
            <option value="">wybierz zawodnika</option>
            {players.map((player) => (
              <option key={player.id} value={player.id} disabled={!player.eligible && lineup[slot] !== player.id}>
                {player.lastName} {player.firstName}{player.eligible ? "" : " (nie gra)"}
              </option>
            ))}
          </select>
        </label>
      ))}
    </div>
  );
}
