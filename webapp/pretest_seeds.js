'use strict';
/*
 * D196/H1 pretest wrapper (CI-safe skips).
 *
 * Die 5 Seed-Generatoren brauchen lokale Datenverzeichnisse, die bewusst NICHT im oeffentlichen Repo liegen:
 *   - fixtures/legacy-snapshot (training_tools.py + Trainings-/Koerperdaten) -> import_history.py, import_plan.py
 *   - docs/webapp/equipment (Geraete-Seeds)                                  -> make_equipment_catalog.py
 * Fehlt eines der Verzeichnisse, werden die Generatoren uebersprungen (Exit 0) und die abhaengigen Tests
 * sichtbar uebersprungen (testOut-Guards in webapp/tests/*.js, skipUnless in migration/tests/*.py).
 * Sind die Daten lokal vorhanden, laeuft alles wie bisher (migration/out wird neu erzeugt).
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PREREQS = [
  { dir: 'fixtures/legacy-snapshot/tools/training_tools.py', consumers: 'import_history.py, import_plan.py' },
  { dir: 'docs/webapp/equipment', consumers: 'make_equipment_catalog.py' },
];
const GENERATORS = ['import_history.py', 'import_plan.py', 'make_equipment_catalog.py', 'make_horizon_seed.py', 'make_model_routing.py'];

const missing = PREREQS.filter((p) => !fs.existsSync(path.join(ROOT, p.dir)));
if (missing.length > 0) {
  console.log('pretest: Seed-Generatoren uebersprungen (nur lokale Daten) — fehlt: '
    + missing.map((p) => p.dir + ' [' + p.consumers + ']').join(', '));
  process.exit(0);
}

for (const script of GENERATORS) {
  const r = spawnSync('python', ['-I', path.join('migration', script)], { cwd: ROOT, stdio: 'inherit' });
  if (r.error) { console.error('pretest: python nicht startbar: ' + r.error.message); process.exit(1); }
  if (r.status !== 0) process.exit(r.status === null ? 1 : r.status);
}
console.log('pretest: ' + GENERATORS.length + ' Seed-Generatoren gelaufen (migration/out erzeugt)');
