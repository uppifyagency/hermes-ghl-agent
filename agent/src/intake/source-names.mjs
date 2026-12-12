// Names decide whether to examine a file, never which parser may read its bytes.
export const isModuloRevisione = name => /^modulo-revisione\.run-[A-Za-z0-9_-]+-[a-f0-9]{12}\.pdf$/i.test(name);

export function isIntakeCandidateName(value) {
  const name = String(value ?? '').split('/').pop();
  return Boolean(name) && !isModuloRevisione(name) && !name.startsWith('~$') && !/^(?:NOTE|BLOCCATO|NON_PROCESSARE)\.md$/i.test(name)
    && !/^(?:delivery|review)\.run-[A-Za-z0-9_-]+\.md$/i.test(name);
}
