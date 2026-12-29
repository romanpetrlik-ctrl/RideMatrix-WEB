# IntelliFlight

Volitelný modul, který na řádku bookingu s vyzvednutím na letišti zobrazí štítek s číslem letu. Veškerý kód je v `src/modules/intelliflight/` s jediným vstupním bodem `src/modules/intelliflight/index.ts`.

## Režimy

| Režim | Podmínka | Chování |
|---|---|---|
| FREE (výchozí) | modul není pro provozovatele zapnutý | Žádná volání AeroDataBox. Modrý štítek odkazuje na `https://planefinder.net/flight/<ČÍSLO>` (nebo na kořen, pokud číslo nemá platný tvar) a otevírá se v nové záložce s `rel="noopener noreferrer"`. |
| LICENSED | modul zapnutý v `operator_module_entitlements` | Barva podle živého stavu z AeroDataBox (cache v DB). |

## Barvy (LICENSED)

| Stav | Vzhled |
|---|---|
| `on_time` (zpoždění ≤ 15 min) | zelená |
| `delayed` (> 15 min) | oranžová, pod číslem „+N min" |
| `very_delayed` (> 30 min) | červená, pod číslem „+N min" |
| `diverted` | pozadí plynule střídá červenou a oranžovou (CSS animace) |
| `cancelled` | černá, bílý text |
| `unknown` | modrá, pod číslem malý text „unknown" |

Zelená se nikdy nezobrazí, pokud chybí živá data. AeroDataBox status `Unknown` je běžný (pouze rozpis) a nikdy neznamená zrušení; zrušení je pouze status `Canceled`.

Zpoždění = nejlepší čas příletu (`runwayTime` → `revisedTime` → `predictedTime`) − `scheduledTime`. Prahy jsou konstanty `INTELLIFLIGHT_DELAYED_MINUTES` (15) a `INTELLIFLIGHT_VERY_DELAYED_MINUTES` (30) v `classify.ts` (později konfigurovatelné). Používá se příletový čas.

## AeroDataBox

- RapidAPI, endpoint „Flight status (specific date)": `GET https://<host>/flights/number/<ČÍSLO>/<YYYY-MM-DD>`.
- Odpověď je pole; vybírá se záznam se shodným číslem letu (bez mezery, `FR 5524` → `FR5524`) a příletovým letištěm shodným s letištěm vyzvednutí (IATA kód z názvu letiště, např. `(BOH)`).
- `withFlightPlan`, `withLocation` a `withAircraftImage` se nepoužívají.
- Přihlašovací údaje pouze z prostředí: `AERODATABOX_RAPIDAPI_KEY`, `AERODATABOX_RAPIDAPI_HOST` (výchozí `aerodatabox.p.rapidapi.com`). Do repozitáře se nikdy necommitují.
- Timeout 8 s. Každá chyba degraduje na `unknown`; stránka kvůli modulu nikdy nespadne.

## Polling a cache

Úloha `npm run bookings:integrations` (jednou za minutu) volá `runModuleJobs()`. Modul zpracuje jen aktivní bookingy s vyzvednutím na letišti dnes a zítra, které jsou v okně ~24 h před vyzvednutím (a do 2 h po něm). Interval mezi dotazy na jeden let: >12 h 180 min, >4 h 60 min, >90 min 30 min, jinak 10 min. Jeden běh udělá nejvýše 60 volání. Výsledky jdou do tabulky `intelliflight_flight_status` (`fetched_at`); stránka čte pouze cache.

## Tabulky (migrace `0087_intelliflight_module`)

- `operator_module_entitlements (operator_id, module_key, enabled, …)`: licence modulů podle provozovatele.
- `intelliflight_flight_status`: cache stavu, klíč `(operator_id, flight_number, flight_date, arrival_iata)`.
- `intelliflight_api_usage`: záznam každého volání API (`operator_id`, `called_at`, výsledek `ok|no_data|error`) pro počítání spotřeby po provozovatelích, např. `SELECT operator_id, count(*) FROM intelliflight_api_usage GROUP BY 1`.

## Architektura a licencování

- Jádro zná jen malé rozhraní v `src/modules/registry.ts`: `registerModule`, extension point `flightBadges` (používá `src/services/booking-dashboard.ts`) a `runJob`. Registrace probíhá v `src/modules/index.ts` (server i job). Selhání modulu jádro nerozbije.
- Aplikace je dnes jedna instalace s jedním provozovatelem (`operators`, aktuální provozovatel z `system_setup_state.operator_id`). Entitlement je proto klíčovaný `operator_id` a zapíná se v *Plugins → IntelliFlight* (`/plugins/intelliflight`; starý `/settings/booking-integrations/intelliflight` přesměrovává) (superuser, CSRF). Štítek letu s odkazem na PlaneFinder funguje i bez licence. Při přechodu na více provozovatelů stačí nahradit `currentOperatorId()` v `src/modules/entitlements.ts` rozlišením tenanta z požadavku; schéma se nemění.
- Cache i spotřeba API jsou po provozovatelích.

## Mimo rozsah (budoucí placený doplněk)

Detailní fáze letu (pojíždění, ve vzduchu, odhad dosednutí, příjezd k gate) a notifikace dispečerům/řidičům/zákazníkům (SMS, WhatsApp, e-mail). Návrh to umožňuje: nové extension pointy v `registry.ts` a další stavy v `classify.ts`.

## Důležité před nabídnutím třetím stranám

Před poskytnutím modulu externím provozovatelům (subscription) je nutné ověřit podmínky RapidAPI / AeroDataBox pro redistribuci dat (sdílení dat letů více zákazníkům, limity, atribuce, cena za volání).
