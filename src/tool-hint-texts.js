// German short hints for the PC window. Every movable tool gets its layout key from
// LAYOUT_DEFAULTS.zones as data-layout-key (see src/layout-ui.js), plain buttons keep
// their data-action and the sketch quick tools carry data-sketch-quick-tool.
const HINTS = Object.freeze({
  new: 'Startet ein neues, leeres Projekt. Sichere vorher, was du behalten willst.',
  open: 'Öffnet ein gespeichertes Projekt von deiner Festplatte.',
  save: 'Speichert das vollständige Projekt als Datei. Strg+S macht dasselbe.',
  projects: 'Zeigt die letzten Projekte und Projektordner, damit du weiterarbeiten kannst.',
  import: 'Liest STL, OBJ, SVG, DXF, 3MF, GLB und STEP als neue Teile ein.',
  'stl-to-step': 'Prüft eine STL-Datei, repariert sie und gibt sie als STEP aus.',
  export: 'Gibt die sichtbaren Teile als Datei aus. Das Format wählst du im Dialog.',
  ai: 'Öffnet die KI-Werkstatt für Vorschläge und Änderungen am Modell.',
  settings: 'Öffnet die Einstellungen für Sprache, Darstellung und Speicherorte.',
  undo: 'Nimmt den letzten Schritt zurück. Strg+Z macht dasselbe.',
  redo: 'Holt einen zurückgenommenen Schritt wieder. Strg+Y macht dasselbe.',
  duplicate: 'Legt eine versetzte Kopie der Auswahl an. Strg+D macht dasselbe.',
  copy: 'Kopiert die Auswahl in die Zwischenablage. Strg+C macht dasselbe.',
  paste: 'Fügt kopierte Teile wieder ein. Strg+V macht dasselbe.',
  delete: 'Entfernt die Auswahl aus dem Projekt. Entf macht dasselbe.',
  bundle: 'Fasst die Auswahl in einem Ordner zusammen, ohne die Formen zu vereinigen.',
  group: 'Vereinigt die Auswahl zu einem Körper. Lochformen schneiden dabei aus.',
  ungroup: 'Löst eine Gruppe wieder in ihre einzelnen Teile auf.',
  align: 'Richtet Teile an einer Referenz aus, je Achse an Minimum, Mitte oder Maximum.',
  mirror: 'Spiegelt die Auswahl um ihre Mitte an der X-, Y- oder Z-Achse.',
  edges: 'Rundet Kanten ab oder erzeugt eine Fase. Betrag und Kanten wählst du im Dialog.',
  'general-fit': 'Vergrößert eine Öffnung oder verkleinert einen Einsatz um ein Spiel je Seite.',
  center: 'Setzt die Auswahl mittig auf die Grundebene, Unterseite auf Z = 0.',
  drop: 'Setzt die Auswahl auf die Arbeitsebene ab. D macht dasselbe.',
  'lay-on-face': 'Dreht das Teil so, dass die gewählte Fläche auf der Arbeitsebene liegt.',
  'reference-place': 'Setzt das Teil über einen gewählten Bezugspunkt an eine andere Stelle.',
  sketch: 'Öffnet die Skizze für Linien, Kreise und daraus erzeugte Körper.',
  split: 'Teilt einen Körper mit einer Ebene in zwei Teile.',
  extract: 'Löst einzelne Körper aus einem Verbund heraus.',
  drill: 'Erzeugt eine Bohrung mit Durchmesser, Tiefe und Ausführung deiner Wahl.',
  'mesh-tools': 'Öffnet die Netz-Werkzeuge zum Prüfen, Vereinigen, Teilen und Bohren.',
  'mesh-select': 'Wählt Flächen am Netz aus, um sie zu bearbeiten oder zu füllen.',
  'mesh-inspector': 'Zeigt offene Kanten, Flächen und verdächtige Stellen des Netzes.',
  'mesh-repair': 'Repariert offene Stellen, doppelte Flächen und gedrehte Normalen am Netz.',
  'mesh-close-hole': 'Schließt eine offene Stelle im Netz mit einer neuen Fläche.',
  'mesh-connectors': 'Setzt Passstifte und passende Aufnahmen an zwei Netzteile.',
  'mesh-reduce': 'Verringert die Flächenzahl des Netzes und behält die Form so weit wie möglich.',
  'mesh-remesh': 'Vernetze das Netz neu, damit die Flächen gleichmäßiger verteilt sind.',
  'mesh-smooth': 'Glättet raue Stellen am Netz mit einstellbarer Stärke.',
  'mesh-sculpt': 'Formt das Netz mit dem Modellierpinsel an einzelnen Stellen um.',
  'mesh-erase-fill': 'Entfernt einen markierten Netzbereich und füllt die Lücke passend wieder.',
  'mesh-make-solid': 'Macht aus einer offenen Netzhülle einen geschlossenen Körper.',
  'mesh-hollow': 'Höhlt ein Netz aus und lässt eine Wandstärke deiner Wahl stehen.',
  'mesh-more': 'Öffnet weitere Netz-Werkzeuge wie Messen, Teilen und Materialkörper.',
  'cad-to-mesh': 'Wandelt ein CAD-Teil in eine Netzkopie für die Netz-Werkzeuge um.',
  'mesh-to-cad': 'Wandelt ein Netz zurück in ein CAD-Teil.',
  marks: 'Setzt KI-Markierungen mit Hinweis, Farbe und Radius auf Modellstellen.',
  functions: 'Öffnet die Liste der Funktionen und Werkzeugpakete zum Ausführen.',
  help: 'Öffnet die Hilfe mit Anleitungen, Befehlen und Tastenkürzeln.',
  'view-iso': 'Zeigt das Modell schräg von vorn oben als Gesamtansicht.',
  'view-top': 'Blickt von oben auf das Modell.',
  'view-front': 'Blickt von vorn auf das Modell.',
  'view-right': 'Blickt von rechts auf das Modell.',
  coordinates: 'Schaltet zwischen Arbeitsebene U/V/N und Weltachsen X/Y/Z um.',
  measure: 'Misst Abstände und Winkel am Modell durch Anklicken von Punkten.',
  section: 'Schneidet das Modell mit einer Ebene auf und zeigt das Innere.',
  thickness: 'Färbt dünne Wandstellen ein, damit du Druckprobleme vorher siehst.',
  inspect: 'Prüft Kollisionen und tastet Wandstärken an gewählten CAD-Flächen ab.',
  ruler: 'Zeigt ein Lineal mit Bezug auf Kanten oder Mittelpunkte.',
  fit: 'Passt die Ansicht so ein, dass das ganze Modell sichtbar ist. F macht dasselbe.',
  projection: 'Wechselt zwischen Perspektive und paralleler Projektion.',
  'workplane-set': 'Legt eine neue Arbeitsebene über gewählte Flächen oder Punkte.',
  'workplane-top': 'Legt die Arbeitsebene auf die Oberseite der Auswahl.',
  'reset-plane': 'Bringt die Arbeitsebene zurück auf die Grundebene.',
  'mode-translate': 'Zieht die Auswahl mit dem Griff in eine Richtung.',
  'mode-scale': 'Zieht die Auswahl größer oder kleiner.',
  'mode-rotate': 'Dreht die Auswahl um eine gewählte Achse.',
  magnet: 'Zieht das Teil mit Magnetkraft auf eine Fläche eines anderen Körpers.',
  demo: 'Lädt ein Beispielmodell, damit du Formnaro gleich ausprobieren kannst.',
  library: 'Öffnet die Vorlagen für Skizzen und fertige Formen.',
  'show-all': 'Blendet alle ausgeblendeten Teile wieder ein.',
  lock: 'Sperrt die Auswahl gegen Verschieben und Bearbeiten.',
  hide: 'Blendet die Auswahl aus, ohne sie zu löschen.',
  intersect: 'Bildet die Schnittmenge der ausgewählten Körper.',
  array: 'Ordnet die Auswahl als Reihe, Raster oder Kreis an.',
});

// Sketch tools mean something different than the equally named toolbar tool.
const SKETCH_HINTS = Object.freeze({
  select: 'Wählt Punkte und zieht sie an die gewünschte Stelle.',
  line: 'Zeichnet eine gerade Linie zwischen zwei Punkten.',
  rectangle: 'Zeichnet ein Rechteck aus zwei gegenüberliegenden Ecken.',
  circle: 'Zeichnet einen Kreis um einen angetippten Mittelpunkt.',
  circle3: 'Zeichnet einen Kreis durch drei angetippte Punkte.',
  arc: 'Zeichnet einen Bogen durch drei angetippte Punkte.',
  construction: 'Zeichnet eine Hilfslinie, die keine Kontur bildet.',
  move: 'Verschiebt eine ganze Kontur mit allen ihren Punkten.',
  scale: 'Vergrößert oder verkleinert eine Kontur um ihren Bezugspunkt.',
  align: 'Richtet Punkte einer Kontur waagerecht oder senkrecht aus.',
});

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : '');
const attribute = (element, name) => text(element?.getAttribute?.(name));
const dataValue = (element, name, attributeName) => {
  const value = element?.dataset?.[name];
  return typeof value === 'string' && value ? value : attribute(element, attributeName);
};

// The English window keeps its already translated title instead of a German hint.
const english = (element) =>
  String(element?.ownerDocument?.documentElement?.lang ?? '')
    .toLowerCase()
    .startsWith('en');

export function pcToolHint(element) {
  if (!element || typeof element !== 'object') return null;
  const own = () => text(element.title) || attribute(element, 'title') || attribute(element, 'aria-label') || null;
  if (english(element)) return own();
  const key = dataValue(element, 'layoutKey', 'data-layout-key'),
    action = dataValue(element, 'action', 'data-action'),
    sketch = dataValue(element, 'sketchQuickTool', 'data-sketch-quick-tool');
  return HINTS[key] ?? HINTS[action] ?? SKETCH_HINTS[sketch] ?? own();
}
