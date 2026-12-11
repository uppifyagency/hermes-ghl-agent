import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { loadWorkflowLayout } from '../src/run/workflow-layout.mjs';
import { leggiRiserva } from '../src/run/riserva-askai.mjs';

// oak-street-bakery, 26/10/2026: la location aveva gia' le pipeline di una run precedente, quindi
// lo spec non le ridichiarava in setup. Chi legge la riserva non passava l'inventario, le pipeline
// restavano zero e la consegna moriva su "pipeline non risolta univocamente".
const inventario = {
  pipelines: [
    {
      name: 'Assistenza',
      id: 'Fk9V7qNCxgXfN8GZvih4',
      stages: [
        { name: 'Nuovo ticket', position: 0 },
        { name: 'In lavorazione', position: 1 },
      ],
    },
  ],
};

const specBase = {
  run: 'AI-bis',
  setup: { pipelines: [] },
  workflows: [
    { name: 'Primo contatto', trigger: { kind: 'pipeline_stage_entered', pipeline: 'Assistenza', stage: 'Nuovo ticket' } },
  ],
  askai_reserve: [{ name: 'Sollecito preventivo' }],
};

function conArtifacts() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'layout-inv-')));
  mkdirSync(join(dir, 'discovery'), { recursive: true });
  writeFileSync(join(dir, 'discovery', 'inventory.json'), JSON.stringify(inventario));
  return dir;
}

test('il layout risolve la pipeline dall inventario della location quando lo spec non la dichiara', () => {
  const dir = conArtifacts();
  try {
    const layout = loadWorkflowLayout(specBase, { artifactsDir: dir });
    const row = layout.workflows.find((w) => w.logicalName === 'Primo contatto');
    assert.equal(row.pipeline, 'Assistenza');
    assert.equal(row.stage, 'Nuovo ticket');
    assert.equal(row.finalName, '[AI-bis] 01. Primo contatto');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('leggiRiserva non muore sulla pipeline gia esistente nella location', () => {
  const dir = conArtifacts();
  try {
    const { esiti } = leggiRiserva({
      artifactsDir: dir,
      client: 'cliente-prova',
      locationId: 'LOC',
      run: 'AI-bis',
      specSha256: 'sha',
      spec: specBase,
    });
    assert.equal(esiti.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('una pipeline che la location non ha viene detta inesistente, non ambigua', () => {
  const dir = conArtifacts();
  try {
    assert.throws(
      () => loadWorkflowLayout({ ...specBase, workflows: [{ name: 'X', fase: { pipeline: 'Vendita', stage: 'Nuovo ticket' } }] }, { artifactsDir: dir }),
      /pipeline inesistente nella location: Vendita/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('un inventario passato con pipeline vince sul file della discovery', () => {
  const dir = conArtifacts();
  try {
    const vivo = { pipelines: [{ name: 'Assistenza', stages: [{ name: 'Nuovo ticket', position: 0 }] }] };
    const layout = loadWorkflowLayout(specBase, { artifactsDir: dir, inventory: vivo });
    assert.equal(layout.workflows.find((w) => w.logicalName === 'Primo contatto').finalName, '[AI-bis] 01. Primo contatto');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('un layout gia consegnato non viene rinumerato dal file della discovery', () => {
  const dir = conArtifacts();
  try {
    const priorManifest = {
      workflowLayout: {
        schemaVersion: 1,
        run: 'AI-bis',
        prefix: '[AI-bis] ',
        workflows: [
          { logicalName: 'Primo contatto', lane: 'deterministic', finalName: '[AI-bis] 99. Primo contatto' },
          { logicalName: 'Sollecito preventivo', lane: 'reserve', finalName: '[AI-bis] R01 Sollecito preventivo' },
        ],
      },
    };
    const layout = loadWorkflowLayout(specBase, { artifactsDir: dir, priorManifest });
    assert.equal(layout.workflows[0].finalName, '[AI-bis] 99. Primo contatto');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('una fase che la pipeline non ha viene detta inesistente, non ambigua', () => {
  const dir = conArtifacts();
  try {
    assert.throws(
      () => loadWorkflowLayout({ ...specBase, workflows: [{ name: 'X', fase: { pipeline: 'Assistenza', stage: 'Chiuso' } }] }, { artifactsDir: dir }),
      /fase inesistente nella pipeline Assistenza: Chiuso/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
