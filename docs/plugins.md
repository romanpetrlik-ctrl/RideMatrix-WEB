# Plugins

Menu **Plugins** (`/plugins`, pouze superuser, CSRF u všech POST) je jedna stránka s kartami volitelných modulů.

## Pravidlo

- **Settings** = provozní nastavení aplikace.
- **Plugins** = volitelné moduly (Free / Premium), např. IntelliFlight.
- Menu má nejvýše dvě úrovně.

## Karta pluginu

Název, popis, štítek **Free** / **Premium**, stav a tlačítko **Settings** (na `settingsRoute` pluginu).

Stavy:

- Free modul je vždy *Enabled*.
- Premium modul: *Enabled* / *Disabled* podle řádku v `operator_module_entitlements`; bez řádku je *Requires licence* (karta se zobrazuje i tak, s nápovědou `licenceHint`).

Filtr `?filter=` : `all` (výchozí), `free`, `premium`, `enabled`.

## Přidání nového pluginu

Stránku není třeba upravovat. Modul při registraci (`src/modules/registry.ts`) uvede `meta`:

```ts
meta: {
  name: "Název",
  description: "Krátký popis",
  tier: "free" | "premium",
  settingsRoute: "/plugins/<klíč>",
  licenceHint: "Jak plugin aktivovat" // volitelné
}
```

Klíč modulu je klíč registrace. Stavy premium modulů čte `moduleEntitlementStates()` v `src/modules/entitlements.ts`.
Vlastní stránku nastavení pluginu je nutné přidat jako route (viz `src/routes/plugins.ts`).

## IntelliFlight

Nastavení je na `/plugins/intelliflight`; starý `/settings/booking-integrations/intelliflight` přesměrovává (GET 302, POST 307). Viz `docs/intelliflight.md`.
