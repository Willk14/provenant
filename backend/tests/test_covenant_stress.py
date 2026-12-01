"""Stress tests re-run the engine on changed figures. STEADY at 31 Dec 2026, in millions: LTM revenue 4 x 300 = 1,200,
opex 4 x 225 = 900, so EBITDA 300; borrowings 900 + leases 60 - cash 120 = net debt 840; interest 4 x 18 = 72."""
from datetime import date
from decimal import Decimal

import pytest

from provenant.covenants import Covenant, Kind, Terms, figures
from provenant.covenants.engine import Adjustment, FrozenLease
from provenant.covenants.stress import Driver, Scenario, Subject, break_point, break_points, grid, outcome
from tests.test_api import OTHER_FIRM, PREPARER
from tests.test_covenant_engine import COVENANTS, M, STEADY
from tests.test_covenants_api import QUARTERS, tb_csv, upload_agreement, upload_tb, verify_all
from tests.test_covenants_api import STEADY as STEADY_CSV
from tests.test_covenants_api import WEAK as WEAK_CSV

D = Decimal
DEC = date(2026, 12, 31)


def subject(covenants=COVENANTS, drawn=None, adjustments=(), leases=(), **terms) -> Subject:
    return Subject(Terms(covenants, DEC, 45, **terms), figures({t.period_end: t for t in STEADY}, DEC), drawn,
                   adjustments, leases)


def point(x, kind, driver, scenario=Scenario()):
    return break_point(x, next(c for c in x.terms.covenants if c.kind is kind), driver, scenario)


def test_no_change_gives_the_engines_own_results():
    o = outcome(subject(), Scenario())
    by_kind = {r.covenant.kind: r for r in o.results}
    assert by_kind[Kind.LEVERAGE].value == D("2.8")  # 840 / 300
    assert by_kind[Kind.INTEREST_COVER].value == D(300) / D(72)
    assert by_kind[Kind.MIN_LIQUIDITY].value == 120 * M
    assert o.worst == "warning"  # interest cover is within 10% of 4.00x


def test_each_driver_moves_the_figures_it_should():
    o = outcome(subject(), Scenario(ebitda=D("-0.10"), borrowings=D("0.10"), interest=D("0.50"), cash=D("-0.25")))
    # EBITDA 300 - 30 = 270; borrowings 990 + leases 60 - cash 90 = 960; interest 72 x 1.5 = 108.
    assert (o.figures.ebitda, o.figures.net_debt, o.figures.interest) == (270 * M, 960 * M, 108 * M)
    by_kind = {r.covenant.kind: r for r in o.results}
    assert by_kind[Kind.LEVERAGE].value == D(960) / D(270) and by_kind[Kind.LEVERAGE].status == "breach"  # 3.56x
    assert by_kind[Kind.INTEREST_COVER].value == D("2.5") and by_kind[Kind.MIN_LIQUIDITY].status == "pass"


def test_break_points_are_exact_to_a_hundredth_of_a_percent():
    x = subject()
    # Leverage 840 / E <= 3.5 needs E >= 240: a fall of exactly 20% still complies.
    assert point(x, Kind.LEVERAGE, Driver.EBITDA).change == D("-0.2000")
    # Net debt may reach 1,050: 210 more borrowings on 900 is 23.333...%, so the last step is 23.33%.
    assert point(x, Kind.LEVERAGE, Driver.BORROWINGS).change == D("0.2333")
    # Net debt rises only to 960 with no cash at all: cash alone never breaches leverage.
    assert point(x, Kind.LEVERAGE, Driver.CASH).change is None
    # Cover E / 72 >= 4 needs E >= 288: a fall of exactly 4%. Interest may rise to 75: 4.1666...%.
    assert point(x, Kind.INTEREST_COVER, Driver.EBITDA).change == D("-0.0400")
    assert point(x, Kind.INTEREST_COVER, Driver.INTEREST).change == D("0.0416")
    # Cash 120 may fall to 50: 58.333...%.
    assert point(x, Kind.MIN_LIQUIDITY, Driver.CASH).change == D("-0.5833")
    assert {(p.kind, p.driver) for p in break_points(x, Scenario())} >= {(Kind.LEVERAGE, Driver.EBITDA)}
    assert all(p.state == "holds" for p in break_points(x, Scenario()))


def test_break_points_hold_the_rest_of_the_scenario():
    # With 10% more borrowings net debt is 930, so EBITDA must stay at 930 / 3.5 = 265.714...: an 11.428...% fall.
    assert point(subject(), Kind.LEVERAGE, Driver.EBITDA, Scenario(borrowings=D("0.10"))).change == D("-0.1142")


def test_a_breach_reports_the_smallest_change_that_cures_it():
    x = subject((Covenant(Kind.LEVERAGE, D("2.50")),))
    # 840 / 2.5 = 336 EBITDA needed: 12% more. Net debt must fall by 90 to 750: 10% of borrowings.
    p = point(x, Kind.LEVERAGE, Driver.EBITDA)
    assert (p.state, p.change) == ("cure", D("0.1200"))
    assert point(x, Kind.LEVERAGE, Driver.BORROWINGS).change == D("-0.1000")
    # 90 more cash on 120 is 75%.
    assert point(x, Kind.LEVERAGE, Driver.CASH).change == D("0.7500")


def test_the_addback_cap_shrinks_with_trading_ebitda():
    # Capped at 20% of EBITDA before add-backs, 100 of add-backs: 300 allows 60, so covenant EBITDA is 360.
    x = subject((Covenant(Kind.LEVERAGE, D("3.50")),), adjustments=[Adjustment(DEC, "Restructuring", 100 * M, True, "a1")],
                addback_cap=D("0.20"))
    assert outcome(x, Scenario()).figures.ebitda == 360 * M
    # A 10% fall leaves 270, which allows 54: 324, not 360 - 30 = 330.
    assert outcome(x, Scenario(ebitda=D("-0.10"))).figures.ebitda == 324 * M
    # Covenant EBITDA 1.2 x E >= 240 needs E >= 200: a fall of 33.333...%.
    assert point(x, Kind.LEVERAGE, Driver.EBITDA).change == D("-0.3333")


def test_springing_leverage_counts_extra_borrowings_as_drawn():
    terms = dict(covenants=(Covenant(Kind.LEVERAGE, D("2.00")),), springing_usage=D("0.35"), revolver_commitment=100 * M)
    x = subject(drawn=30 * M, **terms)
    assert outcome(x, Scenario()).results[0].status == "not_tested"
    # 35 is the trigger, "exceeds": 5 more on 900 is 0.5555...%, so 0.55% (drawn 34.95) is the last untested step.
    assert point(x, Kind.LEVERAGE, Driver.BORROWINGS).change == D("0.0055")
    assert outcome(x, Scenario(borrowings=D("1"))).drawn == 100 * M  # never above the commitment
    assert outcome(x, Scenario(borrowings=D("-0.5"))).drawn == 30 * M  # a repayment does not switch the test off
    # Not known: never a pass, and no break point is claimed.
    unknown = subject(drawn=None, **terms)
    assert outcome(unknown, Scenario()).worst == "undetermined"
    p = point(unknown, Kind.LEVERAGE, Driver.EBITDA)
    assert p.state == "undetermined" and p.change is None


def test_a_figure_problem_stays_undetermined_under_any_scenario():
    x = subject(frozen_gaap=True)  # frozen GAAP with no lease approved
    o = outcome(x, Scenario(ebitda=D("-0.5")))
    assert {r.covenant.kind: r.status for r in o.results}[Kind.LEVERAGE] == "undetermined"


def test_interest_moves_the_agreements_interest_under_frozen_gaap():
    # One lease: 12 months of 1m payments and 0.5m interest in 2026, closing liability 10m.
    lease = FrozenLease("office", "doc", tuple(
        (date(2026, m, 28), M, M / 2, 10 * M) for m in range(1, 13)))
    x = subject(leases=[lease], frozen_gaap=True)
    # Interest 72 - 6 = 66, doubled = 132; the recorded figures stay reliable when interest falls to nothing.
    assert outcome(x, Scenario(interest=D("1"))).figures.interest == 132 * M
    assert outcome(x, Scenario(interest=D("-1"))).worst != "undetermined"


def test_a_loss_gets_worse_when_ebitda_falls():
    from tests.test_covenant_engine import QUARTERS as DATES
    from tests.test_covenant_engine import tb

    loss = {d: tb(d, revenue=100, opex=110, interest=18, cash=120, borrowings=900) for d in DATES}
    x = Subject(Terms(COVENANTS, DEC, 45), figures(loss, DEC))
    # EBITDA 4 x -10 = -40; a 50% fall is 20 lower, not higher.
    assert outcome(x, Scenario(ebitda=D("-0.5"))).figures.ebitda == -60 * M


def test_grid_and_range():
    x = subject((Covenant(Kind.LEVERAGE, D("3.50")),))
    # Rows: borrowings 0%, 30% (net debt 840, 1,110). Columns: EBITDA 0%, -20%, -30% (300, 240, 210).
    # 2.80 pass, 3.50 exactly at the limit (warning: no headroom), 4.00 breach; 3.70 breach throughout.
    assert grid(x, Scenario(), Driver.EBITDA, [D(0), D("-0.2"), D("-0.3")], Driver.BORROWINGS, [D(0), D("0.3")]) == [
        ["pass", "warning", "breach"], ["breach", "breach", "breach"]]
    with pytest.raises(ValueError, match="between -100% and 300%"):
        Scenario(cash=D("-1.01"))


def test_stress_route_saves_nothing_and_matches_the_run(client, app):
    doc_id = upload_agreement(client, app)
    url = f"/documents/{doc_id}/covenants/stress"
    assert client.post(url, headers=PREPARER, json={}).status_code == 409  # terms not verified
    verify_all(client, doc_id)
    assert client.post(url, headers=PREPARER, json={}).status_code == 409  # nothing tested yet
    for q in QUARTERS:
        upload_tb(client, doc_id, q, tb_csv(**STEADY_CSV))
    before = client.get(f"/documents/{doc_id}/covenants", headers=PREPARER, params={"as_of": "2027-01-10"}).json()

    r = client.post(url, headers=PREPARER, json={"ebitda": "-0.25", "down": "cash"})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["period_end"] == "2026-12-31" and out["tested_dates"] == ["2026-12-31"]
    leverage = next(x for x in out["results"] if x["kind"] == "leverage")
    # EBITDA 225: 840 / 225 = 3.7333x against 3.50x.
    assert leverage["base_status"] == "pass" and leverage["status"] == "breach"
    assert (D(leverage["base_value"]), D(leverage["value"])) == (D("2.8"), D("3.7333"))
    ebitda = next(x for x in out["figures"] if x["key"] == "ebitda")
    assert (D(ebitda["base"]), D(ebitda["stressed"])) == (300 * M, 225 * M)
    grid_out = out["grid"]
    assert grid_out["down"] == "cash" and len(grid_out["cells"]) == len(grid_out["down_steps"])
    assert all(len(row) == len(grid_out["across_steps"]) for row in grid_out["cells"])
    # The same test date afterwards: a what-if leaves no trace.
    assert client.get(f"/documents/{doc_id}/covenants", headers=PREPARER, params={"as_of": "2027-01-10"}).json() == before

    assert grid_out["curing"] is False and grid_out["across_steps"][0] == "-0.3"

    assert client.post(url, headers=PREPARER, json={"period_end": "2027-03-31"}).status_code == 409
    # A breached quarter is mapped the other way, so the cells show what cures it.
    upload_tb(client, doc_id, "2027-03-31", tb_csv(**WEAK_CSV))
    cure = client.post(url, headers=PREPARER, json={"period_end": "2027-03-31"}).json()["grid"]
    assert cure["curing"] is True and D(cure["across_steps"][0]) == 0 and D(cure["down_steps"][-1]) == D("-0.5")
    assert cure["cells"][0][0] == "breach" and cure["cells"][-1][-1] != "breach"
    for bad in ({"cash": "-1.5"}, {"ebitda": "NaN"}, {"ebitda": "0.00001"}, {"down": "ebitda"}, {"down": "weather"}):
        assert client.post(url, headers=PREPARER, json=bad).status_code == 422, bad
    assert client.post(url, headers=OTHER_FIRM, json={}).status_code == 404
