# Older changes
## 1.1.1 (2026-11-22)
- Fix for multi split systems ([#8](https://github.com/SmarthomeElektroniker/ioBroker.faikout/issues/8)):
  according to the Faikout firmware the module field `energy` is the meter of the **outdoor unit**, while
  `energyheat`/`energycool` count per indoor unit. Several indoor units on one outdoor unit therefore all showed
  the same value. Device card ("Energy today/this month") and consumption chart ("All") now use heating +
  cooling per indoor unit, the chart total no longer counts the outdoor unit twice, and the power of a shared
  outdoor unit is added only once. Modules without heating/cooling meters keep `consumption.total`.
- Efficiency: if two modules report the same outdoor unit meter (multi split), COP/EER are calculated from the
  indoor unit's own heating/cooling meters (100 Wh steps) instead of the outdoor unit's power; there is no current
  COP in that case. New data point `efficiency.sharedOutdoorUnit`. Assigning indoor units to an outdoor unit
  (system COP) follows in a later version.
- `consumption.total.*` and `status.energy` stay unchanged, their names now say "Outdoor unit (module meter)".

## 1.1.0 (2026-11-22)
- Efficiency: estimated heat and cooling output, live COP/EER and heat/cooling energy and COP per day and
  month for every unit (data points `efficiency.*`). Calculated from airflow (fan level or fan speed via the
  airflow curve of the model) and the temperatures the unit reports; defrosting and pauses are detected and
  count no heat. Every value carries its quality (estimated, calibrated, measured) and an uncertainty in %.
  Units that do not report the required values (e.g. IR bridges) show "not available" with the reason.
- New tab "Efficiency": diagram of the calculation, one card per unit with live values, model choice
  (list of 96 Daikin indoor units from the manufacturer tables with source and gaps; own models can be added),
  airflow per fan level as draggable bars, ε per level, optional electricity price → cost per kWh of heat.
- Calibration assistant: choose an outlet sensor, the adapter measures for days (survives a restart) and shows
  the coverage per fan level and outdoor temperature; result with ε per level, residual error and reasoning,
  adopt or discard. Alternatively manual measurements (time and outlet temperature). Several calibrations per
  unit, reset to the data sheet estimate.
- Consumption chart: switchable to heat with a COP line (electricity stays the default); device card shows
  "COP today".
- Simulator (tests): true heat output, airflow and a simulated outlet sensor.

## 1.0.0 (2026-11-21)
- Climate control per unit: power limit by outdoor curve or "Auto" (previous day plus margin),
  weekly schedule with temperature levels, public holidays and absence, humidity and dew point control, manual
  override, frost protection, optional dry run. Every decision is shown with its reason.
- Two levels only: a global template and own values per unit, which arise when you change something
  for a unit ("Reset to the template" takes them back). "Scenes" are now called temperature levels and live in the tab "Schedules" together
  with the weekly schedules (also reachable from the device card, button "Weekly schedule").
  Factory defaults: lower limit 40 %, upper limit 100 % (was 95 %), top point of the heating curve
  −10 °C → 100 % (was 95 %); "2 K below the target → 100 %" stays.
- Settings of pre-release builds are migrated once at start: existing unit entries keep their own
  values (same behaviour as before), `regelSzenen`/`szenen` → `regelStufen`/`stufen`, the old
  factory defaults 95 % → 100 % (own values are never overwritten), broker user name `User` → `user`.
  Data points `regulation.schedule.scene`/`nextScene` → `level`/`nextLevel`, JSON key `scene` → `level`.
- Sensor sources with fallback (BLE sensor at the module, any data point, sensor of the unit);
  external or slow room sensors are handled by a slow correction of the unit's setpoint.
- Device cards with control state, weekly schedule dialog and details dialog; new VIS widget.
- The control data points live below `<unit>.regulation.*` with English IDs, state values and JSON
  keys; data points and JSON values of pre-release builds (`regel.*`, German keys) are moved or
  rewritten once at start.
- Instance settings ordered by importance: Setup, Schedules, Climate control, Consumption, Find modules,
  then the technical tabs (MQTT broker, Module settings); details for advanced users are collapsed.
  The setup tab lists the steps as a checklist that ticks off what is already done.
- Module settings can be read and written (with preview, backup and read-back).
- The reason why a unit does not accept the power limit is explained (Daikin Wi-Fi module and app).
- New tab "Find modules" in the instance settings: one-off mDNS search or check of a single
  address, read-only fingerprint of the module's settings page, status per module (connected,
  no broker, other broker, password protected, web login); new setting "Address for modules" with
  the ready-to-copy MQTT host value.
- "Connect a module": sets the MQTT host of one module to this adapter after a check and a
  confirmation, verifies that it reports within 90 s, and can restore the previous MQTT host.
- Optional external MQTT broker (for example Mosquitto) instead of the built-in one, with a
  connection test in the settings.
- Settings: setup guide as the first tab in numbered steps with a live status; module
  selection lists all units; sensor data points are checked while typing and show their live value;
  default curve as a table; consumption chart (stacked bars per unit, day/week/month/year).
- Device cards: "not set up" with a "Create schedule" button instead of "fault" while no schedule
  exists, buttons − and + for the target temperature, energy of the current month.

## 0.2.1 (2026-11-19)
- `control.swing` / `swingNum`: new value `H+C` (`horizontalComfort`, number 6) for comfort mode with
  horizontal swing. Comfort is a mode of the vertical louvres; the swing selector (e.g. in Lovelace) can now
  combine it with horizontal swing. Needs Faikout firmware with `H+C` support; older firmware reports `C`
  during comfort and treats a written `H+C` as `off`.
- Renamed modules (issue #6): after changing the hostname of a module, the adapter kept the old name in memory
  until the next restart and, once its objects were deleted, logged `State "...consumption..." has no existing
  object` every hour. The module is now recognised by its hardware ID (`info.id`): the old name is no longer
  updated, its consumption counters (today, month, JSON series) continue under the new name, and its objects
  stay untouched until you delete them (SmarthomeElektroniker)
- Deleted objects are noticed while the adapter runs: a deleted device is dropped, a deleted state or branch is
  created again before the next write; states are no longer written to objects that do not exist
  (SmarthomeElektroniker)
- Dev dependency `@iobroker/testing` 6.3.2 (SmarthomeElektroniker)

## 0.2.0 (2026-11-13)
- Numeric twins of the text control states: `control.modeNum`, `fanNum`, `swingNum` and `presetNum` with
  `common.states` (`{0: "off", 1: "heat_cool", ...}`) and the roles `level.mode.airconditioner`,
  `level.mode.fan`, `level.mode.swing` and `level.mode`, for Lovelace and the type detector (forum thread
  85668). Both forms are writable; a command on either sends exactly one command to the module, both are set
  with `ack=true` when the module confirms. Text states, vis widgets and device cards are unchanged.

## 0.1.0 (2026-11-12)
- Device manager support (`@iobroker/dm-utils`): one card per air conditioner in the admin tab "Devices"
  with the running operation (mode, current action, room/target/outside temperature, fan speed, humidity,
  power, energy today), one WiFi symbol for connection and signal (four levels plus dBm, crossed out
  when the module is disconnected), warning when the unit does not respond.
  On/off is a toggle in the status line that follows the state live and asks for confirmation. Mode (without
  "off", shows the last mode while the unit is off), target temperature (slider) and fan speed (Auto, Quiet and
  five level bars) can be changed directly on the card, also while the unit is off; choosing a mode switches the
  unit on. Everything is on the card itself, there is no separate control dialog. All controls write the
  `control.*` states, so commands take the usual path. No configuration actions on the cards.
- New state `control.selectedMode` (see above). German name of the outside temperature with "ß".

## 0.0.19 (2026-11-10)
- A setting the air conditioner does not accept (module message `error/<name>/failed-set`, e.g. demand control) is
  logged as a clear warning instead of the bare payload, and the last rejection is stored in the new state
  `info.failedSet` (requested values and time). Other module errors are logged with their topic (`comms`, …).
- Much lower CPU and database load (issue #5): states are only written when their value changes (unchanged values are
  refreshed every 5 minutes so their timestamp stays current), the hourly JSON series only at the change of hour, the
  daily/monthly series only when their content changes, and the meter readings in the device object at the change of
  hour, after a rebase, every 10 minutes at most and on shutdown – instead of everything on every module message.

## 0.0.18 (2026-10-25)
- VIS widgets: fixed rendering in the vis runtime – the widgets showed nothing and logged `missing ) after argument list`.
  They now subscribe the data points of their device themselves (vis only subscribed the device object), so values
  and states are shown and kept up to date. Energy history: works with vis 1 (`getStates`), shows a fixed range
  (last 24 hours / 31 days / 12 months) and formats numbers in the VIS language.
- VIS widgets: the accent colour follows the mode again (heating orange, cooling blue, off grey) – jQuery 1.11 in vis 1
  cannot set CSS custom properties with `.css()`, so it always stayed blue.
- New: vis templates (`vis-templates/`) – overview, detail page per unit, energy and phone view.

[Older changelog entries can be found here](CHANGELOG_OLD.md)

## 0.0.17
- Fixed units of `status.comp` and `status.fanfreq`: the module sends Hz by default and rpm only with `ha.comprpm`/`ha.fanrpm`.
  The adapter now takes the unit from the module's Home Assistant discovery (a fractional fan value is always Hz),
  sets it on the state and remembers it per device. The VIS widgets show the unit of the state.
- All fields the module can report are described: new `status.action` (with `no.hvacaction` off), `status.loopback`,
  `status.bletemp`/`blehum`/`blebat`, `info.dma`, `info.restart`, `info.ipv6`, `info.secureboot`, `info.nvsecryption`.
  `dma` and `restart` were created as unknown fields under `status.*` up to 0.0.16 and are moved to `info.*` on start.
- New tab "Module settings" in the instance configuration: which settings the faikout module needs for the complete set of
  data points (all eleven languages). Same table in the README.
- Warning in the log when a module is connected without `ha.enable`.

## 0.0.16
- Release notes in `io-package.json` trimmed to seven entries and translated into all languages (repository checker E1032/E1144).

## 0.0.15
- The MQTT broker's shutdown timeout uses the adapter's `setTimeout` (repository checker E5005).

## 0.0.14
- **Breaking:** the consumption subtree uses English IDs: `consumption.{total|heating|cooling}.{currentHour|lastHour|today|yesterday|thisMonth|lastMonth}`
  and `hoursJson`/`daysJson`/`monthsJson` (entries keyed `hour`/`day`/`month`). On start the adapter copies the last values of the
  old `verbrauch.*` states to the new IDs and deletes the old objects. Data recorded by the history adapter stays under the old IDs.
- Config keys renamed to `historyRegister` / `historyInstance`; an existing configuration keeps working until it is saved again.
- `status.autoe` is now subscribed - writes were silently dropped before.
- Admin texts translated into all eleven languages; VIS widgets: English names, English select values (`light`/`dark`,
  `day`/`month`/`year`, reading keys) and a dictionary for all eleven languages. Values saved by older views are still understood.
- Names of states for unknown fields carry all eleven languages.

## 0.0.13
- On start, names and roles of existing states are updated to the current field description. Objects are only created
  when a value arrives, so rarely reported fields (like `status.reason`) kept their old description after an update.

## 0.0.12
- New state `status.reason`: the disconnect reason the broker publishes from the module's MQTT last will (value `LWT`),
  now described with role and names in all eleven languages (it was created as an unknown field before).

## 0.0.11
- Remaining log messages in English (hour change, client disconnect/error, failed command).
- Stopping the adapter no longer hangs while faikout modules stay connected: open MQTT connections are closed actively,
  with a 2 s upper limit (previously the js-controller killed the process after its stop timeout). New test.

## 0.0.10
- Review findings (PR #6700): all log messages and error texts in English (`main.js`, `lib/broker.js`, `lib/verbrauch.js`).
- `control.swing`: state labels in English (`off`, `on`, `vertical`, `horizontal`, `both`, `comfort`).
- VIS widgets: every visible text goes through a small translation helper – German for a German VIS, English for all other languages; decimal separator and month names follow the VIS language.

## 0.0.9
- Maintenance: `@iobroker/testing` updated to 6.3 (W0037).
- `.gitignore` uses `.vscode/*` so the tracked `.vscode/settings.json` is no longer covered by an ignore rule (W9008).

## 0.0.8
- Object structure fixed for the repository check: all datapoint names now in eleven languages
  (`lib/namen.js`), invalid roles corrected (`info` → `info.name`/`info.address`/`text`,
  `level.mode.*` → `state`), instance objects translated as well. New test `test/namen.js`.
- Shared `@iobroker/eslint-config` and `@alcalzone/release-script` adopted, older changelog
  entries moved to `CHANGELOG_OLD.md`, `.vscode/settings.json` added, contact address in the
  copyright line.

## 0.0.7
- Maintenance release: `@iobroker/adapter-core` 3.4.3 and `@iobroker/testing` 6.2.1, tests also on
  Node.js 26, `testing-action-check` v2, admin translations in the short format
  (`admin/i18n/<lang>.json`), `tsconfig.json` and JSON schemas for VS Code.
- Published through GitHub Actions with provenance (0.0.6 had been published manually).

## 0.0.6
- Released through GitHub Actions with npm provenance (trusted publishing). No functional
  changes; 0.0.5 was published manually and therefore carries no provenance attestation.

## 0.0.5
- Meet the ioBroker repository requirements: updated dev dependencies, removed the deprecated
  `common.main`, fixed responsive column widths, and translated the admin texts into the nine
  remaining languages.

## 0.0.4
- Fix: the admin rejected the whole configuration with "invalid jsonConfig". `instance` fields
  do not allow `visible` (their schema sets `additionalProperties: false`); the condition
  belongs in `hidden`. The configuration is now validated against the official schema.

## 0.0.3
- Fix: consumption tracking crashed on every meter reading after updating from 0.0.1
  ("Cannot read properties of undefined") because the stored state predates the day and month
  buffers. Stored state is merged into a fresh default now.
- Fix: with no month recorded yet, the month rollover booked the whole meter reading as last
  month's consumption (3783 kWh instead of the difference).
- `npm test` only ran the package checks; the unit tests now run with it.

## 0.0.2
- New VIS widget **Energy history**: bar chart switchable between day, month and year, with
  cooling and heating shown separately.
- Consumption now also covers the current and previous month, and keeps three series ready for
  charting: `stundenJson` (48 hours), `tageJson` (62 days) and `monateJson` (24 months).

## 0.0.1
- Initial version: own MQTT broker, dynamically created data points, writable controls.
