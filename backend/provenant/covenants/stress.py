"""Covenant stress tests: the engine's own tests on changed figures. What-if only; nothing here is a result.

Each driver moves by a fraction of its own size. The agreement's rules are re-run on the changed figures, not
scaled: an EBITDA fall is a fall in trading EBITDA (before add-backs), so an add-back cap shrinks with it.

- EBITDA: revenue less operating expenses, before the agreement's adjustments.
- Borrowings: a rise is money borrowed and spent, so cash does not move. Under a springing covenant it counts as
  drawn on the revolver, up to the commitment; a fall never lowers the drawn amount, so it cannot switch the test off.
- Interest: the agreement's interest. Extra borrowings do not raise it by themselves.
- Cash: less cash raises net debt and lowers liquidity.
"""
from collections.abc import Sequence
from dataclasses import dataclass, replace
from decimal import Decimal
from enum import StrEnum

from provenant.core.money import ZERO
from provenant.covenants.engine import (
    Adjustment,
    Category,
    Covenant,
    Figures,
    FrozenLease,
    Kind,
    Result,
    Terms,
    adjust,
    apply_at_date,
)


class Driver(StrEnum):
    EBITDA = "ebitda"
    BORROWINGS = "borrowings"
    INTEREST = "interest"
    CASH = "cash"


# The furthest each driver may move, as a fraction: down, up.
RANGE = {
    Driver.EBITDA: (Decimal(-1), Decimal(3)),
    Driver.BORROWINGS: (Decimal(-1), Decimal(3)),
    Driver.INTEREST: (Decimal(-1), Decimal(3)),
    Driver.CASH: (Decimal(-1), Decimal(3)),
}
WORSE_WHEN_LOWER = frozenset({Driver.EBITDA, Driver.CASH})
# The drivers each covenant reads; the others cannot move it.
READS = {
    Kind.LEVERAGE: (Driver.EBITDA, Driver.BORROWINGS, Driver.CASH),
    Kind.INTEREST_COVER: (Driver.EBITDA, Driver.INTEREST),
    Kind.MIN_LIQUIDITY: (Driver.CASH,),
}
STEP = Decimal("0.0001")  # break points are found to 0.01%
SEVERITY = {"not_tested": 0, "pass": 0, "warning": 1, "undetermined": 2, "breach": 3}


@dataclass(frozen=True)
class Scenario:
    ebitda: Decimal = ZERO
    borrowings: Decimal = ZERO
    interest: Decimal = ZERO
    cash: Decimal = ZERO

    def __post_init__(self) -> None:
        for d in Driver:
            low, high = RANGE[d]
            if not low <= self.of(d) <= high:
                raise ValueError(f"the {d.value} change must be between {low * 100:.0f}% and {high * 100:.0f}%")

    def of(self, driver: Driver) -> Decimal:
        return getattr(self, driver.value)

    def having(self, driver: Driver, change: Decimal) -> "Scenario":
        return replace(self, **{driver.value: change})


@dataclass(frozen=True)
class Subject:
    """One test date to stress: its figures before adjustments, and the confirmed facts the engine uses."""

    terms: Terms
    figures: Figures
    drawn: Decimal | None = None
    adjustments: Sequence[Adjustment] = ()
    leases: Sequence[FrozenLease] = ()
    lease_problem: str | None = None


@dataclass(frozen=True)
class Outcome:
    figures: Figures  # under the agreement's definitions
    drawn: Decimal | None
    results: tuple[Result, ...]

    @property
    def worst(self) -> str:
        return max((r.status for r in self.results), key=lambda s: SEVERITY[s])


@dataclass(frozen=True)
class BreakPoint:
    """How far one driver alone can move, the rest of the scenario held.

    holds: complies now; `change` is the furthest adverse change that still complies, None if none breaches.
    cure: breaches now; `change` is the smallest favourable change that complies, None if none does.
    undetermined: the covenant cannot be tested at all, so no point is claimed."""

    kind: Kind
    driver: Driver
    state: str  # holds | cure | undetermined
    change: Decimal | None


def _figures(x: Subject, scenario: Scenario) -> tuple[Figures, Decimal | None, str | None]:
    t = x.figures.totals
    reported = t[Category.REVENUE] - t[Category.OPERATING_EXPENSES]
    borrowed = abs(t[Category.BORROWINGS]) * scenario.borrowings
    moved = replace(x.figures, totals={
        **t,
        Category.OPERATING_EXPENSES: t[Category.OPERATING_EXPENSES] - abs(reported) * scenario.ebitda,
        Category.BORROWINGS: t[Category.BORROWINGS] + borrowed,
        Category.CASH: t[Category.CASH] + abs(t[Category.CASH]) * scenario.cash,
    })
    # A problem is judged on the recorded figures: a what-if must not create or hide one.
    _, problem = adjust(x.figures, x.terms, x.adjustments, x.leases, x.lease_problem)
    f, _ = adjust(moved, x.terms, x.adjustments, x.leases, x.lease_problem)
    f = replace(f, totals={**f.totals, Category.INTEREST_EXPENSE:
                           f.totals[Category.INTEREST_EXPENSE] + abs(f.interest) * scenario.interest})
    drawn = x.drawn
    if drawn is not None and borrowed > 0 and x.terms.revolver_commitment is not None:
        drawn = max(drawn, min(drawn + borrowed, x.terms.revolver_commitment))
    return f, drawn, problem


def outcome(x: Subject, scenario: Scenario) -> Outcome:
    f, drawn, problem = _figures(x, scenario)
    return Outcome(f, drawn, tuple(apply_at_date(c, f, x.terms, drawn, problem) for c in x.terms.covenants))


def break_point(x: Subject, covenant: Covenant, driver: Driver, scenario: Scenario) -> BreakPoint:
    """Every covenant only gets worse as a driver moves its adverse way, so bisection finds the exact step."""

    def status(steps: int, sign: int) -> str:
        f, drawn, problem = _figures(x, scenario.having(driver, sign * steps * STEP))
        return apply_at_date(covenant, f, x.terms, drawn, problem).status

    now = status(0, 1)
    if now == "undetermined":
        return BreakPoint(covenant.kind, driver, "undetermined", None)
    low, high = RANGE[driver]
    adverse = -1 if driver in WORSE_WHEN_LOWER else 1
    breached = now == "breach"
    sign = -adverse if breached else adverse
    last = int((high if sign > 0 else -low) / STEP)
    state = "cure" if breached else "holds"
    if (status(last, sign) == "breach") == breached:
        return BreakPoint(covenant.kind, driver, state, None)  # nothing in range changes the answer
    same, changed = 0, last
    while changed - same > 1:
        middle = (same + changed) // 2
        if (status(middle, sign) == "breach") == breached:
            same = middle
        else:
            changed = middle
    return BreakPoint(covenant.kind, driver, state, sign * (changed if breached else same) * STEP)


def break_points(x: Subject, scenario: Scenario) -> list[BreakPoint]:
    return [break_point(x, c, d, scenario) for c in x.terms.covenants for d in READS[c.kind]]


def grid(x: Subject, scenario: Scenario, across: Driver, across_steps: Sequence[Decimal],
         down: Driver, down_steps: Sequence[Decimal]) -> list[list[str]]:
    """The worst status at each combination of two drivers, rows by `down`, the other drivers as in the scenario."""
    return [[outcome(x, scenario.having(across, a).having(down, b)).worst for a in across_steps] for b in down_steps]
