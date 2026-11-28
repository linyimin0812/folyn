# Document projet d'exemple · Plateforme de contenu Aurora

> Ceci est un document d'exemple Folyn : modifiez à gauche, consultez l'aperçu en direct à droite, les modifications sont enregistrées automatiquement.
> Changez un paragraphe ou renommez un nœud dans l'un des diagrammes : l'aperçu se re-rend instantanément.

## Aperçu du projet

| Élément | Détail |
| --- | --- |
| Projet | Plateforme de contenu Aurora |
| Période | 2026 Q1 – Q2 |
| Statut | En itération |
| Équipe | 4 backend · 2 frontend · 1 design |

## Architecture du système

```mermaid
flowchart LR
    C[Client] --> GW[Passerelle API]
    GW --> A["Service d'articles"]
    GW --> B[Service de recherche]
    A --> DB[(PostgreSQL)]
    A --> S[Stockage objet]
    B --> ES[(Elasticsearch)]
```

## Flux principal · Publier un article

```mermaid
sequenceDiagram
    autonumber
    actor U as Auteur
    participant E as Éditeur
    participant G as Passerelle
    participant A as Service d'articles
    U->>E: Cliquer sur « Publier »
    E->>G: POST /articles
    G->>A: Créer l'article
    A-->>G: 201 Created
    G-->>E: Publié
    E-->>U: Afficher comme publié
```

## Jalons

```mermaid
gantt
    title Premier semestre 2026
    dateFormat YYYY-MM-DD
    section Fondations
    Analyse des besoins :done, a1, 2026-01-06, 10d
    MVP de l'éditeur     :done, a2, after a1, 14d
    section Recherche
    Pipeline d'indexation :active, b1, 2026-02-02, 20d
    Recherche plein texte :b2, after b1, 15d
    section Publication
    Déploiement progressif :c1, 2026-04-01, 10d
```

## Machine à états de l'article

```mermaid
stateDiagram-v2
    [*] --> Brouillon
    Brouillon --> EnRevue: Soumettre
    EnRevue --> Publié: Approuver
    EnRevue --> Brouillon: Rejeter
    Publié --> Retiré: Retirer
    Retiré --> [*]
```

## À faire

- [x] Limitation de débit de la passerelle
- [ ] Surlignage des résultats de recherche
- [ ] Cache hors ligne mobile

## Continuez à essayer

- Placez le curseur sur n'importe quelle ligne : l'aperçu défile en synchronisation (cursor-sync)
- Double-cliquez sur un mot de l'aperçu pour sélectionner le texte
- Ce fichier est enregistré sous `~/.folyn/examples/folyn-demo.md` ; après avoir fermé l'onglet, cliquez sur « Essayer l'exemple » pour le rouvrir à tout moment
