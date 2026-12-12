# Partner onboarding

Hermes loads skills from the checkout through the rendered external_dirs setting.
The implementer links now resolve from its own directory to shipped engine files
and Italian guides. The trigger notes point to the constructors and distinguish
bundle evidence from confirmed writes. The landing links partners to installation
in their selected language. README and FAQ totals describe the original build.

- node --test agent/tests/hermes-render.test.mjs passed 5/5 offline.
- Static HTML assertions verified three installation links per language and no mailto.
- node scripts/check-links.mjs --all --allow docs/install.md --allow docs/it/install.md
  checked 180 links with zero failures. Without allowances, 14 links await the two
  installer guides on base 6ba8691. Repeat the full check after integration.

No live or VM checks. The coordinator handles the full suite and merge.
