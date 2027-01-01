'use strict';
const path = require('node:path');
const fs = require('node:fs');

// Local training is an explicit capability of a private diagnostic build.
// Neither command line flags nor environment variables enable it in releases.
function trainingRuntime({
  diagnosticHost,
  practiceChild,
  verifyPath,
  companion,
  app,
  resources = process.resourcesPath,
  manifest = require('../package.json'),
  env = process.env,
}) {
  if (!diagnosticHost || practiceChild || verifyPath || companion) return null;
  if (!app.isPackaged) {
    return env.FORMNARO_TRAINING_HOME ? { home: path.resolve(env.FORMNARO_TRAINING_HOME) } : null;
  }
  if (manifest.diagnosticEdition !== true || manifest.localTrainingEdition !== true) return null;
  const root = path.join(resources, 'local-training');
  const home = fs.readFileSync(path.join(root, 'runtime-path.txt'), 'utf8').trim();
  const source = path.join(root, 'ai', 'training');
  if (!path.isAbsolute(home) || !fs.existsSync(path.join(source, 'runner.py')))
    throw Error('Die lokale KI-Laborinstallation ist unvollständig.');
  return { home, source };
}
module.exports = { trainingRuntime };
