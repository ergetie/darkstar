# 📘 Darkstar User Manual

Welcome to **Darkstar**, your AI-powered energy manager.

Unlike traditional "if-this-then-that" automations, Darkstar doesn't follow rigid rules. Instead, it **plans**. It looks 48 hours into the future, considers weather, prices, and your battery's health, and calculates the mathematically optimal path to save you money.

---

## 🚀 1. The Dashboard Explained

The Dashboard is your "Mission Control". Here's how to read it.

### The Horizon Chart
This chart visualizes the 48-hour plan.
*   **Gold Area (☀️)**: Solar Production Forecast.
*   **Cyan Bars (🏠)**: Your Home's Forecasted Load.
*   **Grey Line (📉)**: Electricity Price (Spot + Tax).
*   **Cyan Line (🔋)**: Battery State of Charge (SoC).
    *   **Solid Line**: The *Plan* (what should happen).
    *   **Dotted Line**: The *Actual* (what is happening).
*   **Vertical "NOW" Line**: Everything to the **left** is history. Everything to the **right** is the future plan.

### Visual Color Code
*   **🟢 Green**: **Export**. You are selling energy to the grid.
*   **🔴 Orange**: **Grid Charge**. You are buying energy to charge the battery (usually because it's cheap!).
*   **🌸 Pink**: **Discharge**. You are using battery power to avoid expensive grid prices.
*   **🔵 Blue**: **Water Heating**. Darkstar is heating your hot water tank.

### status Dot (Sidebar)
Look at the small dot at the bottom of the Sidebar (left menu).
*   **🟢 Green**: **Online**. Connected to Home Assistant.
*   **🔴 Red**: **Offline**. Connection lost. Check your HA configuration.
*   **⚫ Grey**: **Connecting**. Waiting for analyzing to complete.

---

## 🧠 2. Deep Dive: Strategy & Risk

Darkstar isn't magic; it's math. You control the math with **Risk Appetite**.

### What is "Risk Appetite"?
Weather forecasts are never 100% perfect. "Risk Appetite" tells Darkstar how much to trust the forecast.

| Level | Name             | Philosophy                     | Overnight safety floor                                                     |
| :---- | :--------------- | :----------------------------- | :------------------------------------------------------------------------- |
| **1** | **Safety**       | *"I never want to run empty."* | At least **25%** of capacity above min SoC, **+30%** margin on the deficit. |
| **2** | **Conservative** | *"Better safe than sorry."*    | At least **15%** above min SoC, **+20%** margin.                            |
| **3** | **Neutral**      | *"Trust the math."*            | At least **10%** above min SoC, **+15%** margin.                            |
| **4** | **Aggressive**   | *"I want maximum savings."*    | At least **3%** above min SoC, **+5%** margin.                              |
| **5** | **Gambler**      | *"Live dangerously."*          | No extra reserve: the floor can go down to min SoC, but never below it.     |

The safety floor is the energy Darkstar keeps in the battery to cover the forecast shortfall (load minus solar) until the next cheap or sunny period. The margin is added on top of that forecast shortfall; the minimum reserve applies even when no shortfall is forecast. Cold or unsettled weather adds a little extra, and the total extra is capped by `max_safety_buffer_percent` (scaled per level).

**Example**: with a 20 kWh battery, `Min SoC` 10% and no forecast shortfall, **Safety** keeps at least 35% (10% + 25%) overnight, while **Gambler** lets the battery go down to 10%.

In the dashboard, tap **Risk** in the command bar to pick a level.

### The "S-Index" (Strategic Index)
You'll see an "S-Index" score on the dashboard. This measures **volatility**.
*   **1.0**: Normal day.
*   **> 1.0**: High uncertainty (variable clouds, price spikes). Darkstar will be more conservative.
*   **< 1.0**: Stable, predictable day.

---

## 🎮 3. Operations & Controls

### Quick Actions (Executor Tab)
*   **Dynamic Monitoring**: All logs and charts in the Executor tab automatically respect your hardware's native units (**Amperes** or **Watts**).
*   **Top Up (Force Charge)**: Charges the house battery now, at max power, until it reaches the target SoC you pick. It then stops and Darkstar follows the plan again. Tap **Top Up** in the command bar, pick a preset (40/60/80/100%) or set a custom target with **−/+** (15% steps) or by typing, then press **Start**. The target can't be below your `min_soc_percent` or at/below the battery's current SoC. It stops early if you open Top Up and press **Stop Top Up**, and after 24 hours at the latest. Useful if a storm is coming.
*   **EV Charge**: Charges your car now until it reaches a target SoC — see [Charge now](#charge-now-manual-ev-charge) below.
*   **Pause Plan**: Stops all automated control. Your battery will sit idle.
*   **Water Boost**: Triggers the water heater immediately, ignoring price, for 30 minutes, 1 hour, 2 hours or a custom length (15 minutes to 6 hours, in 15-minute steps). Useful if you need a hot bath *now*.
*   **Vacation**: Pauses normal water heating for a number of days (presets or a custom number). Only the periodic anti-legionella cycle still runs.

### Water Heating Comfort
In the dashboard, tap **Water** in the command bar to set the Water Heater "Comfort Level" (1-5).

The comfort level controls **two key parameters**:
1. **Window Size** - How long each heating session can be
2. **Penalties** - How strictly the system enforces these windows

**Comfort Levels:**
- **Level 1 (Economy)**: Large windows (4h+) = bulk heating in cheapest periods. May have lukewarm water between sessions.
- **Level 2 (Balanced)**: Moderate windows (2.7h) = good mix of savings and comfort.
- **Level 3 (Neutral)**: Baseline windows (2.1h) = slight preference for spacing.
- **Level 4 (Priority)**: Small windows (1.3h) = more frequent heating throughout the day.
- **Level 5 (Maximum)**: Tiny windows (0.7h) = very frequent heating = most stable temperature.

**Bulk Mode Override:**
Set `enable_top_ups: false` in config to force single-block bulk heating regardless of comfort level. This preserves reliability penalties but allows one large heating session per day.

### Shadow Mode
On the **Executor** page, use the **Shadow Mode** toggle.
*   **ON**: Darkstar calculates the plan but **DOES NOT** send commands to your inverter. It just watches. Great for testing.
*   **OFF**: Darkstar has full control.

### Installation Statistics
Darkstar sends one small anonymous heartbeat per day to `telemetry.wxl.se`. It contains a random installation ID, the Darkstar version, release channel, installation type, CPU architecture, inverter profile and executor mode (shadow, live or unknown). Energy data, location, entity names, credentials and detailed configuration are never sent, and the receiver does not keep IP addresses. Reporting is on by default. Turn it off at any time in **Settings -> System -> Installation statistics** (switch **Report installation statistics** off), or set `installation_stats.enabled: false` in `config.yaml`. In the setup wizard it can also be switched off on the last step.

### Setup Wizard and Readiness Checks
The setup wizard opens on a fresh install and can be reopened from Settings. It walks through Connect, My system, Location & pricing, Inverter, Core sensors, Solar, Battery, Water heater, EV, **Fuse protection** and Review & readiness (steps for features you do not have are skipped).

*   **Fuse protection** (before the review): switch on **Protect my fuses (load balancing)** and pick the L1, L2 and L3 current or power sensor of your grid fuse (its rating comes from **My system**), then choose the import sign and fuse type and tick which of your EV chargers, water heaters and battery grid charging run behind it. **Add another fuse** (up to 4, for example the house fuse behind the battery inverter) with its own name, rating and sensors; L1, L2 and L3 must be the same physical phases on every fuse. With the switch off Darkstar still keeps the plan under the main fuse and the maximum grid import, but cannot react to live house load. Margin, ramp-up and give-way order stay in **Settings > Load Balancing**. It writes the same protection points as that tab.
*   **Readiness checks**: the last step checks each phase sensor of every fuse by fuse name (for example "House L2"): it must exist, report A, W or kW (pick W or kW yourself if Home Assistant gives no unit) and have updated within `load_balancing.sensor_stale_after_s` (30 s by default). A missing or unreadable sensor fails the check, a stale one warns. When load balancing is off the check is skipped.

---

## 🔋 4. Smart EV Charging Strategy

Darkstar treats your Electric Vehicle as a "Deferrable Load." This means it understands the car needs a certain amount of energy but can wait for the most optimal time to get it.

### How it Works
1.  **Plug-in Detection**: When you plug in your car, Darkstar detects the change and immediately triggers a **Re-plan**. It calculates how much energy you need to reach your `Min Target SoC`.
2.  **Source Isolation**: Darkstar ensures your house battery is **protected**. It will only charge the car using Solar Surplus or cheap Grid power. It will *not* discharge your house battery into the EV.
3.  **The Priority System**: Darkstar uses dynamic pricing "penalties" based on your car's SoC:
    *   🔴 **Emergency (<20%)**: Charges immediately at any price.
    *   🟡 **High Priority (20-40%)**: Prioritizes charging in the next available cheap windows.
    *   🟢 **Normal (>40%)**: Only charges when prices are at their absolute lowest.

### Charge now (manual EV charge)
Use **EV Charge** in the dashboard command bar when you want the car charged *now*, regardless of the plan.

*   The control appears when a car is plugged into a charger Darkstar controls. With several cars plugged in, pick the charger first.
*   Tap **EV**, pick a preset (40/60/80/100%) or a custom target with **−/+** (15% steps) or by typing (1–100%), then press **Start charging**.
*   **Current-type chargers** charge at the charger's `max_current_a`. Choose a lower current under **Charging current** in the EV popover. **Binary chargers** are simply switched on.
*   The fuse/load balancer still applies: it may throttle or pause the car to protect your main fuse. A **Pause**, the **manual override**, or a **Force Stop** still stop charging.
*   It ends by itself when the car reaches the target, when you unplug, when you press **Stop** (command bar EV popover or EV card), or after 24 hours. Darkstar then replans and goes back to the plan.
*   It does **not** change your charging goal (target SoC / ready-by). It survives a restart.
*   The request is refused if the car isn't connected, its SoC is unknown, or it is already at the target. Requires `soc_sensor` (and ideally `plug_sensor`) on the charger.
*   The car's SoC sensor often updates only every few minutes, so the car may end a few percent above the target.

### Water heater phases
A water heater wired to a single phase (for example a 3 kW heater on L3) loads that phase alone. Set the phases it is wired to on the heater itself: **Settings > Heating**, open the heater and select its phases under **Phases** (`water_heaters[].phases` in `config.yaml`, default `[1, 2, 3]` = spread evenly over three phases).

*   **Planner**: with a main fuse configured, the per-phase limit (main fuse rating) also counts single- and two-phase heaters, together with single- and two-phase EV chargers, so the plan avoids stacking them on one phase. The rest of the house load is still assumed to spread evenly over three phases. Map the heater's **power sensor** so its energy is not counted twice in the house load forecast.
*   **Load balancer**: the Load Balancing tab shows the heater's phases read-only and links to the Heating tab. `loads[].phases` is only used for custom loads; for water heaters it is ignored. Existing `loads[].phases` of water heaters move to the heater automatically on upgrade.
*   A heating block that is already running cannot be interrupted by the planner, so in that rare case the phase limit can be exceeded (logged as a warning); the load balancer remains the runtime safety net.

### Load balancer: coordinated ramping and anti-wear
When load balancing is enabled, increases (EV current, battery grid charging, restoring a shed load) share one budget under your fuse limit: a step that was just granted counts until it shows in the measurement, so the car and the battery never ramp up together on a lagging average. These `load_balancing` settings tune it (defaults in `config.default.yaml`):

*   `max_step_interval_s` (default 30): an EV charger or the battery takes its next increase once the previous step has shown up in the measurement, or after this many seconds at the latest. Reductions are never delayed.
*   `write_deadband_percent` (default 2): battery charge changes smaller than this (and never smaller than one inverter step) are not written. Overload cuts always are.
*   `pending_timeout_s` (default 60): how long a granted increase counts against the free room if it is never measured.
*   `phase_sign` is now set per protection point (see below): which sign of that point's phase sensors means import. The other sign (export) counts as 0 A.
*   Per load in `loads[]`: `min_on_s` / `min_off_s` (default 300) keep a water heater or switch from toggling too often (an overload shed is always immediate), and custom loads accept `power_kw` and `power_sensor` so Darkstar knows how much room a shed load needs before it is restored. Without either, a custom load is only restored when its whole phase is free.

The balancer no longer asks the planner for an early replan when it is throttling (the old `replan_after_throttled_s` setting was removed and is dropped from your config automatically).

### Load balancer: protection points (grid and house fuse)
A protection point is a place where phase current is measured against a rating, with its own fuse curve and its own heat. You can have up to 4, edited in **Settings > Load Balancing** (`load_balancing.protection_points`). Typical setup: a **Grid** point (grid phase sensors, rated by `system.grid.main_fuse_a`, e.g. your grid subscription) and a **House** point (inverter load phase sensors, rated by your house main fuse).

*   **Position**: `grid` (its rating is `system.grid.main_fuse_a`), `house` (own rating; the planner reads it as the house limit) or `unspecified`. Position does not decide relief, the Carries list does. At most one grid and one house point.
*   **Carries**: each point lists which devices pass through it (each EV charger, water heater, custom load, and battery grid charging). A device is only cut for a point that carries it, and every increase must fit all points that carry it. Battery grid charging is unticked by default on a house point, because it does not pass the house fuse.
*   **Same phases everywhere**: L1/L2/L3 must mean the same physical phase on every point.
*   **Planner**: the per-phase grid limit stays `main_fuse_a`; with load balancing enabled, a house point's rating also limits phase-limited devices (single-/two-phase EV chargers and water heaters).
*   **Upgrade**: your existing single fuse setup becomes point `main` (position `unspecified`) automatically, with the same behaviour as before. Set the position and add a second point yourself if you have both a grid and a house fuse.
*   **Status and history**: the Executor page and the Dashboard load balancing card show heat per point. The Executor page shows per point a history chart (phase current, heat and relief for the last 1, 6 or 24 hours) and a lane per controlled device showing what the balancer did to it (EV setpoint against plan, shed loads, battery cap). The history is kept for `executor.protection_history_retention_days` (default 14 days).

### Dashboard Indicators
*   **Gold Bars**: EV charging power is shown on the Dashboard and Horizon chart.
*   **EV SoC**: Your car's current charge level is displayed in the Charging Status card. An active manual charge shows as "Manual charge → 80% · Stop".
*   **Power-flow EV node** (one charger): a violet ⚡ + `49% → 80%` while charging (target = manual charge target, else your goal), a green 🔌 + `49%` when plugged in but idle (the same green the EV popup uses for a connected car), and a greyed unplug icon with "away" when no car is connected. The SoC stays in full colour whenever a car is connected, even at 0 kW, so "connected but waiting for cheap power" is easy to tell apart from "away"; only with no car connected is it dimmed like other idle nodes. With several chargers it shows the icon for the "busiest" state and "N connected". Tap it for per-car SoC and target.
*   **Power-flow battery node**: the SoC stays in full colour when the battery is idle.

---

## ⚠️ 5. Troubleshooting

### "Why isn't it charging?"
1.  **Check Risk Appetite**: If you are on "Level 5 (Gambler)", it might be waiting for an even cheaper price later.
2.  **Check Prices**: Is the price actually low? Darkstar factors in "Cycle Cost". If (Price difference < Cycle Cost), it won't cycle the battery.
3.  **Check Constraints**: Is the battery already full? Is the inverter maxed out?

### "My battery is draining into the grid!"
*   Check your **Home Assistant export settings**. Darkstar usually sets "Self-Use" or "Zero Export", but if your inverter is in "Selling First" mode manually, it will dump energy.

### "The plan keeps changing!"
*   This is normal. Darkstar replans every time new data comes in (weather updates, new prices). It's constantly course-correcting, like a GPS avoiding traffic.

---

## ⚠️ Safety Considerations

### Battery State of Charge (SoC) Limits

**Darkstar's `min_soc_percent` is NOT a safety limit.** It is a planning constraint used by the optimization algorithm to determine charge/discharge schedules.

- **Planning Constraint**: The planner uses `min_soc_percent` to calculate optimal schedules
- **Not a Hard Floor**: The executor will NOT force charging if the battery drops below this value
- **BMS Responsibility**: Your battery's **BMS (Battery Management System)** must handle the actual hard safety cutoff

In slots where the plan holds the battery, the executor never discharges it below `min_soc_percent`. If the battery is already below the minimum, a deficit of up to 5 percentage points is refilled within 6 hours at the cheapest time, while a larger deficit is refilled immediately.

**⚠️ WARNING:**
- If your inverter/BMS allows discharge below safe levels, Darkstar will not prevent it
- Ensure your inverter is configured with appropriate hard SoC limits
- Verify your battery BMS has a hard cutoff configured to prevent over-discharge
- Without proper BMS limits, deep discharge could damage your battery

**Recommended Actions:**
1. Check your inverter settings for minimum SoC limits
2. Ensure the BMS hard limit is below Darkstar's `min_soc_percent`
3. Test that your BMS actually cuts off discharge at the configured limit
4. Monitor battery behavior during initial use to verify safety limits work

---

## 📚 6. FAQ

### "Executor not setting entity" - How to check history logs

Some inverter profiles (like Sungrow) require setting **multiple entities** to achieve a specific mode. For example, "Charge from Grid" might require:
- Setting the work mode to "Forced Charge"
- Setting an EMS mode switch to "Forced Mode"
- Setting a forced charge/discharge command to "Charge"
- Setting an export power limit to 0

**How to verify what the executor is doing:**

1. **Go to the Executor tab** in the Darkstar dashboard
2. **Find the execution record** for the time when the mode should have changed
3. **Expand the record** (click on it) to see detailed action results
4. **Look for composite mode actions** - these are shown as sub-items of the main mode change
5. **Check each entity change**:
   - ✅ **Green check**: Entity was set successfully
   - ❌ **Red X**: Entity set failed (shows error message)

**Common issues:**
- **Wrong entity ID**: The entity doesn't exist in Home Assistant
- **Permission denied**: Darkstar's Home Assistant token doesn't have write access
- **Invalid value**: The value you're trying to set isn't accepted by the inverter
- **Read-only entity**: Some integrations expose entities as read-only

**What to do:**
1. Check the Executor history for specific error messages
2. Verify entity IDs match your Home Assistant setup
3. Check inverter profile configuration in Settings
4. Test the entity manually in Home Assistant Developer Tools to confirm it's writable
