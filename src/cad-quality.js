export const CAD_QUALITY_KEY = 'offlinecad-cad-quality-v1';
const SIMPLIFIED_DISPLAY = Object.freeze({ deflection: 0.25, angleDegrees: 20 });
export const CAD_QUALITY_DEFAULTS = Object.freeze({
  format: 'FormnaroCADQuality',
  version: 1,
  display: Object.freeze({ deflection: 0.02, angleDegrees: 8 }),
  export: Object.freeze({ deflection: 0.01, angleDegrees: 5 }),
});
export function validateCadQuality(value) {
  if (
    !value ||
    value.format !== 'FormnaroCADQuality' ||
    value.version !== 1 ||
    Object.keys(value).some((k) => !['format', 'version', 'display', 'export'].includes(k))
  )
    throw Error('Ungültige CAD-Qualitätseinstellungen.');
  const result = { format: value.format, version: 1 };
  for (const key of ['display', 'export']) {
    const quality = value[key];
    if (
      !quality ||
      Object.keys(quality).some((k) => !['deflection', 'angleDegrees'].includes(k)) ||
      !Number.isFinite(quality.deflection) ||
      quality.deflection < 1e-7 ||
      quality.deflection > 10 ||
      !Number.isFinite(quality.angleDegrees) ||
      quality.angleDegrees <= 0 ||
      quality.angleDegrees > 90
    )
      throw Error('CAD-Qualität: 0,0000001–10 mm und mehr als 0–90 Grad.');
    result[key] = { deflection: quality.deflection, angleDegrees: quality.angleDegrees };
  }
  return result;
}
export function createCadQualitySettings(storage) {
  let current = structuredClone(CAD_QUALITY_DEFAULTS);
  let warning = null;
  try {
    storage.checkReadable?.(CAD_QUALITY_KEY);
    const saved = storage.getItem(CAD_QUALITY_KEY);
    if (saved != null) current = validateCadQuality(JSON.parse(saved));
  } catch {
    warning = 'CAD-Qualität konnte nicht geladen werden. Die Standardwerte gelten. Die Datei bleibt unverändert.';
  }
  return {
    get: () => structuredClone(current),
    get warning() {
      return warning;
    },
    set: (value, { fromWorkspace = false } = {}) => {
      const checked = validateCadQuality(value);
      // A project may supply its own quality without repairing the user's settings file.
      if (warning ? !fromWorkspace : JSON.stringify(checked) !== JSON.stringify(current)) {
        storage.setItem(CAD_QUALITY_KEY, JSON.stringify(checked));
        warning = null;
      }
      current = checked;
      return structuredClone(current);
    },
  };
}

export function cadDisplayPreset(value, mode) {
  if (!['full', 'simplified'].includes(mode)) throw Error('Unbekannte Anzeigedetailstufe.');
  const checked = validateCadQuality(value);
  checked.display = { ...(mode === 'full' ? CAD_QUALITY_DEFAULTS.display : SIMPLIFIED_DISPLAY) };
  return checked;
}

export function isSimplifiedCadDisplay(quality) {
  return (
    quality.deflection === SIMPLIFIED_DISPLAY.deflection && quality.angleDegrees === SIMPLIFIED_DISPLAY.angleDegrees
  );
}

// This transient preset never writes preferences or changes export tolerances.
export function createDisplayPressurePolicy() {
  let reduced = false,
    healthySince = null;
  return {
    quality(settings) {
      return reduced ? cadDisplayPreset(settings, 'simplified').display : settings.display;
    },
    sample({ reserved = 0, freeBytes, totalBytes, retired = false }, now) {
      const ratio = Number.isFinite(freeBytes) && totalBytes > 0 ? freeBytes / totalBytes : null;
      if (retired || reserved >= 1280 * 1024 ** 2 || (ratio !== null && ratio < 0.15)) {
        healthySince = null;
        if (!reduced) {
          reduced = true;
          return 'reduce';
        }
      } else if (reduced) {
        if (reserved >= 1024 ** 3 || (ratio !== null && ratio < 0.2)) healthySince = null;
        else if (now - (healthySince ??= now) >= 30000) {
          reduced = false;
          healthySince = null;
          return 'restore';
        }
      }
      return null;
    },
  };
}
