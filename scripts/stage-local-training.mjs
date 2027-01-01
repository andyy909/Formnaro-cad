// The private diagnostic launcher and the portable CPU lab share the CAD workers.
// Only the diagnostic launcher writes an external runtime path.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceTextModule } from 'node:vm';

export function stageLocalTraining({ source, stage, resources, home }) {
  const runtime = path.join(resources, 'local-training');
  const manifest = path.join(stage, 'package.json');
  const metadata = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  if (
    !path.isAbsolute(home) ||
    !fs.existsSync(path.join(home, '.venv', 'Scripts', 'python.exe')) ||
    !fs.existsSync(path.join(home, 'Qwen3-0.6B', 'model.safetensors'))
  )
    throw Error('Lokale Python-Umgebung oder Qwen-Basismodell fehlt.');
  const count = stageTrainingWorkers(source, runtime);
  fs.writeFileSync(path.join(runtime, 'runtime-path.txt'), home);
  fs.writeFileSync(manifest, JSON.stringify({ ...metadata, diagnosticEdition: true, localTrainingEdition: true }));
  return count;
}

export function stageTrainingWorkers(source, runtime, portable = false) {
  const vendor = portable ? 'vendor/three' : 'node_modules/three';
  const three = path.resolve(path.dirname(fileURLToPath(import.meta.resolve('three'))), '..');
  const copied = new Set();
  function collect(file) {
    if (copied.has(file)) return;
    const dependency = file.startsWith(three + path.sep);
    const relative = path.relative(dependency ? three : source, file);
    if (relative.startsWith('..') || path.isAbsolute(relative) || !/\.(?:m?js|py|json|wasm)$/.test(relative))
      throw Error('Unerwartete Laborabhängigkeit ' + relative);
    const dest = path.join(runtime, dependency ? vendor : '', relative);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (portable && /\.m?js$/.test(relative) && !dependency) {
      fs.writeFileSync(
        dest,
        fs.readFileSync(file, 'utf8').replace(/(['"])(three(?:\/[^'"]+)?)\1/g, (_, q, spec) => {
          const local = path.relative(three, fileURLToPath(import.meta.resolve(spec)));
          if (local.startsWith('..')) throw Error('Ungültiger Three-Import');
          const rel = path
            .relative(path.dirname(dest), path.join(runtime, vendor, local))
            .split(path.sep)
            .join('/');
          return q + (rel.startsWith('.') ? '' : './') + rel + q;
        }),
      );
    } else fs.copyFileSync(file, dest);
    copied.add(file);
    if (!/\.m?js$/.test(relative)) return;
    const mod = new SourceTextModule(fs.readFileSync(file, 'utf8'), { identifier: file });
    for (const spec of mod.dependencySpecifiers) {
      if (spec.startsWith('node:')) continue;
      const target = spec.startsWith('.')
        ? path.resolve(path.dirname(file), spec)
        : fileURLToPath(import.meta.resolve(spec));
      collect(target);
    }
  }
  const training = path.join(source, 'ai', 'training');
  for (const name of fs.readdirSync(training)) {
    if (/\.(?:py|json|mjs)$/.test(name) && !/^(?:test_|build-)|\.test\./.test(name)) collect(path.join(training, name));
  }
  collect(path.join(source, 'cad-kernel-build', 'runtime', 'formnaro_cad.wasm'));
  collect(path.join(three, 'package.json'));
  fs.copyFileSync(path.join(three, 'LICENSE'), path.join(runtime, vendor, 'LICENSE'));
  fs.writeFileSync(path.join(runtime, 'package.json'), JSON.stringify({ type: 'module', private: true }));
  return copied.size;
}
