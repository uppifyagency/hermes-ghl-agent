import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveIntakeIdentity, assertIntakeSourceNames } from '../src/intake/client-intake.mjs';
const ID = 'Fk3Qm8Zt2Lp9Wx4Rv7Nc';
for (const version of ['v2', 'V12', '2026v2', 'rev3', 'version4']) {
  test(`intake: metadato versione ${version} non è un ID malformato`, () => {
    const result = resolveIntakeIdentity({ folderName: `oak street bakery-${ID}`, fileName: `Documento-${version}-${ID}.docx`, documentText: `Location ID: ${ID}` });
    assert.equal(result.locationId, ID);
    assert.equal(result.slug, 'oak-street-bakery');
    assert.equal(result.originalFile, `Documento-${version}-${ID}.docx`);
    assert.deepEqual([...new Set(result.evidence.map(e => e.value))], [ID]);
  });
  test(`intake: ${version} etichettato esplicitamente come location ID resta non valido`, () => {
    assert.throws(() => resolveIntakeIdentity({ folderName: `oak street bakery-${ID}`, fileName: 'Documento.docx', documentText: `Location ID: ${version}` }), /non valido/i);
  });
}
for (const value of [ID.slice(0, 17), ID + 'abcde', ID.slice(0, 3), ID + 'abcdefghi']) {
  test(`malformed intake: token ${value.length} caratteri nel file non ignorato`, () => {
    assert.throws(() => resolveIntakeIdentity({ folderName: `oak street bakery-${ID}`, fileName: `documento-${value}.docx`, documentText: `Location ID: ${ID}` }), /non valido/i);
  });
  test(`malformed intake: token ${value.length} caratteri nella cartella non ignorato`, () => {
    assert.throws(() => resolveIntakeIdentity({ folderName: `oak street bakery-${value}`, fileName: `documento-${ID}.docx`, documentText: `Location ID: ${ID}` }), /non valido/i);
  });
}
for (const fileName of [`../documento-${ID}.docx`, `/documento-${ID}.docx`, `nested/../documento-${ID}.docx`, `nested/./documento-${ID}.docx`, `nested\\documento-${ID}.docx`, `documento-${ID}.docx\n`]) {
  test(`intake path: ${JSON.stringify(fileName)} respinto anche prima della conversione`, () => {
    assert.throws(() => assertIntakeSourceNames({ folderName: `oak street bakery-${ID}`, fileName }), /file non valido/i);
    assert.throws(() => resolveIntakeIdentity({ folderName: `oak street bakery-${ID}`, fileName, documentText: 'Documento' }), /file non valido/i);
  });
}
test('intake path: sottocartella relativa valida accettata senza normalizzare', () => {
  const fileName = `docs/documento-${ID}.docx`;
  assertIntakeSourceNames({ folderName: `oak street bakery-${ID}`, fileName });
  assert.equal(resolveIntakeIdentity({ folderName: `oak street bakery-${ID}`, fileName, documentText: 'Documento' }).originalFile, fileName);
});
