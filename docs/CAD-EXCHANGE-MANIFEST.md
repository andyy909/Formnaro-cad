# CAD exchange manifest v1

The manifest describes the editable CAD exchange package. Its STEP payload
contains the exact solid geometry, assembly hierarchy and rigid placements.
The manifest adds stable identities and display names for solid definitions
and their occurrences.

## Header and coordinates

| Field | Required value in v1 |
| --- | --- |
| `format` | `formnaro-cad-exchange` |
| `version` | JSON integer 1 |
| `units.length` | `mm` |
| `units.angle` | `rad` |
| `coordinates.handedness` | `right` |
| `coordinates.up` | `+Z` |
| `step.sha256` | Lowercase SHA-256 hex digest of the exact accompanying STEP bytes |

Coordinates use X, Y, Z order with +X × +Y = +Z. The world frame shares the
STEP assembly origin and axes. Definition geometry uses its own local frame.
STEP placements map that geometry into the assembly. Writers convert units and
axes before export. Readers reject unsupported headers and a STEP payload
whose bytes do not match the digest.

## Definitions and occurrences

Both arrays require 1–500 records. Each definition contains an `id` and a
display `name`.Each occurrence adds a `definitionId` that refers to a
definition in the same manifest. Every definition must be used. IDs are
case-sensitive and unique within their array. Each ID starts with an ASCII
letter or digit and can contain letters, digits, hyphens and underscores, up to
96 characters total. Display names may repeat and support Unicode text up to
200 UTF-16 code units. Stable IDs survive renames, placement edits and
reordering. Package authors retain existing IDs through those operations and
allocate new IDs when creating definitions or occurrences.

The STEP payload carries a `FORMNARO-D-<id>` alias in each solid
definition's `PRODUCT` identifier and name. It carries a `FORMNARO-O-<id>` alias
in the name field of each corresponding `NEXT_ASSEMBLY_USAGE_OCCURRENCE`.
Assembly group names, hierarchy and placements come from STEP. The manifest
covers every solid leaf and each leaf has a unique occurrence alias. If an
assembly definition is reused, its leaf occurrences must still have distinct
aliases under each parent. The package writer can expand the assembly
structure to give each leaf its own usage while sharing its solid definition.

The reader checks the definition alias and the actual reference of each
occurrence. Repeated aliases are valid for the shared definition when they
resolve to the same STEP definition. An occurrence alias must resolve exactly
once. The reader rejects missing occurrences, additional occurrences and
conflicting assignments before returning a geometry tree. STEP entity
numbers, XCAF label paths and display names are unsuitable as package IDs.
An add-in resolves the aliases from the STEP fields. A generic CAD importer
may show the product name in the object tree even when the occurrence name
is present in the STEP file.
Formnaro reads each package STEP back through the native reader before it
creates the manifest. The payload follows the limits of that reader, including
30 MiB, 500 solid occurrences, 1000 tree entries and 12 levels.

## Sketches (optional)

`sketches` is an optional top-level array of sketch records. A geometry-only
manifest may omit it, and readers preserve that manifest shape.
Each sketch has exactly `id`, `definitionId`, `plane` and `curves`. Sketch IDs
use the stable ID syntax, are unique across the manifest, and `definitionId`
must resolve to a definition in the same manifest. Sketch order is significant
and readers return it unchanged.

`plane` has exactly `origin`, `xAxis` and `yAxis`. They are finite 3-vectors in
the definition-local frame. `origin` is in mm. `xAxis` and `yAxis` are unit
direction vectors and are perpendicular within 1e-9. The plane normal is
`xAxis × yAxis`. A sketch point `[u, v]` maps to
`origin + u * xAxis + v * yAxis` in the definition's frame.

`curves` is a non-empty ordered array. Curve IDs use the
stable ID syntax and are unique within their sketch. Only two curve types
exist:

| Type | Fields | Meaning |
| --- | --- | --- |
| `line` | `id`, `type`, `start`, `end` | Finite 2D start and end points in mm that must differ |
| `circle` | `id`, `type`, `center`, `diameter` | Finite 2D center in mm and a positive finite diameter in mm |

Curves are independent records; a sketch itself neither closes loops nor
connects endpoints. Open and ordered line chains therefore round-trip
unchanged. Extrusion features opt in to a profile by naming its curves in
order (see below).
Readers reject unknown fields, unsupported curve types, duplicate IDs,
non-finite numbers, non-unit or non-perpendicular axes and malformed records.

Example, with definitions and occurrences omitted:

```json
{
  "sketches": [
    {
      "id": "outline-left",
      "definitionId": "bearing-a",
      "plane": {
        "origin": [10, 20, 30],
        "xAxis": [1, 0, 0],
        "yAxis": [0, 0.6, 0.8]
      },
      "curves": [
        { "id": "edge-1", "type": "line", "start": [0, 0], "end": [20, 0] },
        { "id": "edge-2", "type": "line", "start": [20, 0], "end": [20, 10] },
        { "id": "edge-3", "type": "line", "start": [20, 10], "end": [0, 10] },
        { "id": "bore", "type": "circle", "center": [10, 5], "diameter": 6 }
      ]
    }
  ]
}
```

The package STEP uses AP214 and the same native geometry path as Formnaro's
ordinary STEP export. The ordinary export continues to use display names.
The current manifest scope covers geometry binding, optional sketches, named
length parameters and the first feature types. Joints and the package archive
are specified in the subsequent exchange tickets.

## Parameters (optional)

`parameters` is an optional top-level array of named length parameters. It is
independent of `sketches` and `features`; a manifest may omit it or carry an
empty array. Each parameter has exactly `id`, `name` and `value`.

| Field | Rule |
| --- | --- |
| `id` | Stable ID syntax, unique within `parameters`, case-sensitive |
| `name` | Display name with the same rules as definition names |
| `value` | Finite JSON number greater than zero, in mm |

`units.length` already fixes the unit, so there is no unit field and no
implicit conversion. Angle parameters, formulas and references between
parameters are not part of v1. A parameter is manifest-scoped, not geometry and
not per occurrence; editing `value` or `name` keeps its identity, changing `id`
creates a new parameter. Writers retain existing IDs when values change.

Feature fields bind parameters by ID (`lengthParameterId`,
`diameterParameterId`), so a parameter ID may equal a sketch or curve ID
without ambiguity. Each field name selects its namespace, exactly like sketch
IDs (manifest-wide) and curve IDs (sketch-local). A binding to an unknown
parameter is rejected instead of being dropped.

A parameter may be referenced by several features. An unreferenced parameter
is accepted: a writer may prepare a named dimension before a feature consumes
it. Writers should still emit only parameters they intend to keep, because an
unreferenced value does not describe current geometry.

## Features (optional)

`features` is an optional top-level array of construction records. The array is
the operation order per definition; features of different definitions may
interleave and their relative order is meaningless. A feature carries
`definitionId` and `sketchId`. The sketch must resolve and belong to the same
definition, so a feature cannot reach into another part's frame. Sketches stay
pure geometry: readers never derive features from curves, and a circle in a
sketch is not implicitly a hole.

Every definition may have at most one extrusion. Holes must follow the
extrusion of their own definition; a hole before it is rejected because there
is no material to cut. Feature IDs use the stable ID syntax and are unique
within `features`, case-sensitive.

### Extrusion

An extrusion record has exactly `id`, `definitionId`, `type`, `sketchId`,
`profile` and `lengthParameterId`, with `type` equal to `extrude`.

`profile` names either exactly one `circle` curve of the referenced sketch, or
an explicitly ordered list of at least three distinct `line` curves. Each line
is consumed in the given order, every line's `end` must equal the next line's
`start` exactly, and the last `end` must equal the first `start`. Cyclic
rotation and a reversed traversal are accepted when they close; line records
stay directed, so a reversing writer swaps `start` and `end` in its copies.
A reversed list alone therefore does not close. Unused curves of the sketch,
including circles, remain valid and round-trip unchanged.

Material occupies the closed profile swept from the sketch plane along the
positive plane normal `xAxis × yAxis` by the length parameter's value. The
normal is unit length because the plane axes are unit and perpendicular; there
is no direction or symmetric field in v1.

### Hole

A hole record has exactly `id`, `definitionId`, `type`, `sketchId`,
`position`, `diameterParameterId` and `extent`, with `type` equal to `hole`.

`position` is `[u, v]`, two finite numbers in mm in the referenced sketch's
local UV plane. The hole axis is the plane normal through
`origin + u * xAxis + v * yAxis`. `extent` is exactly `through`, so the hole
removes material along both axis directions and cuts the whole body. The
diameter comes from the bound parameter; the feature carries no literal
diameter and no sketch circle is consumed. A hole may use a different sketch
of the same definition than the extrusion.

### Validation scope

Validation checks references, record shapes, positivity, ordering and exact
endpoint closure. Geometric validity is intentionally left to the later CAD
reconstruction: self-intersecting or self-touching profiles, repeated profile
vertices, hole containment and wall thickness are not validator rules, and
neither is agreement between the described construction and the STEP solid.
A hole that only partially overlaps the plate is legal CAD and is decided when
the material operations are evaluated.

Validated manifests contain fresh copies of all records and arrays, like the
earlier F3 sections. Optional sections that are absent stay absent; present but
empty arrays stay empty and round-trip unchanged.

## Synthetic example

The following manifest is synthetic test data, not a real model. It shows the
optional sections with a 20 × 10 plate, a plate thickness parameter and one
through-hole.

```json
{
  "format": "formnaro-cad-exchange",
  "version": 1,
  "units": { "length": "mm", "angle": "rad" },
  "coordinates": { "handedness": "right", "up": "+Z" },
  "step": { "sha256": "0000000000000000000000000000000000000000000000000000000000000000" },
  "definitions": [{ "id": "plate", "name": "Beispielplatte" }],
  "occurrences": [{ "id": "plate-1", "name": "Beispielplatte", "definitionId": "plate" }],
  "parameters": [
    { "id": "plate-thickness", "name": "Plattenstärke", "value": 8 },
    { "id": "bore-diameter", "name": "Bohrungsdurchmesser", "value": 6 }
  ],
  "sketches": [
    {
      "id": "outline",
      "definitionId": "plate",
      "plane": { "origin": [0, 0, 0], "xAxis": [1, 0, 0], "yAxis": [0, 1, 0] },
      "curves": [
        { "id": "bottom", "type": "line", "start": [0, 0], "end": [20, 0] },
        { "id": "right", "type": "line", "start": [20, 0], "end": [20, 10] },
        { "id": "top", "type": "line", "start": [20, 10], "end": [0, 10] },
        { "id": "left", "type": "line", "start": [0, 10], "end": [0, 0] }
      ]
    }
  ],
  "features": [
    {
      "id": "plate-body",
      "definitionId": "plate",
      "type": "extrude",
      "sketchId": "outline",
      "profile": ["bottom", "right", "top", "left"],
      "lengthParameterId": "plate-thickness"
    },
    {
      "id": "bore",
      "definitionId": "plate",
      "type": "hole",
      "sketchId": "outline",
      "position": [10, 5],
      "diameterParameterId": "bore-diameter",
      "extent": "through"
    }
  ]
}
```

The digest is 64 zeros because the package writer is a later ticket; a real
manifest carries the digest of its own STEP payload.
