"""Generated synthetic service-day and historical forecast scenarios against an isolated HTTP API."""
if __package__:
    from .pilot_browser_cases import Case
else:
    from pilot_browser_cases import Case


def service(variable, title, *, worker=False, flags=(), **options):
    return Case(variable, flags, worker=worker, expected_titles=(title,), **options)


SERVICE = {
    "factor_procurement": service("PREDAS_FACTOR_PROCUREMENT_FIXTURE",
        "a factor forecast opens a procurement draft calculated from its saved upper quantiles", worker=True),
    "forecast_debrief": service("PREDAS_DEBRIEF_FIXTURE",
        "manager keeps distinct post-shift observations and hypotheses and analyst sees a corrected fact", worker=True),
    "kitchen_loss_comparison": service("PREDAS_LOSS_COMPARISON_FIXTURE",
        "closed measured days compare per 100 sales, while missing shifts and measured zero stay distinct"),
    "kitchen_loss_valuation": service("PREDAS_LOSS_FIXTURE",
        "two measured wasted portions use the activated recipe and actual receipt price"),
    "market_receipt": service("PREDAS_MARKET_RECEIPT_FIXTURE",
        "record a market purchase, compare it to a legacy receipt and trace its reversal"),
    "meal_reservations": service("PREDAS_BOOKING_FIXTURE",
        "a booking saved in Predas is counted on reload until the manager cancels it"),
    "menu_channel": service("PREDAS_MENU_CHANNEL_FIXTURE",
        "a manager compares the same dish in two channels from registered receipts and checks the lowest viable price"),
    "production_costs": service("PREDAS_COST_PLAN_FIXTURE",
        "a manager recalculates a cost-based plan after a new receipt and retains the decision on reload", worker=True),
    "receipt_cost": service("PREDAS_RECEIPT_FIXTURE",
        "a manager records two prices, checks their change and costs a recipe from receipts"),
    "serving_interruptions": service("PREDAS_SERVING_FIXTURE",
        "published closures feed interruption times on Today without writing when the manager adjusts the cutoff"),
}

AUTO_TITLE = "automatic choice travels through the normal forecast form and persists the actual model and its evidence"
HISTORY = {
    "auto_history_84": service("PREDAS_AUTO_HISTORY_FIXTURE", AUTO_TITLE, worker=True,
        spec_name="auto_history", environment=(("PREDAS_AUTO_HISTORY_DAYS", "84"),)),
    "auto_history_112": service("PREDAS_AUTO_HISTORY_FIXTURE", AUTO_TITLE, worker=True, flags=("--auto-history",),
        spec_name="auto_history", environment=(("PREDAS_AUTO_HISTORY_DAYS", "112"),)),
    "forecast_upper_reserve": service("PREDAS_UPPER_FIXTURE",
        "Добровольный резерв HGB рассчитан очередью и сохранён отдельно от основного прогноза и планов",
        worker=True, flags=("--auto-history",)),
    "demand_outlook": service("PREDAS_DEMAND_OUTLOOK_FIXTURE",
        "an optional saved 14-day HGB comparison preserves the original forecast and plans",
        worker=True, flags=("--demand-outlook",)),
    "menu_launch": service("PREDAS_MENU_LAUNCH_FIXTURE",
        "new dish receives an observed-sales guide only with two comparable recipes", flags=("--menu-launch",)),
}
