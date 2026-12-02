import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { labelStatus, placeLabel, playerName, teamLabel, type Bundle, type MatchSummary, type Tournament } from "./api";
import { useToastedError } from "./bits";

type PublicMatch = MatchSummary;
type PublicState = {
  tournament: Tournament | null;
  categories: Array<{ id: string; name: string; status: string }>;
  matches: PublicMatch[];
  tables: Array<{ id: string; name: string }>;
  standings: Array<{ categoryId: string; bundle: Bundle }>;
  publishPlayerNames: boolean;
};

export function PublicBoard() {
  const [state, setState] = useState<PublicState | null>(null);
  const [error, setError] = useState<string | null>(null);
  useToastedError(error);

  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const response = await fetch("/api/public/state");
        const data = (await response.json()) as PublicState;
        if (alive) {
          setState(data);
          setError(response.ok ? null : "Tablica jest chwilowo niedostępna");
        }
      } catch {
        if (alive) setError("Brak połączenia z serwerem turnieju");
      }
    }
    void load();
    const timer = window.setInterval(() => void load(), 8000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const live = state?.matches.filter((match) => match.status === "IN_PROGRESS" && match.players?.now) ?? [];

  return (
    <main className="public">
      <section className="hero">
        <p className="kicker">Tenis stołowy · ABC–XYZ</p>
        <h1>{state?.tournament?.name ?? "Turniej drużynowy"}</h1>
        <p>{state?.tournament?.date ?? "Data zostanie podana"} · {state?.tournament ? labelStatus(state.tournament.status) : "oczekiwanie"}</p>
        <div className="actions" style={{ marginTop: 16 }}>
          <Link className="btn" to="/logowanie">Panel organizatora</Link>
        </div>
      </section>
      <section className="grid cards">
        <article className="card">
          <h2>Na stołach</h2>
          {live.length === 0 ? <p className="muted">W tej chwili żaden mecz nie jest w toku.</p> : live.map((match) => <PublicMatchRow key={match.id} match={match} showNames={Boolean(state?.publishPlayerNames)} live />)}
        </article>
        <article className="card">
          <h2>Stoły</h2>
          {(state?.tables ?? []).map((table) => {
            const match = pairOnTable(state?.matches ?? [], table.id);
            return (
              <div key={table.id} className="table-slot">
                <strong>{table.name}</strong>
                {match ? <PlayerBlock match={match} showNames={Boolean(state?.publishPlayerNames)} /> : <div className="muted">wolny</div>}
              </div>
            );
          })}
        </article>
      </section>
      {state?.standings.map((entry) => {
        const category = state.categories.find((item) => item.id === entry.categoryId);
        return (
          <section key={entry.categoryId} className="card">
            <h2>{category?.name ?? "Kategoria"}</h2>
            {entry.bundle.groups.map((group) => (
              <div key={group.id} style={{ marginTop: 12 }}>
                <h3>Grupa {group.code} {group.standings.provisional ? <span className="badge">prowizorycznie</span> : null}</h3>
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Miejsce</th><th>Drużyna</th><th>Pkt</th><th>Pojedynki</th><th>Sety</th></tr></thead>
                    <tbody>
                      {group.standings.rows.map((row) => (
                        <tr key={row.teamId} className={row.advances ? "advance" : ""}>
                          <td>{placeLabel(row.placeFrom, row.placeTo)}</td>
                          <td>{row.teamName}</td>
                          <td>{row.classificationPoints}</td>
                          <td>{row.rubbersFor}:{row.rubbersAgainst}</td>
                          <td>{row.setsFor}:{row.setsAgainst}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </section>
        );
      })}
    </main>
  );
}

function PublicMatchRow({ match, showNames, live = false }: { match: PublicMatch; showNames: boolean; live?: boolean }) {
  return (
    <div className="match-row">
      <span className="muted">{match.tableName ?? "stół"}{live ? <> <span className="badge live">trwa</span></> : null}</span>
      <PlayerBlock match={match} showNames={showNames} />
      <strong className="score">{match.scoreABC == null ? "–" : `${match.scoreABC}:${match.scoreXYZ}`}</strong>
    </div>
  );
}

function pairOnTable(matches: PublicMatch[], tableId: string) {
  return matches.find((match) => match.tableId === tableId && match.status === "IN_PROGRESS" && match.players?.now);
}

function PlayerBlock({ match, showNames }: { match: PublicMatch; showNames: boolean }) {
  const pair = match.players?.now;
  return (
    <span>
      {showNames && pair ? <span className="pair-title">{playerName(pair.abc)} — {playerName(pair.xyz)}</span> : null}
      <span className="muted">
        {pair ? `${pair.abc.slot}–${pair.xyz.slot} · ` : ""}
        {teamLabel(match.teamABC, match.sourceABC)} — {teamLabel(match.teamXYZ, match.sourceXYZ)}
        {" · "}{match.categoryName}
      </span>
    </span>
  );
}
