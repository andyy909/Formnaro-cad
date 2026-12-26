# Mechanische Baugruppen

**Entwicklungsstand.** Diese Werkzeuge sind noch nicht Teil der [regulären Windows-Ausgabe](AKTUELLER-STAND.md).

Der Vorschaubefehl `machine` erzeugt native CAD-Körper, bearbeitbare Gruppenquellen
und Gelenke. Jede Familie besitzt im KI-Kontext unter `machineParts` ein Beispiel,
Vorgabewerte unter `params` und Wertebereiche unter `limits`. Alle Maße gelten in
Millimetern, Winkel in Grad. Nach der Vorschau lässt sich die Baugruppe gemeinsam
übernehmen und in einem Schritt rückgängig machen.

```json
{
  "op": "machine",
  "type": "screwDrive",
  "as": "hub",
  "axis": "X",
  "pos": [0, 0, 40],
  "params": {"diameter": 16, "pitch": 4, "starts": 2, "length": 160}
}
```

`as` benennt den Basiskörper und bildet das Präfix aller weiteren Aliasse und
Gelenk-IDs. Ein Beispiel für eine Bewegung im selben Auftrag ist
`{"op":"joint","action":"move","values":[{"jointId":"hub_rotation","value":90}]}`.
Die rechtsgängige Spindel im Beispiel bewegt die Mutter um −2 mm entlang X.
Ein optionales `parentId` bindet die Basis starr an eine vorhandene Wurzel-ID oder
einen früheren Alias wie `"$schlitten"`. Die Position bleibt in Weltkoordinaten.
Die lokale Z-Richtung wird mit `axis` auf X, Y oder Z gelegt. Voreinstellung ist Z.

| Typ | Bezugspunkt für `pos` | Gelenk-IDs hinter dem Präfix | Mechanik |
|---|---|---|---|
| `screwDrive` | Gewindemitte | `_rotation`, `_travel` | Trapezspindel, abgesetzte Zapfen, Buchsen, Flanschmutter. Vorschub pro Umdrehung aus Steigung und Gangzahl. |
| `bearing` | Lagermitte | `_rotation`, `_orbit` | Innenring und umlaufender Rollensatz mit zwei Käfigringen. Einzelrollendrehungen sind zusammengefasst. |
| `shaft` | Wellenmitte | starr | Abgesetzte Welle mit zwei Sicherungsnuten und Passfedernut. |
| `linearGuide` | Mitte des Schienenkopfs | `_travel` | T-Profil, Endanschläge und Wagen mit vier Bohrungen. |
| `coupling` | Flanschkontakt | starr | Zwei Naben, vier durchgehende Bolzen mit Kopf und Gegenmutter. |
| `boltedJoint` | Trennfläche der Platten | starr | Zwei Platten, Durchgangsbohrungen, zwei Scheiben, Schraube und Mutter mit Gewinde. |
| `gearPair` | Mitte zwischen den Achsen | `_rotationA`, `_rotationB` | Stirnräder mit gemeinsamer Lagerplatte und gekoppelter Gegendrehung. |
| `driveUnit` | Motormitte | `_rotation` | Rotor, Welle, Kupplung, Abtriebsbuchse und Abtriebswelle. |
| `cable` | Mitte zwischen den beiden Endpunkten | `_bend1` bis `_bendN` für N Gelenke | Hohler Gelenkschlauch mit einstellbarer Anfangsbiegung und einzelnen Schwenkgelenken in der lokalen XZ-Ebene. |
| `toolHolder` | Mitte der Aufnahme | `_rotation` | Spindel, geschlitzte Zange, Spannmutter und Fräser mit geraden Spannuten an der negativen Achsseite. |

Nach der Erzeugung sind Änderungen an den einzelnen Quellen möglich. Die
Familienparameter werden beim Erzeugen ausgewertet. Für geänderte
Baugruppenabmessungen sind Passungen und Bewegungsgrenzen erneut zu prüfen.
Die Modelle dienen der Konstruktion und der kinematischen Prüfung. Die Vorgaben
sind keine festgelegten Normtoleranzen oder Festigkeitsnachweise.
