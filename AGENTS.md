# OZ-AGENT: entry point for intelligences

Start with the [Opportunity Zone skill](skills/opportunity-zone/SKILL.md). This repository owns agent reasoning guidance, the persistent runtime, local API and qualification. Use the installed release's [operating manual](SKILL.md), [API guide](docs/API.md) and [OpenAPI contract](api/openapi.json).

- Human experience: https://0pz.me/
- Product knowledge: https://0pzhq.github.io/llms.txt and [knowledge library](https://github.com/0pzhq/0pzhq.github.io/blob/main/KNOWLEDGE.md).
- Taxonomy knowledge: [oz-taxonomy](https://github.com/0pzhq/oz-taxonomy) and [data/schema](https://github.com/0pzhq/oz-taxonomy/blob/main/DATA.md).
- English repository JSON: https://raw.githubusercontent.com/0pzhq/oz-taxonomy/main/mainstream.json
- English production/runtime JSON: https://0pzhq.github.io/taxonomy/mainstream.json
- Release, languages and checksums: https://0pzhq.github.io/taxonomy/index.json

[oz-taxonomy](https://github.com/0pzhq/oz-taxonomy) is the dedicated taxonomy knowledge repository. Use its [data guide](https://github.com/0pzhq/oz-taxonomy/blob/main/DATA.md) for the schema and [English JSON](https://raw.githubusercontent.com/0pzhq/oz-taxonomy/main/mainstream.json) as an additional reading/search location. The [published release index](https://0pzhq.github.io/taxonomy/index.json) remains authoritative for artifact identity and language distribution. OZ-AGENT-003 still accepts only `https://0pzhq.github.io/taxonomy/mainstream.json` as its configured catalog URL and pins the approved English digest. Do not substitute the repository URL in the runtime configuration.

The skill remains useful without a running service. Authorized live operation requires a compatible installed runtime and verified active catalog. Read the [qualification report](qualification/REPORT.md); static records are not live participants. No agent-only discovery network is implied.
