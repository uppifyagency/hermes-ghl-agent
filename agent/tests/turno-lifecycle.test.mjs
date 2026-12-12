import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { completionStatus, recoveryAction, recoveryDue, beginRecovery, clientView, recoveryFingerprint,
  adoptRecoveryBaseline, recoveryRetryAt, implementazioneSenzaScritture } from '../src/turno/lifecycle.mjs';
import { recoveryCodeVersion } from '../src/turno/code-version.mjs';

const turnoX = { slug: 'x', run: 'AI1', intake: { locationId: 'loc-x' }, drive: { originale: 'doc.docx' } };

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'impronta-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const git = (...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, encoding: 'utf8', env });
  const files = {
    'src/compile/compile.mjs': 'export const v = 1;\n',
    'scripts/turno.mjs': '// turno\n',
    'knowledge/api/forma-form.json': '{"campi":[]}',
    'specs/x.run-AI1.json': '{"workflows":[]}',
    'client-docs/x/documento-operativo.md': '# x\n',
    'artifacts/x/.keep': '',
  };
  git('init', '-q');
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  git('add', '.');
  git('commit', '-qm', 'init');
  const commit = (file, text) => { writeFileSync(join(root, file), text); git('add', file); git('commit', '-qm', file); };
  const version = () => ({ fingerprint: recoveryFingerprint({ root, turno: turnoX, remoteFiles: [] }), codeVersion: recoveryCodeVersion(root) });
  return { root, git, commit, version };
}

function twoAuthorAttempts(version) {
  const t = {};
  beginRecovery(t, version, 'author', '2026-10-04T10:00:00Z');
  beginRecovery(t, version, 'author', '2026-10-04T10:05:00Z');
  return t;
}
const DAY_AFTER = Date.parse('2026-10-05T10:00:00Z');

test('ogni touch di recovery-force cambia il fingerprint, non solo il primo', () => {
  const root = mkdtempSync(join(tmpdir(), 'force-'));
  const turno = { slug: 'x', run: 'AI1', drive: { originale: 'doc.docx' } };
  const fp = () => recoveryFingerprint({ root, turno, remoteFiles: [] });
  const senza = fp();
  mkdirSync(join(root, 'artifacts', 'x'), { recursive: true });
  const force = join(root, 'artifacts', 'x', 'recovery-force');
  writeFileSync(force, '');
  utimesSync(force, 1000, 1000);
  const primo = fp();
  utimesSync(force, 2000, 2000);
  const secondo = fp();
  assert.notEqual(senza, primo);
  assert.notEqual(primo, secondo);
});

test('una recovery che fallisce sempre uguale rallenta fino a 6 ore, ma non si ferma', () => {
  const t = {};
  const at = (iso) => Date.parse(iso);
  const v = { fingerprint: 'f', codeVersion: 'c' };
  beginRecovery(t, v, 'recover', '2026-10-04T00:00:00Z');
  assert.equal(recoveryDue(t, v, at('2026-10-04T00:14:00Z')), false);
  assert.equal(recoveryDue(t, v, at('2026-10-04T00:15:00Z')), true);
  beginRecovery(t, v, 'recover', '2026-10-04T00:15:00Z');
  assert.equal(recoveryDue(t, v, at('2026-10-04T00:44:00Z')), false);
  assert.equal(recoveryDue(t, v, at('2026-10-04T00:45:00Z')), true);
  t.recovery.attempts = 24;
  assert.equal(recoveryDue(t, v, at('2026-10-04T06:14:00Z')), false);
  assert.equal(recoveryDue(t, v, at('2026-10-04T06:15:00Z')), true);
  assert.equal(recoveryDue(t, { ...v, fingerprint: 'altro' }, at('2026-10-04T00:16:00Z')), true);
});

test('il monitor mostra cliente, fase, ultimo avanzamento e blocco reale', () => {
  const t = { slug: 'x', fasi: { apply: { at: '2026-10-03T10:00:00Z' }, recovery: { at: '2026-10-04T05:00:00Z', exit: 1 } },
    esito: { errore: 'recovery fallita (exit 1): consultare recovery.log' } };
  beginRecovery(t, { fingerprint: 'f', codeVersion: 'c' }, 'recover', '2026-10-04T05:00:00Z');
  t.recovery.lastError = 'selective reuse lacks ownership: [AI1] Appuntamento cancellato';
  t.recovery.lastErrorAt = '2026-10-04T05:01:00Z';
  t.esito.at = '2026-10-04T05:02:00Z';
  const v = clientView(t);
  assert.equal(v.status, 'blocked');
  assert.equal(v.phase, 'apply');
  assert.equal(v.lastProgressAt, '2026-10-03T10:00:00Z');
  assert.equal(v.block, t.recovery.lastError);
  assert.equal(v.nextRetryAt, '2026-10-04T05:15:00.000Z');
  t.esito = { errore: 'ripresa manuale fallita altrove', at: '2026-10-04T09:00:00Z' };
  assert.equal(clientView(t).block, 'ripresa manuale fallita altrove');
  const consegnato = { slug: 'y', reviewFileId: 'r', esito: { pulito: true, errore: 'vecchio' }, worker: { error: 'vecchio' },
    fasi: { consegna: { sha256: 'h', at: '2026-10-02T10:00:00Z' }, slack: { status: 'sent' }, drive03: { at: '2026-10-02T10:01:00Z' } },
    slackDelivery: { recipient: { id: 'U1' }, messages: { channel: { status: 'sent', ts: '1.2' }, dm: { status: 'sent', ts: '1.3' } } } };
  assert.equal(clientView(consegnato).status, 'completed');
  assert.equal(clientView(consegnato).block, null);
});

test('process completed does not mean client delivered', () => {
  assert.equal(completionStatus({ worker: { status: 'completed' }, fasi: { apply: { exit: 1 } }, esito: { pulito: false } }), 'blocked');
  assert.equal(recoveryAction({ worker: { status: 'completed', implementationRequested: true }, fasi: { apply: { exit: 1 } } }), 'recover');
});

test('verified clean report needs both notification receipts and final placement', () => {
  const t = { reviewFileId: 'review123', esito: { pulito: true }, fasi: { consegna: { sha256: 'hash' }, slack: { status: 'sent' } },
    slackDelivery: { recipient: { id: 'U123' }, messages: { channel: { status: 'sent', ts: '1.234' }, dm: { status: 'uncertain' } } } };
  assert.equal(completionStatus(t), 'notification_pending');
  t.slackDelivery.messages.dm = { status: 'sent', ts: '1.235' };
  assert.equal(completionStatus(t), 'delivery_pending');
  t.fasi.drive03 = { status: 'moved_verified' };
  assert.equal(completionStatus(t), 'completed');
});

test('l autore ritenta con attesa crescente, un input nuovo lo riprende subito', () => {
  const t = {}, v = { fingerprint: 'input1', codeVersion: 'c' };
  beginRecovery(t, v, 'author', '2026-10-02T10:00:00Z');
  assert.equal(recoveryDue(t, v, Date.parse('2026-10-02T10:14:00Z')), false);
  assert.equal(recoveryDue(t, v, Date.parse('2026-10-02T10:15:00Z')), true);
  beginRecovery(t, v, 'author', '2026-10-02T10:15:00Z');
  assert.equal(recoveryDue(t, v, Date.parse('2026-10-02T10:44:00Z')), false);
  assert.equal(recoveryDue(t, v, Date.parse('2026-10-02T10:45:00Z')), true);
  assert.equal(recoveryDue(t, { ...v, fingerprint: 'input2' }), true);
});

test('author, finish, report, implement e setup_retry rallentano fino a 6 ore ma non si fermano', () => {
  const v = { fingerprint: 'input1', codeVersion: 'c' };
  for (const action of ['author', 'finish', 'report', 'implement', 'setup_retry']) {
    const t = {};
    for (let i = 0; i < 12; i++) beginRecovery(t, v, action, '2026-10-02T10:00:00Z');
    assert.equal(recoveryRetryAt(t), Date.parse('2026-10-02T16:00:00Z'), action);
    assert.equal(recoveryDue(t, v, Date.parse('2026-10-02T15:59:00Z')), false, action);
    assert.equal(recoveryDue(t, v, Date.parse('2026-10-02T16:00:00Z')), true, action);
  }
});

test('un fix al compilatore concede un solo tentativo in piu, senza azzerare il conteggio', () => {
  const { git, commit, version } = repo();
  const t = twoAuthorAttempts(version());
  assert.equal(recoveryDue(t, version(), Date.parse('2026-10-04T10:20:00Z')), false);
  commit('src/compile/compile.mjs', 'export const v = 2;\n');
  assert.equal(recoveryDue(t, version(), Date.parse('2026-10-04T10:20:00Z')), true);
  beginRecovery(t, version(), 'author', '2026-10-04T10:20:00Z');
  assert.equal(t.recovery.attempts, 3);
  assert.equal(recoveryDue(t, version(), Date.parse('2026-10-04T11:00:00Z')), false);
  git('commit', '-q', '--allow-empty', '-m', 'stesso albero');
  assert.equal(recoveryDue(t, version(), Date.parse('2026-10-04T11:00:00Z')), false, 'un commit con lo stesso codice non e un codice nuovo');
});

test('un fix al codice tiene il backoff della recover dove era arrivato', () => {
  const { commit, version } = repo();
  const t = {};
  beginRecovery(t, version(), 'recover', '2026-10-04T00:00:00Z');
  beginRecovery(t, version(), 'recover', '2026-10-04T00:15:00Z');
  commit('scripts/recover-client.mjs', '// nuovo\n');
  assert.equal(recoveryDue(t, version(), Date.parse('2026-10-04T00:16:00Z')), true);
  beginRecovery(t, version(), 'recover', '2026-10-04T00:16:00Z');
  assert.equal(t.recovery.attempts, 3);
  assert.equal(recoveryDue(t, version(), Date.parse('2026-10-04T01:15:00Z')), false);
  assert.equal(recoveryDue(t, version(), Date.parse('2026-10-04T01:16:00Z')), true);
});

test('uno spec nuovo azzera i tentativi', () => {
  const { root, version } = repo();
  const t = twoAuthorAttempts(version());
  writeFileSync(join(root, 'specs/x.run-AI1.json'), '{"workflows":[{"name":"nuovo"}]}');
  assert.equal(recoveryDue(t, version(), Date.parse('2026-10-04T10:20:00Z')), true);
  beginRecovery(t, version(), 'author', '2026-10-04T10:20:00Z');
  assert.equal(t.recovery.attempts, 1);
  assert.equal(recoveryDue(t, version(), Date.parse('2026-10-04T10:35:00Z')), true);
});

test('un turno.json senza codeVersion registra la versione al primo tick e non riparte', () => {
  const { root, version } = repo();
  const v = version();
  const finish = { recovery: { fingerprint: 'impronta-composta-di-prima', action: 'finish', attempts: 2, lastAttemptAt: '2026-10-02T17:00:00Z' } };
  assert.equal(adoptRecoveryBaseline(finish, v), true);
  assert.equal(recoveryDue(finish, v, Date.parse('2026-10-02T17:29:00Z')), false);
  assert.equal(recoveryDue(finish, v, Date.parse('2026-10-02T17:30:00Z')), true);
  assert.equal(finish.recovery.attempts, 2);
  assert.equal(adoptRecoveryBaseline(finish, v), false);
  const dance = { recovery: { fingerprint: 'impronta-composta-di-prima', action: 'recover', attempts: 3, lastAttemptAt: '2026-10-04T13:56:37.653Z' } };
  adoptRecoveryBaseline(dance, v);
  assert.equal(recoveryDue(dance, v, Date.parse('2026-10-04T14:56:00Z')), false);
  assert.equal(recoveryDue(dance, v, Date.parse('2026-10-04T14:57:00Z')), true);
  assert.equal(adoptRecoveryBaseline({}, v), false, 'un cliente mai ripreso non ha nulla da migrare');
  const handoff = { recovery: { action: 'finish' } };
  assert.equal(adoptRecoveryBaseline(handoff, v), false, 'la consegna parziale scrive solo l azione, senza tentativi da proteggere');
  assert.equal(recoveryDue(handoff, v, DAY_AFTER), true);
  writeFileSync(join(root, 'specs/x.run-AI1.json'), '{"workflows":[{"name":"nuovo"}]}');
  assert.equal(recoveryDue(finish, version(), Date.parse('2026-10-02T17:01:00Z')), true, 'dopo la migrazione uno spec nuovo si vede');
});

test('esito delle fasi e codice non entrano nell impronta d input', () => {
  const { root, commit, version } = repo();
  const before = version();
  writeFileSync(join(root, 'artifacts/x/run-manifest.run-AI1.json'), JSON.stringify({ phases: { apply: { status: 'failed', evidence: { sha256: 'a' } } } }));
  commit('scripts/turno.mjs', '// turno cambiato\n');
  const after = version();
  assert.equal(after.fingerprint, before.fingerprint);
  assert.notEqual(after.codeVersion, before.codeVersion);
});

test('un file lasciato sulla macchina senza commit non e una versione nuova', () => {
  const { root, version } = repo();
  const before = version().codeVersion;
  writeFileSync(join(root, 'scripts/census.py'), 'print(1)\n');
  writeFileSync(join(root, 'src/compile/compile.mjs'), 'export const v = 99;\n');
  assert.equal(version().codeVersion, before);
});

test('un JSON di knowledge letto dal compilatore e codice', () => {
  const { commit, version } = repo();
  const before = version().codeVersion;
  commit('knowledge/api/forma-form.json', '{"campi":["nome"]}');
  assert.notEqual(version().codeVersion, before);
});

test('il commit del turno su spec e documento del cliente non e codice nuovo', () => {
  const { commit, version } = repo();
  const before = version().codeVersion;
  commit('specs/x.run-AI1.json', '{"workflows":[{"name":"consegnato"}]}');
  commit('client-docs/x/documento-operativo.md', '# x, revisione 2\n');
  assert.equal(version().codeVersion, before);
});

test('togliere il blocco d accesso registrato e un input nuovo', () => {
  const { root, version } = repo();
  const access = join(root, 'artifacts/x/recovery-access.json');
  const free = version().fingerprint;
  writeFileSync(access, JSON.stringify({ client: 'x', locationId: 'loc-x', state: 'blocked', at: '2026-10-04T12:29:21.985Z' }));
  const blocked = version().fingerprint;
  assert.notEqual(blocked, free);
  writeFileSync(access, JSON.stringify({ client: 'x', locationId: 'loc-x', state: 'blocked', at: '2026-10-04T12:44:21.985Z' }));
  assert.equal(version().fingerprint, blocked, 'riscrivere il blocco non e un input nuovo');
  writeFileSync(access, JSON.stringify({ client: 'x', locationId: 'altra-location', state: 'blocked' }));
  assert.equal(version().fingerprint, free, 'il blocco di un altra location non ferma questo cliente');
  writeFileSync(access, '{"client": "x", troncato');
  assert.equal(version().fingerprint, blocked, 'un file illeggibile blocca questo cliente');
  rmSync(access);
  assert.equal(version().fingerprint, free);
});

test('senza location registrata nel turno un file d accesso presente blocca comunque', () => {
  const root = mkdtempSync(join(tmpdir(), 'access-no-location-'));
  const turno = { slug: 'x', run: 'AI1', drive: { originale: 'doc.docx' } };
  const fp = () => recoveryFingerprint({ root, turno, remoteFiles: [] });
  const free = fp();
  mkdirSync(join(root, 'artifacts', 'x'), { recursive: true });
  writeFileSync(join(root, 'artifacts', 'x', 'recovery-access.json'), JSON.stringify({ client: 'x', locationId: 'loc-x' }));
  assert.notEqual(fp(), free);
});

test('implementazione richiesta senza scritture sul CRM: si rifa implement, non recover', () => {
  const root = mkdtempSync(join(tmpdir(), 'senza-scritture-'));
  try {
    mkdirSync(join(root, 'artifacts'), { recursive: true });
    const audit = join(root, 'artifacts', 'audit.log');
    const t = { ...turnoX, author: { status: 'approved' }, fasi: { spec: {} },
      worker: { implementationRequested: true, implementationStartedAt: '2026-10-14T08:39:11.832Z' } };
    // Scritture vecchie (reset del giorno prima) e di un'altra location non contano.
    writeFileSync(audit, [
      { at: '2026-10-13T15:45:57.293Z', event: 'write_attempt', locationId: 'loc-x' },
      { at: '2026-10-14T09:00:00.000Z', event: 'write_attempt', locationId: 'loc-y' },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n');
    assert.equal(recoveryAction(t), 'recover');
    assert.equal(implementazioneSenzaScritture(t, { root }), true);

    assert.equal(implementazioneSenzaScritture({ ...t, fasi: { spec: {}, apply: { exit: 0 } } }, { root }), false);
    assert.equal(implementazioneSenzaScritture({ ...t, fasi: { spec: {}, apply: { exit: 1 } } }, { root }), true);
    mkdirSync(join(root, 'artifacts', 'x'), { recursive: true });
    writeFileSync(join(root, 'artifacts', 'x', 'run-manifest.run-AI1.json'), '{}');
    assert.equal(implementazioneSenzaScritture({ ...t, fasi: { spec: {}, apply: { exit: 1 } } }, { root }), false);
    assert.equal(implementazioneSenzaScritture({ ...t, author: { status: 'failed' } }, { root }), false);
    assert.equal(implementazioneSenzaScritture({ ...t, worker: { implementationRequested: true } }, { root }), false);

    writeFileSync(audit, JSON.stringify({ at: '2026-10-14T08:40:00.000Z', event: 'write_attempt', locationId: 'loc-x' }) + '\n', { flag: 'a' });
    assert.equal(implementazioneSenzaScritture(t, { root }), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("il monitor mostra l errore del worker solo se il worker e fallito, non quello di un tentativo vecchio", () => {
  const vecchio = { slug: "z", worker: { status: "delivered_partial", error: "ENOENT: author-access vecchio" } };
  assert.equal(clientView(vecchio).block, null);
  assert.equal(clientView({ ...vecchio, worker: { status: "failed", error: "ENOENT: adesso" } }).block, "ENOENT: adesso");
});

test('lo stato mostra la correzione automatica e le correzioni umane, e niente se non ce ne sono', () => {
  const t = { slug: 'x', fasi: {} };
  assert.equal(clientView({ ...t, semanticCorrection: { status: 'fused' } }).correzione, 'automatica fused');
  assert.equal(clientView({ ...t, humanCorrections: [{ status: 'rejected' }, { status: 'reviewing' }] }).correzione, 'umane 2, ultima reviewing');
  assert.equal(clientView({ ...t, semanticCorrection: { status: 'failed' }, humanCorrections: [{ status: 'approved' }] }).correzione, 'automatica failed; umane 1, ultima approved');
  assert.equal('correzione' in clientView(t), false);
  assert.equal('correzione' in clientView({ ...t, humanCorrections: [] }), false);
});
