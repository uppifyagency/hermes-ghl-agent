import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { manifestFile } from './manifest.mjs';

const norm = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase();
const nameOf = (value) => (typeof value === 'string' ? value : value?.name);
const entries = (spec) => [
  ...(spec.workflows || []).map((workflow, index) => ({ ...workflow, lane: 'deterministic', index })),
  ...(spec.askai_reserve || []).map((workflow, index) => ({ ...workflow, lane: 'reserve', index })),
];

function appendWorkflowLayout(spec, saved, {inventory, prefix}) {
  const items=entries(spec), key=row=>JSON.stringify([row.lane,row.logicalName ?? row.name]);
  if(saved.workflows.some(row=>!['deterministic','reserve'].includes(row?.lane)
      || typeof row.logicalName!=='string' || typeof row.finalName!=='string')) {
    throw new Error('append layout precedente non verificabile');
  }
  for(const lane of ['deterministic','reserve']) {
    const previous=saved.workflows.filter(row=>row.lane===lane);
    const current=items.filter(row=>row.lane===lane);
    if(previous.some((row,index)=>row.index!==index || current[index]?.name!==row.logicalName)) {
      throw new Error('append layout richiede nomi e ordine precedenti immutati');
    }
  }
  const keys=new Set();
  for(const item of items) {
    const normalized=JSON.stringify([item.lane,norm(item.name)]);
    if(keys.has(normalized))throw new Error('nome workflow logico duplicato: '+item.name);
    keys.add(normalized);
  }
  const frozen=new Map(saved.workflows.map(row=>[key(row),row]));
  const added=items.filter(row=>!frozen.has(key(row)));
  if(!added.length)return structuredClone(saved);
  const fresh=planWorkflowLayout({...spec,
    workflows:added.filter(row=>row.lane==='deterministic'),
    askai_reserve:added.filter(row=>row.lane==='reserve')},{inventory,prefix});
  const group=row=>JSON.stringify([norm(row.pipeline),norm(row.stage)]);
  const number=row=>/^([0-9]+)\.(?:([0-9]+))?\s/.exec(row.finalName.slice(prefix.length));
  const used=new Set(saved.workflows.map(row=>norm(row.finalName))),next=new Map();
  for(const row of fresh.workflows.slice().sort((a,b)=>group(a).localeCompare(group(b))
      || Number(number(a)?.[2] ?? 0)-Number(number(b)?.[2] ?? 0))) {
    const previous=saved.workflows.filter(old=>row.pipeline && group(old)===group(row));
    if(previous.length) {
      const stageNumber=number(previous[0])?.[1];
      if(!stageNumber)throw new Error('append layout senza numerazione fase verificabile');
      const principal=previous.some(old=>number(old)?.[2]===undefined);
      const offset=next.get(group(row)) ?? Math.max(0,...previous.map(old=>Number(number(old)?.[2] ?? 0)));
      if(!principal && number(row)?.[2]===undefined)row.finalName=prefix+stageNumber+'. '+row.logicalName;
      else {
        let suffix=offset;
        do { row.finalName=prefix+stageNumber+'.'+(++suffix)+' '+row.logicalName; } while(used.has(norm(row.finalName)));
        next.set(group(row),suffix);
      }
      row.folderName=previous[0].folderName;row.pipeline=previous[0].pipeline;
      row.stage=previous[0].stage;row.position=previous[0].position;
    }
    if(used.has(norm(row.finalName)))throw new Error('append layout con nome finale ambiguo: '+row.finalName);
    used.add(norm(row.finalName));
  }
  const additions=new Map(fresh.workflows.map(row=>[key(row),row]));
  return {...structuredClone(saved),workflows:items.map(item=>frozen.has(key(item))
    ? structuredClone(frozen.get(key(item))) : {...additions.get(key(item)),index:item.index})};
}

export function legacyFinalName(run, name, prefix = `[${run}] `) {
  return prefix + name;
}

export function planWorkflowLayout(
  spec,
  { inventory = {}, priorManifest = null, prefix = `[${spec.run}] `, allowAppend = false } = {},
) {
  const items = entries(spec);
  if (priorManifest?.workflowLayout) {
    const saved = priorManifest.workflowLayout;
    const keys = (rows) => rows.map((row) => [row.logicalName, row.lane]);
    if (
      saved.schemaVersion !== 1 ||
      saved.run !== spec.run ||
      saved.prefix !== prefix ||
      !Array.isArray(saved.workflows) ||
      (!allowAppend && JSON.stringify(keys(saved.workflows)) !== JSON.stringify(items.map((item) => [item.name, item.lane])))
    ) {
      throw new Error('workflow layout incoerente con lo spec');
    }
    if (new Set(saved.workflows.map((row) => norm(row.finalName))).size !== saved.workflows.length) {
      throw new Error('workflow layout con nomi duplicati');
    }
    return allowAppend ? appendWorkflowLayout(spec,saved,{inventory,prefix}) : structuredClone(saved);
  }
  if (priorManifest) {
    const wanted = (spec.workflows || []).map((workflow) => legacyFinalName(spec.run, workflow.name, prefix));
    if (JSON.stringify(priorManifest.expectedWorkflowNames) !== JSON.stringify(wanted)) {
      throw new Error('manifest storico: nomi diversi, rinomina rifiutata');
    }
    return {
      schemaVersion: 1,
      run: spec.run,
      prefix,
      legacy: true,
      workflows: items.map((workflow) => ({
        logicalName: workflow.name,
        lane: workflow.lane,
        index: workflow.index,
        finalName:
          workflow.lane === 'reserve'
            ? `${prefix}R${String(workflow.index + 1).padStart(2, '0')} ${workflow.name}`
            : legacyFinalName(spec.run, workflow.name, prefix),
        folderName: null,
        pipeline: null,
        stage: null,
      })),
    };
  }

  const pipelines = structuredClone(inventory.pipelines || []);
  for (const pipeline of pipelines) {
    if (pipeline.stages?.every((stage) => Number.isFinite(stage.position))) {
      pipeline.stages.sort((a, b) => a.position - b.position);
    }
  }
  for (const setup of spec.setup?.pipelines || []) {
    let pipeline = pipelines.find((row) => norm(row.name) === norm(setup.name));
    if (!pipeline) {
      pipeline = { name: setup.name, stages: [] };
      pipelines.push(pipeline);
    }
    pipeline.stages ??= [];
    for (const stage of setup.stages || []) {
      if (!pipeline.stages.some((row) => norm(nameOf(row)) === norm(nameOf(stage))))
        pipeline.stages.push(stage);
    }
  }

  const logicalNames = new Set();
  const workflows = items.map((workflow) => {
    const logicalKey = JSON.stringify([workflow.lane, norm(workflow.name)]);
    if (logicalNames.has(logicalKey)) throw new Error(`nome workflow logico duplicato: ${workflow.name}`);
    logicalNames.add(logicalKey);
    if (typeof workflow.name !== 'string' || !workflow.name.trim()) throw new Error('workflow senza nome');
    if (/^\s*!?\s*\d+\.(?:\d+)?\s/.test(workflow.name) || /^\s*\[[^\]]+\]\s/.test(workflow.name)) {
      throw new Error(`nome workflow numerato o prefissato a mano: ${workflow.name}`);
    }
    if (
      workflow.source_order !== undefined &&
      (!Number.isFinite(workflow.source_order) || workflow.source_order < 0)
    ) {
      throw new Error(`source_order non valido: ${workflow.name}`);
    }
    const direct = workflow.trigger?.kind === 'pipeline_stage_entered';
    if (
      direct &&
      workflow.fase &&
      (norm(workflow.fase.pipeline) !== norm(workflow.trigger.pipeline) ||
        norm(workflow.fase.stage) !== norm(workflow.trigger.stage))
    ) {
      throw new Error(`fase contraddice il trigger: ${workflow.name}`);
    }
    const fase = direct ? workflow.trigger : workflow.fase;
    if (fase !== undefined && (!fase || typeof fase !== 'object' || !fase.pipeline || !fase.stage)) {
      throw new Error(`fase richiede pipeline e stage: ${workflow.name}`);
    }
    let pipeline = null,
      stage = null,
      position = null;
    if (fase) {
      const matches = pipelines.filter((row) => norm(row.name) === norm(fase.pipeline));
      if (!matches.length) throw new Error(`pipeline inesistente nella location: ${fase.pipeline}`);
      if (matches.length > 1) throw new Error(`pipeline non risolta univocamente: ${fase.pipeline}`);
      pipeline = matches[0].name;
      const hits = (matches[0].stages || [])
        .map((row, index) => ({ name: nameOf(row), index }))
        .filter((row) => norm(row.name) === norm(fase.stage));
      if (!hits.length) throw new Error(`fase inesistente nella pipeline ${pipeline}: ${fase.stage}`);
      if (hits.length > 1) throw new Error(`fase non risolta univocamente: ${fase.stage}`);
      stage = hits[0].name;
      position = hits[0].index + 1;
    }
    return {
      logicalName: workflow.name,
      lane: workflow.lane,
      index: workflow.index,
      finalName: prefix + workflow.name,
      folderName: pipeline || 'Altre automazioni',
      pipeline,
      stage,
      position,
      direct,
      sourceOrder:
        workflow.source_order ??
        Number(/rig(?:a|he)\s+(\d+)/i.exec(workflow.source_section || '')?.[1] || NaN),
    };
  });

  const groups = new Map();
  for (const workflow of workflows.filter((row) => row.pipeline)) {
    const key = JSON.stringify([workflow.pipeline, workflow.stage]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(workflow);
  }
  for (const group of groups.values()) {
    if (new Set(group.map((row) => row.lane)).size > 1) {
      const named = group.find((row) => row.direct && norm(row.logicalName) === norm(row.stage));
      const ordered = group.filter((row) => row !== named);
      if (
        ordered.some((row) => !Number.isFinite(row.sourceOrder)) ||
        new Set(ordered.map((row) => row.sourceOrder)).size !== ordered.length
      ) {
        throw new Error('fase con lane miste richiede source_order distinto o righe fonte leggibili');
      }
      ordered.sort((a, b) => a.sourceOrder - b.sourceOrder);
      group.splice(0, group.length, ...(named ? [named] : []), ...ordered);
    }
    const direct = group.filter((row) => row.direct);
    const principal = direct.find((row) => norm(row.logicalName) === norm(row.stage)) || direct[0];
    const number = String(group[0].position).padStart(2, '0');
    if (principal) principal.finalName = `${prefix}${number}. ${principal.logicalName}`;
    const rest = [...direct.filter((row) => row !== principal), ...group.filter((row) => !row.direct)];
    rest.forEach((row, index) => {
      row.finalName = `${prefix}${number}.${index + 1} ${row.logicalName}`;
    });
  }
  const seen = new Set();
  for (const workflow of workflows) {
    if (seen.has(norm(workflow.finalName))) throw new Error(`nome workflow duplicato: ${workflow.finalName}`);
    seen.add(norm(workflow.finalName));
  }
  return {
    schemaVersion: 1,
    run: spec.run,
    prefix,
    legacy: false,
    workflows: workflows.map(({ direct, sourceOrder, ...row }) => row),
  };
}

export function layoutNames(layout) {
  return layout.workflows.filter((row) => row.lane === 'deterministic').map((row) => row.finalName);
}

export function layoutEntry(layout, logicalName, lane = 'deterministic') {
  const row = layout.workflows.find(
    (row) => row.lane === lane && norm(row.logicalName) === norm(logicalName),
  );
  if (!row) throw new Error(`workflow fuori dal layout: ${logicalName}`);
  return row;
}

export function loadWorkflowLayout(spec, { artifactsDir, inventory = {}, prefix, priorManifest, allowAppend = false } = {}) {
  const file = artifactsDir && manifestFile(artifactsDir, spec.run);
  let prior = priorManifest ?? (file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
  let canonicalArtifacts = null;
  if (!prior && artifactsDir) {
    const repository = dirname(dirname(artifactsDir));
    let common = null;
    try {
      common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
        cwd: repository,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {}
    if (common) {
      canonicalArtifacts = join(dirname(common), 'artifacts', basename(artifactsDir));
      const historical = manifestFile(canonicalArtifacts, spec.run);
      if (historical !== file && existsSync(historical)) prior = JSON.parse(readFileSync(historical, 'utf8'));
    }
  }
  for (const directory of new Set([artifactsDir, canonicalArtifacts].filter(Boolean))) {
    const receipts = [`applied.run-${spec.run}.json`, `plan.run-${spec.run}.json`];
    if (!prior && existsSync(directory) && readdirSync(directory).some((name) => receipts.includes(name))) {
      throw new Error('ricevute run senza manifest: numerazione automatica bloccata');
    }
  }
  // Una run che rigira su una location gia' lavorata trova le pipeline sul posto, quindi lo spec
  // non le ridichiara in setup: senza l'inventario della location il layout non le risolve.
  // Solo al primo calcolo: con un manifest il layout e' gia' deciso e le pipeline non servono.
  let locationInventory = inventory;
  if ((!prior || allowAppend) && !locationInventory.pipelines?.length) {
    for (const directory of [artifactsDir, canonicalArtifacts].filter(Boolean)) {
      const inventoryFile = join(directory, 'discovery', 'inventory.json');
      if (!existsSync(inventoryFile)) continue;
      locationInventory = JSON.parse(readFileSync(inventoryFile, 'utf8'));
      break;
    }
  }
  return planWorkflowLayout(spec, { inventory: locationInventory, priorManifest: prior, prefix, allowAppend });
}

export function resolveWorkflowIdentity(layout, value, lane = 'deterministic') {
  const matches = layout.workflows.filter(
    (row) =>
      row.lane === lane &&
      [row.logicalName, row.finalName, legacyFinalName(layout.run, row.logicalName, layout.prefix)].some(
        (alias) => norm(alias) === norm(value),
      ),
  );
  if (matches.length > 1) throw new Error(`riferimento workflow ambiguo: ${value}`);
  return matches[0] || null;
}
