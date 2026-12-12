# 05 — README, docs, landing page, SVGs

The public face of the repository: `README.md` + `README.it.md`, `docs/` (EN) and `docs/it/`
(IT), `site/index.html`, four animated SVGs in `assets/`, and a relative-link checker.

## What is in the PR

- `assets/hero.svg`, `pipeline.svg`, `safety.svg`, `architecture.svg`: hand-written SVG,
  system fonts, no scripts or external resources. Colours are CSS variables with a
  `prefers-color-scheme: dark` palette; each SVG draws its own background, so it stays
  legible if GitHub's theme and the OS theme disagree. CSS animations sit inside
  `prefers-reduced-motion: no-preference`; the one SMIL motion (the dot in the apply loop)
  and the moving token in `safety.svg` are hidden under `reduce`. The static frame is the
  complete picture.
- `README.md` / `README.it.md`: pitch, how it works, differentiators, safety, three
  integration levels, quickstart (only `hermes-ghl-agent init` + link to `docs/install.md`,
  which PR 4 writes), limits, license, credits.
- `docs/`: `README.md` (index), `concepts.md`, `spec-reference.md` (EN only), `agent.md`,
  `meeting-to-brief.md`, `faq.md`; `docs/it/` has the index and the four README-level pages.
- `site/index.html`: one static page, no build, no CDN, same palette and fonts as the SVGs,
  EN/IT toggle (`?lang=it`, remembered in `localStorage` inside try/catch, browser language
  as fallback). CTA `mailto:partners@example.com` is a placeholder for Vlad to change.
- `scripts/check-links.mjs`: relative links and `#fragment` anchors (GitHub slugs) in the
  READMEs, `docs/` and `site/`; `--all` for the whole repo; `--allow <path>` for a target
  another PR adds.

## Decisions

1. **Every number has a source.** 3,144 offline tests = 2,031 engine + 1,097 agent (build
   log 03, Docker runs) + 16 meeting-to-brief (build log 02; re-run here: 16/16 pass, Node
   26, macOS). 73 action / 23 trigger types and 72/22 with own receipts: build log 01. These
   are documented counts from earlier PRs, not re-measured here except the 16.
2. **Seven stages** = the engine commands in order: discover, author (packet/check), setup,
   plan, apply, review, deliver; aftercare (`controlla-consegna`) drawn after delivery.
   `implement` is drawn as stages 3–7 because it takes an authored spec.
3. **Save loop** drawn as `PUT → auto-save → commit → read back` because the engine saves in
   three requests (`engine/src/ghl/wf.mjs`, "TRE passi") before the read-back.
4. **Re-run gate wording** comes from `decidiRiscrittura` (`engine/src/run/rirun.mjs`):
   published → stop unless `--skip-drifted`; no receipt → stop unless `--adopt`; changed ID →
   `--adopt`; incomplete snapshot → stop.
5. **"Every registered type has a receipt" was not written**: two types rest on an Ask AI
   read-back and the server catalogue (build log 01). The docs say so in Limits.
6. **No claim about the public API's coverage**: the FAQ says the engine uses the builder's
   requests, without asserting what the public API lacks (no source in the repo).
7. **Site assets by relative path** (`../assets/*.svg`, `../docs/...`): the page works when
   served from the repository root (GitHub Pages from the root, or a local clone). Copying
   the SVGs into `site/` would duplicate them.
8. **Trademarks**: Hermes credited with MIT and a non-endorsement line; GoHighLevel named as
   a trademark of its owner, no affiliation claimed.
9. **No personal name outside LICENSE.** The leak scan rejects the owner's name in new
   files; the READMEs point to `LICENSE` for the copyright holder, the site footer says
   "© 2026".
10. **Wide diagrams on phones** scroll sideways inside their frame (min-width 680 px)
   instead of shrinking text to ~5 px; the page itself never scrolls sideways.

## How verified

- `xmllint --noout assets/*.svg`: all four parse.
- Each SVG rendered inside an `<img>` on a GitHub-like page (white `#ffffff` and dark
  `#0d1117`) with headless Chromium (Playwright from `engine/node_modules`), light and dark
  colour scheme, 2× scale; screenshots read one by one. Fixed from them: pill overflow and
  icon overlap in the hero, command overflow in the pipeline cards and the aftercare box,
  title/subtitle overlap and boundary label overflow in the architecture.
- Reduced motion: opened as a top-level document, `reducedMotion: 'reduce'` gives the hero
  ring computed opacity `0` and `matchMedia` true; `no-preference` animates (opacity 0.99).
  Inside `<img>`, Playwright's emulation did not reach the image document (the ring still
  animated), so the in-`<img>` behaviour under a real OS setting is **not verified**.
- Landing page at 1280 px and 390 px, light and dark, EN and IT (`?lang=it`): no console
  errors, no failed requests, `scrollWidth == innerWidth` at both widths, all four images
  decode (`naturalWidth 960`). Full-page captures leave the pipeline figure blank (a capture
  artefact: a viewport screenshot of `#how` shows it rendered); section anchors got
  `scroll-margin-top` for the sticky header.
- `node scripts/check-links.mjs --allow docs/install.md`: 156 links, 0 broken. Mutation:
  a wrong file name and a wrong `#fragment` each make it report 1 broken link and exit 1.
- `~/.config/hermes-ghl-agent-build/leak-scan.sh`: `LEAK-SCAN: OK` before the commit.

## Not done

- `docs/install.md` does not exist on this branch; PR 4 adds it. Until then the checker
  needs `--allow docs/install.md`.
- `--all` finds 14 broken links in files this PR did not write:
  `agent/hermes/skills/ghl-implementer/SKILL.md` (13, paths of the old monorepo layout and
  knowledge files removed in 01) and `engine/knowledge/trigger/confermati.md` (1, the removed
  `registro.md`). Left for an engine/agent follow-up.
- The SVGs are English only; the Italian README and the IT site show them as they are.
- `docs/spec-reference.md` has no Italian page: the Italian source is
  `engine/knowledge/spec-*.md`.
- Not checked on a real GitHub render (the repo is private and the PR is not merged); the
  `<img>` screenshots stand in for it.
- The landing page is not deployed anywhere.
