// Shared input capacity for the bounded mesh tools. Non-indexed STL can
// store three separate points per face. Selection, raster and output limits
// remain independent of the total source size.
export const MESH_EDIT_TRIANGLES = 150_000;
export const MESH_EDIT_VERTICES = 3 * MESH_EDIT_TRIANGLES;
export const MESH_EDIT_LABEL = MESH_EDIT_TRIANGLES.toLocaleString('de-DE');
export const MESH_VERTEX_LABEL = MESH_EDIT_VERTICES.toLocaleString('de-DE');
