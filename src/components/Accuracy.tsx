import acc from "../data/accuracy.json";

/** Backtest on recorded NTES data (scripts/backtest.mts → src/data/accuracy.json). */
export default function Accuracy() {
  const o = acc.overall;
  const buckets = acc.buckets.filter((b) => b.n > 0);
  return (
    <section className="accuracy" aria-labelledby="acc-h">
      <div>
        <h2 id="acc-h">Tested on real fog-season data</h2>
        <p className="muted">
          We replayed {acc.points} moments from {acc.runs} real runs of {acc.trains} trains ({acc.dataFrom} to {acc.dataTo}) and
          compared each estimate with when the train really arrived.
        </p>
        <div className="acc-big">
          <div>
            <span className="n">{Math.round(o.fogMae)}</span>
            <span className="u">min</span>
            <span className="l">Fog Mode's average error</span>
          </div>
          <div className="muted-num">
            <span className="n">{Math.round(o.ntesMae)}</span>
            <span className="u">min</span>
            <span className="l">NTES's average error</span>
          </div>
        </div>
        <p className="muted small">
          On "will I make a train 10 to 45 min after mine?" calls, Fog Mode was right {Math.round(acc.connection.all.fogRightPct)}% of the
          time and NTES {Math.round(acc.connection.all.ntesRightPct)}%.
        </p>
      </div>
      <div>
        <table className="acc-table">
          <caption className="sr-only">Average error in minutes by time before arrival</caption>
          <thead>
            <tr>
              <th scope="col">Before arrival</th>
              <th scope="col">Fog Mode</th>
              <th scope="col">NTES</th>
              <th scope="col">Fog Mode closer</th>
            </tr>
          </thead>
          <tbody>
            {buckets.map((b) => (
              <tr key={b.label}>
                <th scope="row">{b.label.replace(" before arrival", "")}</th>
                <td>{Math.round(b.fogMae ?? 0)} min</td>
                <td>{Math.round(b.ntesMae ?? 0)} min</td>
                <td>{Math.round((b.fogBetterShare ?? 0) * 100)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">
          Honest limits: about 10 hours of recordings from one mild fog night, so points from the same run are linked. In the last
          hour NTES is as good or slightly better. <a href="https://github.com/Sarcastic-Soul/fog-mode/blob/main/docs/accuracy.md">Full method and caveats</a>.
        </p>
      </div>
    </section>
  );
}
