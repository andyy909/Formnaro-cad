// F9: adopt one checked v1 exchange package into a private project draft.
//
// The package reader owns archive, manifest, digest and STEP checks. This
// module only maps its already checked occurrence tree into the project through
// the existing STEP project import, so shared definitions, names, exact bodies
// and placements follow the same path as an ordinary STEP assembly import.
// The returned report is the F8 summary of that same checked package. It never
// contains project nodes, folders or BRep bytes.
import { importCadExchangePackage } from './cad-exchange-package-read.js';
import { importStepProject } from './cad-step-project-import.js';

/** Map a validated package into `project` and return its F8 report and the new
 * project node ids in tree order. The caller owns `project` (the private
 * preview draft) and must still rebuild it before publishing. */
export async function adoptCadExchangePackage(oc, project, { bytes, name, layerId, folderId } = {}) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw Error('Ein nicht leeres CAD-Austauschpaket erforderlich.');
  const { tree, report } = await importCadExchangePackage(oc, bytes),
    nodeIds = importStepProject(project, tree, {
      name,
      layerId,
      folderId,
      metadata: {
        // The project metadata vocabulary knows STEP geometry. The file name
        // keeps the exchange-package origin and its .fnexchange suffix.
        importedFile: { name: name ?? 'CAD-Austauschpaket', type: 'step' },
      },
    });
  // One report row per leaf and one project node per leaf are two views of the
  // same checked tree. A mismatch must reject the whole adoption.
  if (report.parts.length !== nodeIds.length)
    throw Error('Der CAD-Austauschbericht passt nicht zur übernommenen Baugruppe.');
  return { report, nodeIds };
}
