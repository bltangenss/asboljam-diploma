"""Existing opt-in browser scenarios with historical relative files or special local services."""
from dataclasses import dataclass

if __package__:
    from .pilot_browser_cases import Case
else:
    from pilot_browser_cases import Case


@dataclass(frozen=True)
class PrivateCase:
    case: Case
    prepare: str = "prepare_stock_e2e.py"
    use_poster_fixture_reader: bool = False


def stock(gate, titles, *, login, flags=(), worker=False, spec_name=None, env=()):
    return PrivateCase(Case(login, flags, worker=worker, expected_titles=titles, spec_name=spec_name,
                            environment=((gate, "1"), *env)))


TRANSFER = ("live sparse CSV fills only the draft, then manual facts close today and appear in the kitchen report",)
PRODUCTION = ("live manual cooking variants drive exact procurement, retain approval and preserve old exports",)
COUNT = ("live manual count preserves exact facts, recovers a lost commit and rejects a conflicting batch atomically",)
PRIVATE = {
    "day_close_transfer": stock("ASBOLJAM_TRANSFER_E2E", TRANSFER, login="ASBOLJAM_TRANSFER_E2E_LOGIN",
        flags=("--real-test", "--day-close-transfer")),
    "day_close_transfer_unicode": stock("ASBOLJAM_TRANSFER_E2E", TRANSFER, login="ASBOLJAM_TRANSFER_E2E_LOGIN",
        flags=("--real-test", "--day-close-transfer"), spec_name="day_close_transfer",
        env=(("ASBOLJAM_TRANSFER_UNICODE_E2E", "1"),)),
    "expiry_actions": stock("ASBOLJAM_EXPIRY_E2E",
        ("real HTTP expiry review preserves counted dates, separates expired lots and never posts stock",),
        login="ASBOLJAM_EXPIRY_E2E_LOGIN", flags=("--expiry-review",)),
    "kitchen_close": stock("ASBOLJAM_KITCHEN_E2E", (
        "live measured kitchen close, loss report and correction persist without ingredient stock posting",
        "live forecast and human cooking choice drive procurement approval and immutable export"),
        login="ASBOLJAM_KITCHEN_E2E_LOGIN", worker=True),
    "production_planning": stock("ASBOLJAM_PRODUCTION_E2E", PRODUCTION, login="ASBOLJAM_PRODUCTION_E2E_LOGIN", worker=True),
    "production_planning_real": stock("ASBOLJAM_PRODUCTION_E2E", PRODUCTION, login="ASBOLJAM_PRODUCTION_E2E_LOGIN",
        worker=True, spec_name="production_planning", flags=("--real-test",)),
    "real_evening": PrivateCase(Case("ASBOLJAM_EVENING_E2E_LOGIN", ("--kind", "evening"), worker=True,
        expected_titles=("live same-day service completion drives tomorrow cooking and revocation without inventing tomorrow stock",),
        environment=(("ASBOLJAM_EVENING_E2E", "1"),)), prepare="prepare_operating_day_e2e.py"),
    "stock_count_anchors": stock("ASBOLJAM_STOCK_ANCHOR_E2E",
        ("live artificial REAL TEST count correction, immutable anchors, resumed posting and frozen approved plans",),
        login="ASBOLJAM_STOCK_ANCHOR_E2E_LOGIN", worker=True, flags=("--real-test",)),
    "stock_count_entry": PrivateCase(Case("ASBOLJAM_STOCK_COUNT_ENTRY_E2E_LOGIN", ("--kind", "manual-count"),
        expected_titles=COUNT, environment=(("ASBOLJAM_STOCK_COUNT_ENTRY_E2E", "1"),)),
        prepare="prepare_operating_day_e2e.py"),
    "stock_count_entry_first_date": PrivateCase(Case("ASBOLJAM_STOCK_COUNT_ENTRY_E2E_LOGIN", ("--kind", "first-count"),
        expected_titles=COUNT, spec_name="stock_count_entry", environment=(("ASBOLJAM_STOCK_COUNT_ENTRY_E2E", "1"),)),
        prepare="prepare_operating_day_e2e.py"),
    "stock_ledger": stock("ASBOLJAM_STOCK_E2E",
        ("live counted opening, activated recipe, receipt, consumption, reversal, reconciliation and procurement evidence",),
        login="ASBOLJAM_STOCK_E2E_LOGIN", worker=True),
    "onboarding_start": PrivateCase(Case("PREDAS_ONBOARDING_FIXTURE", empty_organization=True, expected_titles=(
        "clean signup loads the local Kazakhstan menu without files and opens the correct forecast date",
        "partly imported synthetic cabinet continues setup without offering a rejected demo reload",
        "operator-configured empty REAL/TEST venue imports its first branch and reaches a first shift with zero sales"),
        environment=(("ASBOLJAM_SELF_REGISTRATION", "on"),)), prepare="prepare_onboarding_e2e.py"),
    "poster_draft": PrivateCase(Case("PREDAS_POSTER_FIXTURE", ("--real-test", "--day-close-transfer"),
        expected_titles=("a manager reviews Poster anomalies, catches a revised report, and recovers the exact saved draft after a lost response",)),
        use_poster_fixture_reader=True),
}
