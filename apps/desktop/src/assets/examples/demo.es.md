# Documento de proyecto de ejemplo · Plataforma de contenidos Aurora

> Este es un documento de ejemplo de Folyn: edita a la izquierda, mira la vista previa en vivo a la derecha y los cambios se guardan automáticamente.
> Prueba a cambiar un párrafo, o renombra un nodo de uno de los diagramas: la vista previa se vuelve a renderizar al instante.

## Resumen del proyecto

| Campo | Valor |
| --- | --- |
| Proyecto | Plataforma de contenidos Aurora |
| Periodo | 2026 Q1 – Q2 |
| Estado | En iteración |
| Equipo | 4 backend · 2 frontend · 1 diseño |

## Arquitectura del sistema

```mermaid
flowchart LR
    C[Cliente] --> GW[API Gateway]
    GW --> A[Servicio de artículos]
    GW --> B[Servicio de búsqueda]
    A --> DB[(PostgreSQL)]
    A --> S[Almacenamiento de objetos]
    B --> ES[(Elasticsearch)]
```

## Flujo principal · Publicar un artículo

```mermaid
sequenceDiagram
    autonumber
    actor U as Autor
    participant E as Editor
    participant G as Gateway
    participant A as Servicio de artículos
    U->>E: Clic en «Publicar»
    E->>G: POST /articles
    G->>A: Crear artículo
    A-->>G: 201 Created
    G-->>E: Publicado
    E-->>U: Mostrar como publicado
```

## Hitos

```mermaid
gantt
    title Primer semestre de 2026
    dateFormat YYYY-MM-DD
    section Base
    Análisis de requisitos :done, a1, 2026-01-06, 10d
    MVP del editor         :done, a2, after a1, 14d
    section Búsqueda
    Pipeline de índices    :active, b1, 2026-02-02, 20d
    Búsqueda de texto completo :b2, after b1, 15d
    section Lanzamiento
    Publicación gradual    :c1, 2026-04-01, 10d
```

## Máquina de estados del artículo

```mermaid
stateDiagram-v2
    [*] --> Borrador
    Borrador --> EnRevisión: Enviar
    EnRevisión --> Publicado: Aprobar
    EnRevisión --> Borrador: Rechazar
    Publicado --> Retirado: Retirar
    Retirado --> [*]
```

## Pendientes

- [x] Rate limit del gateway
- [ ] Resaltado de resultados de búsqueda
- [ ] Caché sin conexión para móvil

## Sigue probando

- Pon el cursor en cualquier línea y la vista previa se desplazará en sincronía (cursor-sync)
- Haz doble clic en una palabra de la vista previa para seleccionar el texto
- Este archivo se guarda en `~/.folyn/examples/folyn-demo.md`; tras cerrar la pestaña puedes volver a abrirlo con «Probar ejemplo»
