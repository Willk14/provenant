import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { breakSentence, StressPanel } from "@/components/StressPanel";
import { api } from "@/lib/api";
import type { CovenantRun, CovenantStress } from "@/lib/types";

vi.mock("@/lib/api", () => ({ api: { covenantStress: vi.fn() } }));

const run = {
  terms: { springing_usage: null },
  test_dates: [{ period_end: "2026-12-31", results: [{}] }, { period_end: "2027-03-31", results: [] }],
} as unknown as CovenantRun;

const answer = (status: "pass" | "breach", value: string): CovenantStress => ({
  period_end: "2026-12-31",
  tested_dates: ["2026-12-31"],
  figures: [{ key: "ebitda", base: "300000000", stressed: "225000000" }],
  results: [{ kind: "leverage", threshold: "3.50", base_status: "pass", base_value: "2.8", status, value, note: "" }],
  break_points: [{ kind: "leverage", driver: "ebitda", state: "holds", change: "-0.2000" }],
  grid: { down: "borrowings", curing: false, across_steps: ["-0.25", "0"], down_steps: ["0", "0.1"], cells: [["breach", "pass"], ["breach", "warning"]] },
});

describe("StressPanel", () => {
  beforeEach(() => void vi.mocked(api.covenantStress).mockReset());
  afterEach(cleanup);

  it("sends the slider as an exact fraction and shows the server's result", async () => {
    vi.mocked(api.covenantStress).mockResolvedValueOnce(answer("pass", "2.8")).mockResolvedValue(answer("breach", "3.7333"));
    render(<StressPanel documentId="d" run={run} />);
    await screen.findByText("Holds to −20.00%");
    fireEvent.change(screen.getByRole("slider", { name: "Trading EBITDA" }), { target: { value: "-25" } });
    await screen.findByText("Breach");
    expect(screen.getByText("3.73x")).toBeTruthy();
    expect(api.covenantStress).toHaveBeenLastCalledWith("d", {
      period_end: "2026-12-31", ebitda: "-0.25", borrowings: "0.00", interest: "0.00", cash: "0.00", down: "borrowings",
    });
  });

  it("loads a heat map cell into the sliders", async () => {
    vi.mocked(api.covenantStress).mockResolvedValue(answer("pass", "2.8"));
    render(<StressPanel documentId="d" run={run} />);
    fireEvent.click(await screen.findByRole("button", { name: "EBITDA −25%, borrowings +10%: Breach" }));
    expect((screen.getByRole("slider", { name: "Borrowings" }) as HTMLInputElement).value).toBe("10");
    await waitFor(() => expect(api.covenantStress).toHaveBeenLastCalledWith("d", expect.objectContaining({ ebitda: "-0.25", borrowings: "0.10" })));
  });

  it("ignores a late answer to an older slider position, and clears figures on an error", async () => {
    let slow: (value: CovenantStress) => void = () => {};
    vi.mocked(api.covenantStress)
      .mockReturnValueOnce(new Promise((resolve) => { slow = resolve; }))
      .mockRejectedValueOnce(new Error("terms changed"));
    render(<StressPanel documentId="d" run={run} />);
    await waitFor(() => expect(api.covenantStress).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole("slider", { name: "Cash" }), { target: { value: "-50" } });
    await screen.findByText("terms changed");
    slow(answer("pass", "2.8"));
    await Promise.resolve();
    expect(screen.queryByText("2.80x")).toBeNull();
  });

  it("says what a break point means", () => {
    const base = { kind: "leverage", driver: "ebitda" } as const;
    expect(breakSentence({ ...base, state: "cure", change: "0.1200" })).toBe("Cured at +12.00%");
    expect(breakSentence({ ...base, state: "holds", change: null })).toBe("No breach within the range tested");
    expect(breakSentence({ ...base, state: "undetermined", change: null })).toContain("Cannot be tested");
  });
});
