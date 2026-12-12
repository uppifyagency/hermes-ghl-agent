import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const [tool, ...args] = process.argv.slice(2);
const root = process.env.GHL_TEST_FIXTURE;
if (!root || process.cwd() !== root) throw new Error('mock esterno fuori dalla fixture dichiarata');
const settingsFile = join(root, 'settings.json');
const settings = JSON.parse(readFileSync(settingsFile, 'utf8'));
const originalFile = settings.originalFile ?? 'originale.docx';
const originalText = settings.originalText ?? settings.documentText ?? 'document-fixture';
const inboxText = name => settings.locationPerFile?.[name] ? `# Documento fixture\n\nLocation ID: ${settings.locationPerFile[name]}\n` : originalText;
const fileBytes = file => file.base64 ? Buffer.from(file.base64, 'base64') : Buffer.from(file.text);
// JSON cannot round-trip binary PDFs through a UTF-8 string.
function uploadFile(local, remote, priorId) {
  if (remote.endsWith('.pdf')) return { id: priorId ?? 'fixture-' + remote.split('/').pop(), base64: readFileSync(local).toString('base64') };
  return { id: priorId ?? 'fixture-review-file', text: readFileSync(local, 'utf8') };
}
const saveSettings = () => writeFileSync(settingsFile, JSON.stringify(settings));
// Agent scripts arrive by absolute path; the fixture records and matches them root-relative.
if (tool === 'node' && args[0]?.startsWith(root + '/')) args[0] = args[0].slice(root.length + 1);
appendFileSync(join(root, 'commands.jsonl'), JSON.stringify({ tool, args, commitConsegna: process.env.GHL_COMMIT_CONSEGNA }) + '\n');
const json = (data) => console.log(JSON.stringify(data));
// Drive arrives through the `drive:` remote of the fixture config; the mock speaks logical `fonte:` stages.
if (tool === 'rclone') for (let i = 0; i < args.length; i++) args[i] = args[i].replace(/^drive:/, 'fonte:');
const ENGINE = resolve(import.meta.dirname, '../../../../engine');

if (tool === 'node') {
  if (args[0] === 'bin/ghl.mjs') {
    const command = args[1];
    const artifactDir = join(root, 'artifacts', settings.slug);
    if (command === 'discover') {
      if (!settings.discoverExit) {
        mkdirSync(join(artifactDir, 'discovery'), { recursive: true });
        writeFileSync(join(artifactDir, 'discovery', 'inventory.json'), JSON.stringify({ location: { id: settings.locationId, companyId: 'company-fixture' }, pipelines: [], tags: [], customFields: [], users: [], calendars: [], forms: [], workflowsPublic: settings.workflowsPublic ?? [] }));
      }
      if (settings.discoverOutput) console.log(settings.discoverOutput);
      console.log(settings.discoverExit ? 'discover fixture fallito' : 'discover fixture completo');
      process.exit(settings.discoverExit || 0);
    }
    if (command === 'author-packet') {
      const turno = JSON.parse(readFileSync(join(artifactDir, 'turno.json'), 'utf8'));
      const run = turno.run;
      const packetPath = join(artifactDir, `authoring.run-${run}.md`);
      const notePath = join(root, 'client-docs', settings.slug, 'NOTE.md');
      writeFileSync(packetPath, existsSync(notePath) ? readFileSync(notePath) : '(nessuna NOTE.md)');
      console.log('AUTHOR_PACKET ' + JSON.stringify({ path: packetPath, sourceSha256: turno.intake.markdownSha256, specPath: join(root, 'specs', `${settings.slug}.run-${run}.json`) }));
      process.exit(0);
    }
    if (command === 'author-check') {
      if (settings.documentoDopoAuthorCheck) {
        // Mentre l'autore lavorava il consulente ha sostituito l'originale su Drive.
        settings.driveFolders['02-in-corso'][0].files[originalFile] = { id: 'original-dopo-autore', text: settings.documentoDopoAuthorCheck };
        settings.documentText = settings.documentoDopoAuthorCheck;
        saveSettings();
      }
      console.log(settings.authorCheckExit ? 'preflight fixture respinto' : 'AUTHOR_CHECK PASS');
      process.exit(settings.authorCheckExit || 0);
    }
    if (command === 'implement') {
      if (!args.includes('--apply')) {
        console.log('DRY_RUN_RETE_VIETATO_DALLA_FIXTURE');
        process.exit(99);
      }
      if (settings.materializeImplementation) {
        const { initializeManifest, recordPhase, loadManifest } = await import(join(ENGINE, 'src/run/manifest.mjs'));
        const specPath = join(root, args[args.indexOf('--spec') + 1]);
        const spec = JSON.parse(readFileSync(specPath, 'utf8'));
        const run = spec.run;
        const init = initializeManifest({ root, artifactsDir: artifactDir, client: settings.slug, location: settings.locationId, run, specPath, spec,
          workflowNames: spec.workflows.map(w => `[${run}] ${w.name}`) });
        init.manifest.companyId = 'company-fixture';
        writeFileSync(init.file, JSON.stringify(init.manifest));
        const phase = (name, data, extra = {}) => {
          const file = join(artifactDir, `${name === 'apply' ? 'applied' : name}.run-${run}.${name === 'delivery' ? 'md' : 'json'}`);
          writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
          recordPhase({ root, manifestFilePath: init.file, phase: name, artifactFile: file, status: 'passed', extra });
        };
        phase('identity', { status: 'PASS', manifestId: init.manifest.manifestId, client: settings.slug, locationId: settings.locationId, companyId: 'company-fixture', actorId: 'actor-fixture' },
          { manifestId: init.manifest.manifestId, companyId: 'company-fixture', actorId: 'actor-fixture' });
        phase('setup', { created: [] });
        phase('plan', { plan: spec.workflows.map(w => ({ name: `[${run}] ${w.name}` })) });
        phase('apply', spec.workflows.map((w, i) => ({ id: `wf-${run}-${i}`, name: `[${run}] ${w.name}`, ok: true })));
        const manifest = loadManifest(init.file);
        phase('review', { planSha256: manifest.phases.plan.evidence.sha256, appliedSha256: manifest.phases.apply.evidence.sha256 });
        phase('delivery', `# Consegna\n\n## Stato: ${spec.workflows.length}/${spec.workflows.length} conformi al piano e validi per GHL\n`);
      }
      console.log('APPLY_CRM_INTERCETTATA_DALLA_FIXTURE');
      process.exit(settings.applyExit || 0);
    }
    if (settings.deliveryRigenerata && ['deliver', 'deliver-askai'].includes(command)) {
      // La consegna rigenerata della fixture: un testo riconoscibile, registrato nel manifest come fa deliver.
      if (command === 'deliver') {
        const turno = JSON.parse(readFileSync(join(artifactDir, 'turno.json'), 'utf8'));
        const { recordPhase } = await import(join(ENGINE, 'src/run/manifest.mjs'));
        const file = join(artifactDir, `delivery.run-${turno.run}.md`);
        writeFileSync(file, settings.deliveryRigenerata);
        recordPhase({ root, manifestFilePath: join(artifactDir, `run-manifest.run-${turno.run}.json`), phase: 'delivery', artifactFile: file, status: 'partial' });
      }
      process.exit(command === 'deliver' ? 1 : 0);
    }
    if (command === 'recover') {
      // La recovery della fixture non tocca GHL: scrive il piano che il test le ha dato.
      if (!args.includes('--apply')) throw new Error('recover della fixture solo con --apply');
      if (settings.recoveryPlan) writeFileSync(join(artifactDir, `recovery-plan.run-${settings.recoveryPlan.run ?? 'AI1'}.json`), JSON.stringify(settings.recoveryPlan.plan));
      console.log(settings.recoverOutput ?? `RECOVERY_PLAN ${JSON.stringify({ action: settings.recoveryPlan?.plan.action ?? 'wait' })}`);
      process.exit(settings.recoverExit ?? 0);
    }
    throw new Error(`comando CRM non consentito nella fixture: ${command}`);
  }
  if (args[0] === 'scripts/resolve-client.mjs') {
    console.log(args.includes('--authorize-intake') ? 'INTAKE_ACCESS ' + JSON.stringify({ name: 'Cliente fixture', locationId: settings.locationId }) : 'identita fixture confermata');
    process.exit(settings.identityExit || 0);
  }
  const allowed = new Set(['scripts/turno.mjs', 'scripts/turno-tick.mjs', 'scripts/authoring.mjs']);
  if (!allowed.has(args[0])) throw new Error(`script non consentito nella fixture: ${args[0]}`);
  const result = spawnSync(process.env.GHL_TEST_NODE, args, { cwd: root, env: process.env, stdio: 'inherit' });
  process.exit(result.status ?? 1);
}

if (tool === 'rclone') {
  const remote = args.find((arg) => arg.startsWith('fonte:')) || '';
  // Un altro turno scrive turno.json mentre questo elenca Drive: la scansione deve rileggerlo.
  if (args[0] === 'lsjson' && settings.riscriviAlListing && remote === `fonte:${settings.riscriviAlListing.stage}/`) {
    writeFileSync(settings.riscriviAlListing.file, settings.riscriviAlListing.text);
    delete settings.riscriviAlListing;
    saveSettings();
  }
  if (settings.driveFolders) {
    const parse = value => {
      const [stage, folder, ...file] = value.slice('fonte:'.length).replace(/\/$/, '').split('/');
      return { stage, folder, file: file.join('/') };
    };
    const p = parse(remote);
    const folders = settings.driveFolders[p.stage] ?? [];
    const folder = folders.find(f => f.Name === p.folder);
    const row = (name, file, prefix = '') => ({ Name: name, Path: prefix + name, ID: file.id, IsDir: false,
      Size: fileBytes(file).length, ModTime: file.modTime ?? '2026-10-01T10:00:00.000Z',
      ...(args.includes('--hash') ? { Hashes: { md5: createHash('md5').update(fileBytes(file)).digest('hex') } } : {}) });
    if (args[0] === 'lsjson') {
      if (p.folder) json(Object.entries(folder?.files ?? {}).map(([name, file]) => row(name, file)));
      else if (args.includes('--dirs-only')) json(folders.map(f => ({ Name: f.Name, Path: f.Name, ID: f.ID, IsDir: true })));
      else json(folders.flatMap(f => [
        ...(args.includes('--files-only') ? [] : [{ Name: f.Name, Path: f.Name, ID: f.ID, IsDir: true }]),
        ...Object.entries(f.files).map(([name, file]) => row(name, file, `${f.Name}/`)),
      ]));
    } else if (args[0] === 'cat') {
      if (settings.allaLettura01 && p.stage === '01-da-implementare') {
        // Il comando di una persona finisce mentre il tick legge la cartella da 01, prima del lock del cliente.
        const { argomenti, owner, lock } = settings.allaLettura01;
        delete settings.allaLettura01;
        saveSettings();
        rmSync(join(root, lock), { recursive: true, force: true });
        const persona = spawnSync(process.env.GHL_TEST_NODE, ['scripts/turno.mjs', ...argomenti], { cwd: root, encoding: 'utf8',
          env: { ...process.env, GHL_CRON_OWNER: owner, HERMES_SESSION_ID: owner } });
        if (persona.status !== 0) throw new Error(`mock Drive: comando della persona fallito: ${persona.stdout}${persona.stderr}`);
      }
      if (settings.sourceReadFailure && p.stage === '01-da-implementare') {
        process.stderr.write(settings.sourceReadFailure);
        process.exit(1);
      }
      if (!folder?.files[p.file]) throw new Error('mock Drive: file assente');
      writeFileSync(1, fileBytes(folder.files[p.file]));
    } else if (args[0] === 'copy') {
      if (!folder) throw new Error('mock Drive: cartella sorgente assente');
      for (const [name, file] of Object.entries(folder.files)) {
        mkdirSync(dirname(join(args[2], name)), { recursive: true });
        writeFileSync(join(args[2], name), fileBytes(file));
      }
    } else if (args[0] === 'copyto') {
      const target = parse(args[2]);
      const to = (settings.driveFolders[target.stage] ?? []).find(f => f.Name === target.folder);
      if (!to) throw new Error('mock Drive: cartella destinazione assente');
      if (args.includes('--ignore-existing') && to.files[target.file]) process.exit(0);
      to.files[target.file] = uploadFile(args[1], target.file, to.files[target.file]?.id);
      saveSettings();
    } else if (args[0] === 'move') {
      const target = parse(args[2]);
      settings.driveFolders[target.stage] ??= [];
      if (!folder || settings.driveFolders[target.stage].some(f => f.Name === target.folder)) throw new Error('mock Drive: move assente o collisione');
      settings.driveFolders[p.stage] = folders.filter(f => f !== folder);
      folder.Name = target.folder;
      if (settings.moveFolderId) folder.ID = settings.moveFolderId;
      settings.driveFolders[target.stage].push(folder);
      settings.stage = target.stage; settings.folder = target.folder; settings.folderId = folder.ID;
      saveSettings();
    } else if (args[0] === 'deletefile') {
      delete folder.files[p.file]; saveSettings();
    } else throw new Error(`mock Drive: comando sconosciuto ${args[0]}`);
    process.exit(0);
  }
  if (args[0] === 'lsjson' && settings.rcloneQuota > 0) {
    settings.rcloneQuota -= 1;
    saveSettings();
    process.stderr.write('googleapi: Error 403: Quota exceeded for quota metric Queries, rateLimitExceeded\n');
    process.exit(1);
  }
  if (args[0] === 'lsjson') {
    const folders = [...(settings.extraFolders || []), { Name: settings.folder, ID: settings.folderId ?? 'fixture-folder-id' }];
    const file = (dir, Name, ID, text) => ({ Path: dir + Name, Name, ID, IsDir: false, Size: Buffer.byteLength(text), ModTime: settings.modTimes?.[Name] ?? '2026-10-01T10:00:00.000Z',
      ...(args.includes('--hash') ? { Hashes: { md5: createHash('md5').update(text).digest('hex') } } : {}) });
    // Drive a volte elenca la cartella senza l'originale: 'listing' solo nella lista ricorsiva dello stage, 'sempre' anche in quella della cartella.
    const elencaOriginale = !(settings.originaleAssente === 'sempre' || (settings.originaleAssente === 'listing' && args.includes('-R')));
    const files = (dir = '') => [...(elencaOriginale ? [file(dir, originalFile, 'fixture-original', originalText)] : []),
      ...(settings.uploads || []).map((upload) => file(dir, upload.remote.split('/').pop(), upload.id ?? 'fixture-review-file', fileBytes(upload))),
      ...(settings.notes === undefined ? [] : [file(dir, 'NOTE.md', 'fixture-notes', settings.notes)])];
    if (settings.inbox && args.includes('-R') && remote === 'fonte:01-da-implementare/') json(settings.inbox);
    else if (args.includes('--dirs-only') && settings.inboxIntake && remote === 'fonte:01-da-implementare/') {
      json([...new Set(settings.inbox.map((entry) => entry.Path.split('/')[0]))].map((Name) => ({ Path: Name, Name, ID: `inbox-${Name}`, IsDir: true })));
    } else if (args.includes('--dirs-only')) json(remote.includes(`fonte:${settings.stage}/`) ? folders : []);
    else if (args.includes('-R') && /^fonte:[^/]+\/$/.test(remote)) {
      json(remote !== `fonte:${settings.stage}/` ? [] : folders.flatMap((folder) => [{ Path: folder.Name, IsDir: true, ...folder }, ...files(`${folder.Name}/`),
        ...(settings.subfolder ? [{ Path: `${folder.Name}/${settings.subfolder}`, Name: settings.subfolder, ID: `${folder.ID}-sub`, IsDir: true }, ...files(`${folder.Name}/${settings.subfolder}/`)] : [])])
        .filter((entry) => !(entry.IsDir && args.includes('--files-only'))));
    } else json(files());
  } else if (args[0] === 'cat') {
    if (remote.startsWith('fonte:01-da-implementare/') && settings.inboxIntake && !remote.endsWith('/NOTE.md')) process.stdout.write(inboxText(remote.split('/').pop()));
    else if (remote.endsWith('/NOTE.md')) process.stdout.write(settings.notes);
    else if (remote.endsWith('/' + originalFile) && (settings.originaleAssente === 'sempre' || settings.catOriginaleFallisce)) {
      process.stderr.write('Failed to cat: googleapi: Error 500: Internal Error, backendError\n');
      process.exit(1);
    } else if (remote.endsWith('/' + originalFile)) process.stdout.write(originalText);
    else {
      const uploaded = (settings.uploads ?? []).find(upload => upload.remote === remote);
      if (settings.remoteReviewCorrupt && /(?:delivery|review)\.run-/.test(remote)) process.stdout.write('corrupted');
      else process.stdout.write(uploaded ? fileBytes(uploaded) : 'document-fixture');
    }
  } else if (args[0] === 'move') {
    const destination = args[2];
    if (settings.cambioRefertoNelMove && destination.startsWith('fonte:03-fatto/')) {
      const md = settings.uploads.find(u => u.remote.endsWith('/delivery.run-AI1.md'));
      Object.assign(md, settings.cambioRefertoNelMove);
    }
    settings.stage = destination.slice('fonte:'.length).split('/')[0];
    settings.folder = destination.slice('fonte:'.length).split('/').slice(1).join('/');
    if (settings.inboxIntake && args[1].startsWith('fonte:01-da-implementare/')) {
      const folder = args[1].slice('fonte:01-da-implementare/'.length);
      settings.folderId = `inbox-${folder}`;
      settings.inbox = settings.inbox.filter((entry) => !entry.Path.startsWith(`${folder}/`));
    }
    for (const upload of settings.uploads || []) upload.remote = upload.remote.replace(/^fonte:[^/]+\//, `fonte:${settings.stage}/`);
    saveSettings();
  } else if (args[0] === 'copyto') {
    settings.uploads ??= [];
    const i = settings.uploads.findIndex(item => item.remote === args[2]);
    if (args.includes('--ignore-existing') && i >= 0) process.exit(0);
    const upload = { file: args[1], remote: args[2], ...uploadFile(args[1], args[2], settings.uploads[i]?.id) };
    if (i < 0) settings.uploads.push(upload); else settings.uploads[i] = upload;
    if (settings.folderIdAfterUpload) settings.folderId = settings.folderIdAfterUpload;
    saveSettings();
  } else if (args[0] === 'copy' && settings.inboxIntake && remote.startsWith('fonte:01-da-implementare/')) {
    const folder = remote.slice('fonte:01-da-implementare/'.length);
    for (const entry of settings.inbox.filter((item) => item.Path.startsWith(`${folder}/`))) writeFileSync(join(args[2], entry.Name), originalText);
  } else if (args[0] !== 'deletefile') throw new Error(`rclone fixture: comando sconosciuto ${args[0]}`);
}

if (tool === 'git') {
  if (args[0] === 'rev-parse') console.log('fixture-commit');
  else if (args[0] === 'commit' && settings.commitRifiutato) {
    // Come il hook vero: la prima riga e' il secret scan riuscito, la causa viene dopo.
    console.log('secret-scan: ok (3 file), staged');
    console.error(settings.commitRifiutato);
    process.exit(1);
  }
  else if (!['add', 'commit', 'restore', 'ls-tree'].includes(args[0])) throw new Error(`git fixture: comando sconosciuto ${args[0]}`);
}

if (tool === 'hermes') {
  const file = args[args.indexOf('--file') + 1];
  if (args.includes('send') && file) {
    mkdirSync(dirname(join(root, 'alerts-recorded.txt')), { recursive: true });
    appendFileSync(join(root, 'alerts-recorded.txt'), readFileSync(file, 'utf8') + '\n');
  } else throw new Error('Hermes reale non consentito nella fixture CLI');
}
