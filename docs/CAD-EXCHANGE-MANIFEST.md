# CAD exchange manifest v1

The manifest describes the editable CAD exchange package. Its STEP payload
contains the exact solid geometry, assembly hierarchy and rigid placements.
The manifest adds stable identities and display names for solid definitions
and their occurrences. Optional sections add sketches, length parameters,
features and joints.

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

## Package archive

The v1 package is a ZIP archive. Its top level contains exactly two entries:

| Entry | Content |
| --- | --- |
| `manifest.json` | The validated manifest as UTF-8 JSON |
| `geometry.step` | The unchanged STEP bytes of the same package |

`step.sha256` is computed over exactly the bytes stored in `geometry.step`. The
archive adds no further entries, folders or metadata documents; assembly
structure, display hierarchy and placements stay in the STEP payload. The file
extension for the export dialog is not part of v1.

The writer path has two callable layers:

- `src/cad-exchange-package-step.js` provides `exportCadExchangeStep`, which
  validates the parts, writes the STEP payload with its stable definition and
  occurrence aliases and returns `{ manifest, stepBytes }`. This STEP/payload
  path and its existing callers stay unchanged.
- `src/cad-exchange-package.js` provides `exportCadExchangePackage`, which takes
  the same geometry arguments plus an optional plain object with `sketches`,
  `parameters`, `features` and `joints`, validates them through this manifest
  contract and returns the ZIP bytes. `createCadExchangeArchive(manifest,
  stepBytes)` writes an archive from an already validated manifest and checks
  its digest again before writing.

A geometry-only package simply omits the optional object, so the manifest keeps
the geometry-only shape. Invalid or ambiguous data raises an error before any
archive exists: unknown references and duplicate IDs follow the section rules
above, unknown optional section names are rejected, and the writer refuses STEP
bytes whose SHA-256 does not match the manifest. The validator remains the
single owner of record rules; the writer only merges validated optional
sections into the geometry manifest.

The writer applies the same v1 size contract as the reader, exported by
`src/cad-exchange-package-limits.js`: at most 4 MiB stored UTF-8 manifest, the
128 MiB STEP limit and 132 MiB + 64 KiB for the finished ZIP. An oversized
manifest, STEP payload or archive is rejected with a German message before the
ZIP is returned, so the writer never produces a package that its own reader
would refuse because of a different limit.

## Package reading

`src/cad-exchange-package-read.js` provides the callable reader
`importCadExchangePackage(oc, archiveBytes)`. It takes the ZIP bytes as data in
memory and returns `{ manifest, tree, report }` only after the complete package
check:

- The archive is a `Uint8Array` of at most 132 MiB + 64 KiB. The payload budget
  inside it is 132 MiB, formed by the 128 MiB STEP limit and the 4 MiB manifest
  limit. ZIP headers, names, data descriptors and the end record use the
  separate 64 KiB allowance, so framing never shrinks the payload budget.
  Writer and reader share these values through
  `src/cad-exchange-package-limits.js`; the reader re-exports them as
  `CAD_EXCHANGE_PACKAGE_LIMITS`.
- The top level contains exactly the two unique entries of the archive section.
  Folders, unknown names, duplicate names, missing entries and empty entries are
  rejected. The reader reads the central directory first and rejects an entry
  whose declared uncompressed size exceeds its limit or whose combined declared
  size exceeds the payload budget.
- ZIP64 is accepted only in the form the ZIP library supports: an archive with
  a ZIP64 end record may use entry-level ZIP64 extras. Entry-level ZIP64 extras
  without that end record are reported as an unsupported ZIP64 format. Their
  `0xffffffff` fields are placeholders, not sizes, so this case is never
  reported as an oversized entry.
- `manifest.json` is strict UTF-8 without a byte-order mark and valid JSON. The
  existing v1 validator checks the header, definitions, occurrences and every
  optional section. The returned manifest is the validated copy, so a
  geometry-only package keeps the geometry-only shape.
- ZIP integrity is checked for both entries: the bytes that fflate inflates
  must match both the declared uncompressed length and the central-directory
  CRC-32. Corrupted, truncated and internally inconsistent archives are
  rejected.
- `geometry.step` must start with the Part 21 header and match `step.sha256`.
  The existing `importCadExchangeStep` then checks the digest and binds the
  native STEP geometry and placements through the definition and occurrence
  aliases. Missing, additional or conflicting aliases reject the package.
- The returned `tree` is the local assembly tree from the native reader. A group
  has `name` and `children`; a leaf adds `occurrenceId`, `definitionId`,
  `definitionName`, `worldTransform`, `brep` and `stats`. The transform uses the
  same column-major millimetre convention as other STEP imports.
- Reading changes no project, writes no host file and executes no package data.
  The native STEP limits still apply: 128 MiB, 500 solid occurrences, 1000 tree
  entries and 12 levels. Nothing is returned partially.

The reader is the preview entry point and returns the import report described
below. F9 adopts the checked tree through the normal CAD transaction; the
desktop import dialog is integrated, while add-ins remain separate follow-up
work.

## Import report

After the complete package check succeeds, the reader returns
`{ manifest, tree, report }`. `src/cad-exchange-import-report.js` provides the
pure builder `createCadExchangeImportReport(manifest, tree)`, which the reader
calls with its already validated manifest and placed preview tree. The report
is a reading summary only: it creates no project object, file or dialog, and it
neither changes its inputs nor repeats the package check. Package errors stay
errors, so a damaged or contradictory package never yields a partial report.

The report contains exactly one row per solid leaf in the order of the checked
STEP assembly tree. `row` is the 1-based position. `occurrenceId` identifies the
row uniquely and `definitionId` binds the design data of the shared definition.
`name` and `definitionName` are display information only and may repeat, so
same-named parts and several instances of one definition stay distinguishable
by their row and occurrence ID.

Every row reports `geometrySource: "step"`: the actual preview geometry is the
bound STEP body of that occurrence, not a rebuilt model. The optional manifest
sections are listed as design data next to it. The `status` distinguishes three
cases per definition:

| `status` | Meaning |
| --- | --- |
| `construction-features` | The definition has at least one feature. `features` names every feature with its type and sketch, and `sketches` names every sketch of the definition. |
| `sketches-without-features` | The definition has sketches but no features. `sketches` names them; `features` is empty. |
| `step-geometry` | The definition has neither sketches nor features. Both lists are empty; the part is pure STEP preview geometry. |

`sketches` keeps manifest order and contains `{ id, curveCount }`.
`features` keeps manifest order and contains `{ id, type, sketchId, parameters }`.
A feature's `parameters` contains exactly the length or diameter parameter it
references, as `{ role, id, name, value }` with `role` `length` for an extrusion
and `diameter` for a hole. Parameters are therefore never inferred from names or
geometry: an unreferenced prepared parameter does not appear at all, while a
shared parameter appears in each referencing feature. Dimension values are the
manifest design values, not measurements of the STEP solid.

`joints` lists only the joints whose exact `parentOccurrenceId` or
`childOccurrenceId` is this row's occurrence, in manifest order, as
`{ id, name, kind, role }` with `role` `parent` or `child`. A joint therefore
appears exactly on its two endpoint rows and never on another instance of the
same definition.

The top-level `reconstruction: false` states that F8 reads an exported package
and has not reconstructed anything. `nativeEditability: "not-checked"` leaves
native editability explicitly open: the report neither confirms nor denies it,
because F8 does not examine that question. Those fields and the per-row status
describe the package content; F9 adopts the STEP geometry as exact imported
bodies and keeps this report as supplied design data. They are not a promise of
native editability.

## Project adoption (F9)

The desktop import uses the Windows file extension `.fnexchange`
(`CAD_EXCHANGE_IMPORT_EXTENSION` in `src/cad-exchange-package.js`). The
controller entry point is:

```js
cad.previewExchangePackage(
  { bytes, name }, // Uint8Array of the archive and the .fnexchange file name
  { revision, signal, label }, // existing CAD preview options
);
```

`bytes` is copied before the first await, so the caller cannot change the
checked archive while the native preview runs. `revision` must be the confirmed
project revision. The same operation is available through the existing CAD
command router as `{kind: 'importExchangePackage', bytes, options: {name}}` on
the private project draft. `src/cad-exchange-package-adopt.js` runs the F7/F8
reader and `importStepProject` on that draft, then the existing native rebuild
validates the result.

- The assembly tree becomes project folders. Each leaf becomes exactly one CAD
  body per occurrence with the checked STEP BRep and world placement. Equal
  display names stay separate occurrences.
- Shared reader definitions become one project definition with fresh `step-…`
  IDs. Existing project definitions are kept and never matched by name or equal
  geometry, so a second import receives its own IDs.
- The returned `report` is the F8 report of the same checked package. It
  contains no project nodes, folders, BRep or statistics, so the preview's
  project is the only copy of the adopted geometry.
- A valid package is one preview and one Apply. The existing project transaction
  records all new bodies and folders as one Undo entry; one Redo restores them.
- Manifest sketches, parameters, features and joints remain supplied data in the
  report (`reconstruction: false`, `nativeEditability: "not-checked"`). They are
  not rebuilt as native features or joints.
- An invalid package, a failed build, an aborted signal and a stale preview
  leave the confirmed project and its history unchanged. The controller and
  router reject the operation unless it starts from the confirmed revision.

### Normal desktop import

File selection and drag-and-drop recognise the package by
`isCadExchangeImportName` in `src/cad-exchange-package.js`; `exchangeMainFile`
in `src/exchange-formats.js` and the `#import-file` accept list include the
suffix. The normal import dialog shows one summary of the F8 report before the
take-over: parts, definitions and the supplied manifest data (sketches,
features, joints) as counts, explicitly as supplied data without a claim of
native editability. "Importieren" takes over the checked preview as one project
operation and "Abbrechen" discards it, so neither path needs a second dialog.

`placeImportedProposal` applies the usual import bookkeeping but keeps the
checked package coordinates: a free import placement does not shift the stored
occurrence placements. Imported nodes carry the full `.fnexchange` file name in
`metadata.importedFile` and the project's STEP file type, because the project
metadata vocabulary describes the adopted geometry. The Easy workspace rejects
the package in the mesh domain like every other CAD-only format.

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
128 MiB, 500 solid occurrences, 1000 tree entries and 12 levels.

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

Curves are independent records. A sketch itself neither closes loops nor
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
length parameters, the first feature types and joints. The package archive is
specified in [Package archive](#package-archive); the package reader is
specified in [Package reading](#package-reading).

## Parameters (optional)

`parameters` is an optional top-level array of up to 500 named lengths. Each
record has exactly the following fields.

| Field | Rule |
| --- | --- |
| `id` | Stable ID syntax, unique within `parameters`, case-sensitive |
| `name` | Display name with the same rules as definition names |
| `value` | Finite JSON number greater than zero, in mm |

Features reference parameters by ID. Names and values may change while IDs
remain stable. Multiple features may share a parameter. A writer can prepare a
named length before binding it to a feature. Parameter, sketch and feature IDs
use separate namespaces.

## Features (optional)

`features` is an optional top-level array of up to 500 construction records.
Array order defines the operation sequence within each definition. Records
from different definitions may interleave. Each feature ID follows the stable
ID syntax and is unique within the array. Its `definitionId` and `sketchId`
must resolve to records for the same part definition.

A definition can have one extrusion. Each hole must follow the extrusion of
its own definition.

### Straight extrusion

An extrusion record has exactly `id`, `definitionId`, `type`, `sketchId`,
`profile` and `lengthParameterId`. The `type` is `extrude` and
`lengthParameterId` resolves to the extrusion length.

`profile` names one circle from the sketch or at least three distinct lines
from the sketch in traversal order. Each line's endpoint must coincide exactly
with the next line's start, including the transition from the last line to the
first. A writer can reverse traversal by reversing the order and swapping
each line's start and end. Other sketch curves are preserved.

The extrusion sweeps the profile along the positive plane normal
`xAxis × yAxis` for the specified length.

### Through-hole

A hole record has exactly `id`, `definitionId`, `type`, `sketchId`,
`position`, `diameterParameterId` and `extent`. The `type` is `hole`.
The diameter comes from the parameter referenced by `diameterParameterId`.

`position` is a pair of finite coordinates `[u, v]` in mm. The axis passes
through `origin + u * xAxis + v * yAxis` along the sketch plane normal.
The `extent` is `through`, so the cut extends in both axial directions.
A hole may reference a different sketch of the same definition.

### Validation and compatibility

The validator checks references, record shapes, lengths, ordering and exact
endpoint closure. CAD reconstruction checks profile topology, material
intersection and agreement with the STEP solid.

Validation copies records and arrays. The version stays 1. Manifests with
absent sections or explicit empty arrays retain that shape.

## Joints (optional)

`joints` is an optional top-level array of up to 256 joint records. A
geometry-only manifest may omit it, and readers preserve that manifest shape.
Array order is significant and readers return it unchanged. Joint IDs use the
stable ID syntax, are unique within `joints` and use their own namespace; they
survive renames, limit edits and reordering.

A joint has exactly `id`, `name`, `kind`, `parentOccurrenceId`,
`childOccurrenceId`, `parentFrame`, `childFrame` and, for moving joints,
`limits`. The kind selects the motion and the limit unit.

| Kind | Motion of the child | `limits` |
| --- | --- | --- |
| `fixed` | none, rigid connection | absent |
| `revolute` | rotation about the frame's +Z axis | required, rad |
| `prismatic` | translation along the frame's +Z axis | required, mm |

`parentOccurrenceId` and `childOccurrenceId` must resolve to two different
occurrences of the same manifest. Joint endpoints therefore bind to the STEP
payload through the occurrence aliases: a joint reaches the exact placed body
without naming a definition, an entity number or a label path.

### Attachment frames

`parentFrame` and `childFrame` have exactly `origin`, `xAxis` and `yAxis` and
follow the sketch plane rules: finite 3-vectors, `origin` in mm, `xAxis` and
`yAxis` of unit length and perpendicular within 1e-9. The frame is right-handed
with `zAxis = xAxis × yAxis`, which is the joint axis. A stored third axis is
rejected, so a frame cannot be sheared, scaled or mirrored. `parentFrame` is
given in the parent occurrence's local body frame, `childFrame` in the child's;
both are the definition geometry frame as placed by the occurrence's STEP
placement. A consumer applies the occurrence placement to obtain world
coordinates.

### Zero pose and limits

A joint is described at its zero pose: `placement(parent) ∘ parentFrame` and
`placement(child) ∘ childFrame` name the same world frame. A `revolute` joint
turns the child about that frame's +Z axis by a right-handed angle, a
`prismatic` joint moves it along +Z. A consumer derives the child placement
from the parent placement and the joint value. The manifest carries no current
value, because the pose is application state rather than design data.

`limits` has exactly `min` and `max`. Both are finite numbers with
`min <= max`; equal bounds describe a locked joint. Revolute bounds are in rad
and stay within ±200π rad, the stored range of 36000° or 100 turns. Prismatic
bounds are in mm and stay within ±100000 mm. `fixed` joints carry no limits.

Example fragment for a manifest whose occurrences `plate-1` and `plate-2`
share the example plate definition:

```json
{
  "joints": [
    {
      "id": "plate-hinge",
      "name": "Drehgelenk",
      "kind": "revolute",
      "parentOccurrenceId": "plate-1",
      "childOccurrenceId": "plate-2",
      "parentFrame": { "origin": [0, 0, 0], "xAxis": [1, 0, 0], "yAxis": [0, 1, 0] },
      "childFrame": { "origin": [20, 0, 0], "xAxis": [0, -1, 0], "yAxis": [1, 0, 0] },
      "limits": { "min": -1.5707963267948966, "max": 1.5707963267948966 }
    }
  ]
}
```

The validator checks joint kinds, stable and unique IDs, resolvable and
distinct occurrence references, finite rigid frames and ordered bounds. It
accepts several joints on one occurrence and closed chains, because a manifest
describes design intent; whether a mechanism can be rebuilt is decided during
CAD reconstruction. Joints, sketches and features share no ID namespace.

## Synthetic example

This synthetic manifest describes a 20 × 10 plate with a thickness parameter
and one through-hole.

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

The zero digest marks this synthetic example. A package manifest carries the
digest of its STEP payload.
