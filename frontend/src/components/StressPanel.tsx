"use client";

import { useEffect, useRef, useState } from "react";

import { api } from "@/lib/api";
import { formatAmount, formatDate } from "@/lib/format";
import {
  COVENANT_LABELS,
  type CovenantKind,
  type CovenantRun,
  type CovenantStress,
  type StressDriver,
  type StressStatus,
} from "@/lib/types";

type Scenario = Record<StressDriver, number>; // whole percent

const NO_CHANGE: Scenario = { ebitda: 0, borrowings: 0, interest: 0, cash: 0 };
const DRIVERS: { key: StressDriver; label: string; hint: string; min: number; max: number }[] = [
  { key: "ebitda", label: "Trading EBITDA", hint: "before add-backs", min: -100, max: 100 },
  { key: "borrowings", label: "Borrowings", hint: "a rise is borrowed and spent", min: -100, max: 200 },
  { key: "interest", label: "Interest cost", hint: "does not follow borrowings", min: -100, max: 200 },
  { key: "cash", label: "Cash", hint: "a fall is cash spent", min: -100, max: 200 },
];
const DRIVER_LABEL = Object.fromEntries(DRIVERS.map((d) => [d.key, d.label])) as Record<StressDriver, string>;
const FIGURE_LABEL = { ebitda: "Covenant EBITDA", net_debt: "Net debt", interest: "Interest", cash: "Cash" };
const PILL: Record<StressStatus, string> = {
  pass: "pill-ok", warning: "pill-warn", breach: "pill-bad", undetermined: "pill-warn", not_tested: "",
};
const WORD: Record<StressStatus, string> = {
  pass: "Pass", warning: "Warning", breach: "Breach", undetermined: "Needs input", not_tested: "Not tested",
};
const MARK: Record<StressStatus, string> = { pass: "", warning: "!", breach: "×", undetermined: "?", not_tested: "" };

export function percent(change: number, digits = 0): string {
  const text = Math.abs(change).toFixed(digits);
  return `${change > 0 ? "+" : change < 0 ? "−" : ""}${text}%`;
}

/** What one driver alone can do to one covenant, in words. The server found the exact step. */
export function breakSentence(p: CovenantStress["break_points"][number]): string {
  if (p.state === "undetermined") return "Cannot be tested until its input is confirmed";
  const change = p.change === null ? null : Number(p.change) * 100;
  if (p.state === "holds") return change === null ? "No breach within the range tested" : `Holds to ${percent(change, 2)}`;
  return change === null ? "Cannot cure it alone within the range tested" : `Cured at ${percent(change, 2)}`;
}

/** Try changes to one tested quarter. The server re-runs the agreement's own tests; nothing is saved. */
export function StressPanel({ documentId, run }: { documentId: string; run: CovenantRun }) {
  const tested = run.test_dates.filter((t) => t.results.length).map((t) => t.period_end);
  const [period, setPeriod] = useState<string | null>(null);
  const [scenario, setScenario] = useState<Scenario>(NO_CHANGE);
  const [down, setDown] = useState<Exclude<StressDriver, "ebitda">>("borrowings");
  const [out, setOut] = useState<CovenantStress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const on = period && tested.includes(period) ? period : tested[tested.length - 1];

  useEffect(() => {
    if (!on) return;
    const request = ++latest.current; // a slow answer to an older position must not replace a newer one
    const timer = setTimeout(async () => {
      try {
        const fractions = Object.fromEntries(
          DRIVERS.map((d) => [d.key, (scenario[d.key] / 100).toFixed(2)]),
        ) as Record<StressDriver, string>;
        const result = await api.covenantStress(documentId, { period_end: on, ...fractions, down });
        if (request === latest.current) {
          setOut(result);
          setError(null);
        }
      } catch (e) {
        if (request === latest.current) {
          setOut(null); // never leave figures on screen that do not match the sliders
          setError((e as Error).message);
        }
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [documentId, on, scenario, down, run]);

  useEffect(() => () => void latest.current++, []);

  if (!on) return null;
  const changed = DRIVERS.some((d) => scenario[d.key] !== 0);

  return (
    <section className="card stress" aria-label="Covenant stress test">
      <div className="term-head">
        <span className="term-label">Stress test</span>
        <span className="pill pill-manual">What-if · nothing is saved</span>
      </div>
      <div className="stress-head">
        <select className="input" aria-label="Quarter to stress" value={on} onChange={(e) => setPeriod(e.target.value)}>
          {tested.map((d) => (
            <option key={d} value={d}>{formatDate(d)}</option>
          ))}
        </select>
        <button className="btn btn-sm" type="button" disabled={!changed} onClick={() => setScenario(NO_CHANGE)}>
          Reset
        </button>
      </div>

      <div className="stress-sliders">
        {DRIVERS.map((d) => (
          <label key={d.key} className="stress-slider">
            <span>
              {d.label} <span className="faint">{d.hint}</span>
            </span>
            <b className="num">{percent(scenario[d.key])}</b>
            <input
              type="range" min={d.min} max={d.max} step={1} value={scenario[d.key]} aria-label={d.label}
              aria-valuetext={percent(scenario[d.key])}
              onChange={(e) => setScenario((s) => ({ ...s, [d.key]: Number(e.target.value) }))}
            />
          </label>
        ))}
      </div>

      {error && <div className="error-banner">{error}</div>}
      {out && (
        <>
          <div className="stress-results" aria-live="polite">
            {out.results.map((r) => (
              <div key={r.kind} className="stress-result" data-status={r.status}>
                <div className="term-head">
                  <span className="term-label">{COVENANT_LABELS[r.kind]}</span>
                  <span className={`pill ${PILL[r.status]}`}>{WORD[r.status]}</span>
                </div>
                <div className="workings-value">
                  {shown(r.kind, r.value, r.status)}
                  <span className="muted">
                    {" "}{r.kind === "leverage" ? "at most" : "at least"} {shown(r.kind, r.threshold, "pass")}
                  </span>
                </div>
                <div className="faint">Recorded: {shown(r.kind, r.base_value, r.base_status)} · {WORD[r.base_status]}</div>
                {r.note && <div className="term-note">{r.note}</div>}
                <ul className="stress-breaks">
                  {out.break_points.filter((p) => p.kind === r.kind).map((p) => (
                    <li key={p.driver}>
                      <span className="muted">{DRIVER_LABEL[p.driver]} alone</span>
                      <span className="num">{breakSentence(p)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>

          <table className="workings-table">
            <thead>
              <tr><th>Figure</th><th>Recorded</th><th>What-if</th></tr>
            </thead>
            <tbody>
              {out.figures.map((f) => (
                <tr key={f.key}>
                  <td>{FIGURE_LABEL[f.key]}</td>
                  <td className="num">{formatAmount(f.base)}</td>
                  <td className="num">{formatAmount(f.stressed)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="stress-head">
            <span className="term-label">Heat map: EBITDA against</span>
            <select className="input" aria-label="Heat map driver" value={down}
              onChange={(e) => setDown(e.target.value as typeof down)}>
              {DRIVERS.filter((d) => d.key !== "ebitda").map((d) => (
                <option key={d.key} value={d.key}>{d.label}</option>
              ))}
            </select>
          </div>
          <HeatMap out={out} scenario={scenario} onPick={(changes) => setScenario((s) => ({ ...s, ...changes }))} />
          <p className="term-note">
            {out.grid.curing
              ? "The quarter is recorded in breach, so the map shows what would cure it. "
              : "The map shows how far it can go before a breach. "}
            Each cell is the worst covenant at that combination, with the other sliders as set. Click one to load it.
            {run.terms.springing_usage !== null && " Extra borrowings count as drawn on the revolver, up to the commitment."}
          </p>
        </>
      )}
    </section>
  );
}

function shown(kind: CovenantKind, value: string | null, status: StressStatus): string {
  if (value === null) return status === "not_tested" || status === "undetermined" ? "–" : "n/m";
  return kind === "min_liquidity" ? formatAmount(value) : `${Number(value).toFixed(2)}x`;
}

function HeatMap({ out, scenario, onPick }: {
  out: CovenantStress; scenario: Scenario; onPick: (changes: Partial<Scenario>) => void;
}) {
  const { grid } = out;
  const whole = (step: string) => Math.round(Number(step) * 100);
  return (
    <div className="heat-scroll">
      <table className="heat">
        <thead>
          <tr>
            <th scope="col">{DRIVER_LABEL[grid.down]}</th>
            {grid.across_steps.map((a) => <th key={a} scope="col" className="num">{percent(whole(a))}</th>)}
          </tr>
        </thead>
        <tbody>
          {grid.down_steps.map((b, row) => (
            <tr key={b}>
              <th scope="row" className="num">{percent(whole(b))}</th>
              {grid.across_steps.map((a, column) => {
                const status = grid.cells[row][column];
                const here = scenario.ebitda === whole(a) && scenario[grid.down] === whole(b);
                const label = `EBITDA ${percent(whole(a))}, ${DRIVER_LABEL[grid.down].toLowerCase()} ${percent(whole(b))}: ${WORD[status]}`;
                return (
                  <td key={a}>
                    <button type="button" className="heat-cell" data-status={status} aria-pressed={here}
                      aria-label={label} title={label}
                      onClick={() => onPick({ ebitda: whole(a), [grid.down]: whole(b) })}>
                      {MARK[status]}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
