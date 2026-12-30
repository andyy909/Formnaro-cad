// One profile-wide comparison round. Reserve before dispatch, including on
// failures. A crash leaves the reservation in place until an explicit reset.
const key = 'formnaro.lab.cell.v27';
export const newCellRound = () => ({ id: crypto.randomUUID(), used: 0, eur: 0, runs: [] });
export function cellRound(storage = localStorage) {
  const raw = storage.getItem(key);
  return raw ? JSON.parse(raw) : null;
}
export function resetCellRound(storage = localStorage) {
  const r = newCellRound();
  storage.setItem(key, JSON.stringify(r));
  return r;
}
export function cellBudget({ storage = localStorage, rate, price, model, run, seed, effort }) {
  const euro = rate?.usdPerEur;
  if (!(euro > 0) || ![price?.input, price?.output].every((n) => Number.isFinite(n) && n >= 0))
    throw Error('R6-Vergleich benötigt Preis und Euro-Wechselkurs.');
  // Forecast from the compact request and a short answer. Subscription output
  // cannot be capped, so only the request count is a hard limit.
  const forecast = (price.input * 4800 + price.output * 330) / 1000000 / euro;
  let round;
  function before() {
    const r = cellRound(storage) ?? newCellRound();
    const fail = (msg) => {
      throw Object.assign(Error(msg), { code: 'CELL_BUDGET' });
    };
    if (round && round !== r.id) fail('Runde gewechselt.');
    if (r.pending || r.stopped) fail('Verbrauch offen. Neue Runde ausdrücklich starten.');
    if (r.used >= 8 || r.eur + forecast > 0.25) fail('Rundenbudget ausgeschöpft.');
    if (r.runs.some((s) => s.seed !== seed || s.effort !== effort)) fail('Gleiche Variante und Denkstufe wählen.');
    if (!r.runs.some((s) => s.run === run)) {
      if (r.runs.length >= 2 || r.runs.some((s) => s.model === model)) fail('Modell schon geprüft oder Runde beendet.');
      r.runs.push({ model, run, seed, effort, calls:0 });
    }
    round = r.id;
    const current=r.runs.find(s=>s.run===run);
    if(current.calls>=4)fail('Vier Aufrufe für dieses Modell verbraucht.');
    current.calls++;
    r.used++;
    r.pending = run;
    storage.setItem(key, JSON.stringify(r));
  }
  function after(usage) {
    const r = cellRound(storage);
    if (!r || r.id !== round || r.pending !== run) return;
    delete r.pending;
    const usd = usage?.estimatedCostUSD?.max;
    if (usage?.benchmarkModelRequests !== 1 || !Number.isFinite(usd) || usd < 0) r.stopped = true;
    else r.eur += usd / euro;
    storage.setItem(key, JSON.stringify(r));
  }
  return { before, after };
}
