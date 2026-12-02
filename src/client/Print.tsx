import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, teamLabel, type MatchDetail, type Tournament } from "./api";
import { messageOf, useToast } from "./bits";

export function PrintProtocol() {
  const { id = "" } = useParams();
  const toast = useToast();
  const [match, setMatch] = useState<MatchDetail | null>(null);
  const [name, setName] = useState("Turniej");
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    void Promise.all([
      api<MatchDetail>(`/api/matches/${id}`),
      api<{ tournament: Tournament | null }>("/api/public/state"),
    ])
      .then(([detail, state]) => {
        setMatch(detail);
        setName(state.tournament?.name ?? "Turniej");
      })
      .catch((caught) => {
        setMissing(true);
        toast(messageOf(caught), "error");
      });
  }, [id]);

  if (!match) return <main className="public"><p>{missing ? "Nie udało się wczytać protokołu." : "Wczytuję protokół…"}</p></main>;

  return (
    <main className="sheet">
      <div className="actions no-print" style={{ marginBottom: 12 }}>
        <button className="btn" type="button" onClick={() => window.print()}>Drukuj</button>
        <Link className="btn ghost" to={`/app/mecz/${match.id}`}>Wróć</Link>
      </div>
      <p>{name} · {match.categoryName} · mecz {match.number}</p>
      <h1>{teamLabel(match.teamABC, match.sourceABC)} — {teamLabel(match.teamXYZ, match.sourceXYZ)}</h1>
      <p>Wynik: {match.scoreABC == null ? "—" : `${match.scoreABC}:${match.scoreXYZ}`} · {match.tableName ?? "stół nieprzypisany"}</p>
      <table>
        <thead>
          <tr><th>Gra</th><th>ABC</th><th>XYZ</th><th>Sety</th></tr>
        </thead>
        <tbody>
          {match.rubbers.map((rubber) => {
            const left = match.lineup[rubber.slotABC as "A"];
            const right = match.lineup[rubber.slotXYZ as "X"];
            return (
              <tr key={rubber.id}>
                <td>{rubber.order}. {rubber.slotABC}–{rubber.slotXYZ}</td>
                <td>{left ? `${left.lastName} ${left.firstName}` : ""}</td>
                <td>{right ? `${right.lastName} ${right.firstName}` : ""}</td>
                <td>
                  {match.enterSetPoints
                    ? `${rubber.sets.filter((set) => set.pointsABC != null && set.status === "COMPLETED").map((set) => `${set.pointsABC}:${set.pointsXYZ}`).join("  ") || "—"} (${rubber.setsABC}:${rubber.setsXYZ})`
                    : rubber.status === "COMPLETED" ? `${rubber.setsABC}:${rubber.setsXYZ}` : "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {match.walkoverReason ? <p>Walkower: {match.walkoverReason}</p> : null}
    </main>
  );
}
