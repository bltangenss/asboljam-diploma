"""Existing real-HTTP browser scenarios that require a new SYNTHETIC organization and worker each."""
if __package__:
    from .pilot_browser_cases import Case
else:
    from pilot_browser_cases import Case


def operation(variable, title, *flags):
    return Case(variable, flags, worker=True, expected_titles=(title,))


CASES = {
    "kitchen_workload": operation("PREDAS_WORKLOAD_FIXTURE",
        "a kitchen manager sizes the shift, preserves the production plan and explicitly reuses the previous norms"),
    "kitchen_capacity": operation("PREDAS_CAPACITY_FIXTURE",
        "manager fits HGB, applies a capacity suggestion and reopens the human-edited saved version"),
    "production_portion_history": operation("PREDAS_PORTION_HISTORY_FIXTURE",
        "compare editable and saved portion counts against verified weekdays, then read the selected version as analyst",
        "--portion-history"),
    "kitchen_picklist": operation("PREDAS_PICKLIST_FIXTURE",
        "saved kitchen and warehouse views reconcile shared raw material after a receipt, consumption and reversal",
        "--menu-launch"),
    "cooking_queue": operation("PREDAS_COOKING_QUEUE_FIXTURE",
        "two kitchen users see the same progress and revisit completed work before starting a replacement plan",
        "--menu-launch"),
    "procurement_menu_capacity": operation("PREDAS_MENU_CAPACITY_FIXTURE",
        "one purchased pack covers nine portions; without delivery the frozen five-portion booking cannot be met",
        "--supplier-order"),
    "budget_recovery": operation("PREDAS_BUDGET_RECOVERY_FIXTURE",
        "the suggested budget opens an unsubmitted draft and funds either the original stress scenario or the human portions",
        "--supplier-order"),
    "supplier_order": operation("PREDAS_SUPPLIER_ORDER_FIXTURE",
        "an approved supplier order reconciles measured partial receipts, excess, extras and a reversal",
        "--supplier-order"),
    "forecast_meal_reliability": operation("PREDAS_RELIABILITY_FIXTURE",
        "Результаты фактического HGB и базового расчёта сохраняются и читаются с экрана выбранного блюда"),
    "weekly_baseline": operation("PREDAS_WEEKLY_BASELINE_FIXTURE",
        "manager reads the actual archived weekly baseline and a different issued method on one closed artificial day"),
}
