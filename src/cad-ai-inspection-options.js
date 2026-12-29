import CAPACITY from '../backend/cad-capacity.json' with { type: 'json' };
import { cadPermanentlyVisible } from './cad-isolation.js';
import { projectObjectIsHole } from './project-objects.js';
import { CAD_QUALITY_DEFAULTS, cadDisplayPreset } from './cad-quality.js';

const rootId = { type: 'string', minLength: 1, maxLength: 200 };
const vector = {
  type: 'array',
  minItems: 3,
  maxItems: 3,
  items: { type: 'number', minimum: -100000, maximum: 100000 },
};
const ids = { type: 'array', minItems: 1, maxItems: CAPACITY.roots, uniqueItems: true, items: rootId };
export const inspectionSchema = {
  type: 'object',
  additionalProperties: false,
  description: 'One independent orthographic inspection. Coordinates in world mm. Only visible material roots.',
  properties: {
    ids: { ...ids, description: 'Isolate these roots before tessellation. Omit for all visible roots.' },
    focusId: { ...rootId, description: 'Fit to this root, retaining the other requested parts as context.' },
    direction: { ...vector, description: 'Vector from target to camera.' },
    up: vector,
    target: { ...vector, description: 'Override the automatic camera target.' },
    zoom: { type: 'number', minimum: 0.05, maximum: 100 },
    transparentIds: ids,
    opacity: { type: 'number', minimum: 0.03, maximum: 0.95, description: 'Opacity of transparentIds, default 0.2.' },
    section: {
      type: 'object',
      additionalProperties: false,
      properties: { point: vector, normal: vector },
      required: ['point', 'normal'],
      description: 'Keep the half-space in the normal direction after joint movement and explosion.',
    },
    explode: {
      type: 'number',
      minimum: 0,
      maximum: 10,
      description: 'Radial offset as a multiple of distance to the assembly center.',
    },
    labels: { type: 'boolean', description: 'Number visible parts and include an ID legend.' },
    quality: {
      enum: ['fast', 'detail'],
      description: 'Fast simplified or detailed display. Does not change workspace quality.',
    },
    values: {
      type: 'array',
      minItems: 1,
      maxItems: 256,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { jointId: rootId, value: { type: 'number', minimum: -100000, maximum: 100000 } },
        required: ['jointId', 'value'],
      },
    },
  },
};

function invalid(key) {
  throw Object.assign(Error('Ungültige Inspektionsansicht (' + key + ').'), { code: 'INVALID_INSPECTION' });
}
const triple = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n) && Math.abs(n) <= 100000);
const direction = (v) => triple(v) && Math.hypot(...v) > 1e-9;
const object = (value) => value && Object.getPrototypeOf(value) === Object.prototype;
const id = (value) => typeof value === 'string' && value.length > 0 && value.length <= 200;

// Validate the full request before invoking the CAD worker. Unknown roots and
// hidden parts must never silently turn a detail view into a whole-project one.
export function inspectionPlan(project, options) {
  const fields = inspectionSchema.properties;
  if (!object(options)) invalid('inspection');
  for (const [k, v] of Object.entries(options)) {
    if (!Object.hasOwn(fields, k)) invalid(k);
    if (fields[k].type === 'number' && (!Number.isFinite(v) || v < fields[k].minimum || v > fields[k].maximum))
      invalid(k);
    if (fields[k].enum && !fields[k].enum.includes(v)) invalid(k);
    if (k === 'labels' && typeof v !== 'boolean') invalid(k);
    if (k === 'target' && !triple(v)) invalid(k);
    if (['direction', 'up'].includes(k) && !direction(v)) invalid(k);
    if (k === 'focusId' && !id(v)) invalid(k);
    if (k === 'section' && (!object(v) || Object.keys(v).length !== 2 || !triple(v.point) || !direction(v.normal)))
      invalid(k);
    if (
      ['ids', 'transparentIds'].includes(k) &&
      (!Array.isArray(v) || !v.length || v.length > CAPACITY.roots || !v.every(id) || new Set(v).size !== v.length)
    )
      invalid(k);
    if (
      k === 'values' &&
      (!Array.isArray(v) ||
        !v.length ||
        v.length > 256 ||
        !v.every((j) => object(j) && Object.keys(j).length === 2 && id(j.jointId) && Number.isFinite(j.value)))
    )
      invalid(k);
  }
  const all = new Map(
    project.nodes.filter((n) => cadPermanentlyVisible(n, project) && !projectObjectIsHole(n)).map((n) => [n.id, n]),
  );
  const selected = new Map();
  for (const key of options.ids ?? all.keys()) {
    if (!all.has(key)) invalid('ids / ' + key);
    selected.set(key, all.get(key));
  }
  for (const key of options.transparentIds ?? []) if (!selected.has(key)) invalid('transparentIds / ' + key);
  if (options.focusId && !selected.has(options.focusId)) invalid('focusId');
  if (!selected.size) invalid('keine sichtbaren Materialteile');
  const fast = options.quality === 'fast';
  return {
    selected,
    quality: cadDisplayPreset(CAD_QUALITY_DEFAULTS, fast ? 'simplified' : 'full').display,
    ids: [...selected.keys()],
  };
}
