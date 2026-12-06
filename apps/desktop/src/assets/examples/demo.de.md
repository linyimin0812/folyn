# Beispiel-Projektdokument · Aurora Content-Plattform

> Dies ist ein Folyn-Beispieldokument. Bearbeite den formatierten Inhalt direkt. Änderungen werden automatisch gespeichert.
> Ändere einen Absatz oder bearbeite den Quelltext eines Diagramms. Das Ergebnis wird an derselben Stelle aktualisiert.

## Projektüberblick

| Punkt | Inhalt |
| --- | --- |
| Projekt | Aurora Content-Plattform |
| Zeitraum | 2026 Q1 – Q2 |
| Status | In Iteration |
| Team | 4 Backend · 2 Frontend · 1 Design |

## Systemarchitektur

```mermaid
flowchart LR
    C[Client] --> GW[API-Gateway]
    GW --> A[Artikel-Dienst]
    GW --> B[Such-Dienst]
    A --> DB[(PostgreSQL)]
    A --> S[Objektspeicher]
    B --> ES[(Elasticsearch)]
```

## Kernfluss · Einen Artikel veröffentlichen

```mermaid
sequenceDiagram
    autonumber
    actor U as Autor
    participant E as Editor
    participant G as Gateway
    participant A as Artikel-Dienst
    U->>E: „Veröffentlichen“ klicken
    E->>G: POST /articles
    G->>A: Artikel anlegen
    A-->>G: 201 Created
    G-->>E: Veröffentlicht
    E-->>U: Als veröffentlicht anzeigen
```

## Meilensteine

```mermaid
gantt
    title 2026 erstes Halbjahr
    dateFormat YYYY-MM-DD
    section Grundlagen
    Anforderungen klären :done, a1, 2026-01-06, 10d
    Editor-MVP           :done, a2, after a1, 14d
    section Suche
    Index-Pipeline        :active, b1, 2026-02-02, 20d
    Volltextsuche        :b2, after b1, 15d
    section Release
    Gestaffelter Rollout :c1, 2026-04-01, 10d
```

## Artikel-Zustandsautomat

```mermaid
stateDiagram-v2
    [*] --> Entwurf
    Entwurf --> InPrüfung: Einreichen
    InPrüfung --> Veröffentlicht: Freigeben
    InPrüfung --> Entwurf: Ablehnen
    Veröffentlicht --> Offline: Offline nehmen
    Offline --> [*]
```

## To-dos

- [x] Rate-Limiting im Gateway
- [ ] Hervorhebung der Suchergebnisse
- [ ] Offline-Cache für Mobilgeräte

## Probier weiter

- Setze den Cursor auf eine beliebige Zeile – die Vorschau scrollt synchron mit (cursor-sync)
- Doppelklicke auf ein Wort in der Vorschau, um den Text zu markieren
- Diese Datei liegt unter `~/.folyn/examples/folyn-demo.md`; nach dem Schließen des Tabs kannst du sie über „Beispiel ausprobieren“ jederzeit wieder öffnen
