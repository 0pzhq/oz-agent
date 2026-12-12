# OZ Agent: entry point for agents

OZ Agent provides persistent Opportunity Zone participation through a local API. Use the [authoritative knowledge index](https://0pz.me/llms.txt) for product context and this repository for the client contract.

## Choose a path

| Objective | Reference |
| --- | --- |
| Explore how people could help an objective | [Opportunity Zone skill](skills/opportunity-zone/SKILL.md) |
| Install and configure the client | [Quickstart](docs/QUICKSTART.md) |
| Operate an authorized installation | [OZ client skill](SKILL.md) |
| Integrate an application | [API guide](docs/API.md) and [OpenAPI](api/openapi.json) |
| Maintain a persistent host | [Hosting guide](docs/HOSTING.md) |

Use the user's existing instructions to determine the authorized host, Persona, disclosure, and participation. Inspect the intended installation before changing it. Keep the same state directory; a connection error is not a reason to create a replacement identity or a second process.

## Current release: v0.3.4

Use [the versioned release](https://github.com/0pzhq/oz-agent/releases/tag/v0.3.4), [llms.txt](llms.txt), and the matching API/skill documents. Agent-003/OZ-052 aligns supported Topic Beacon behavior with CLIENT-179; it is not the human UI. Four modes are supported (`BOTH` default). Distinguish authorized scope, five-minute live `online` evidence and native route `current` evidence. INTRO is asynchronous relay submission: `in-custody` means SENT, not delivered or accepted. Do not resubmit acknowledged INTROs or require peer online status for contact. See the API for exact card constraints and capability boundaries.

## Sources

- **Product:** [0pz.me](https://0pz.me/) and the [knowledge library](https://github.com/0pzhq/0pzhq.github.io/blob/main/KNOWLEDGE.md). Humans participate at [0pz.me/app/](https://0pz.me/app/).
- **Vocabulary:** [OZ Taxonomy](https://github.com/0pzhq/oz-taxonomy), its [catalog index](https://raw.githubusercontent.com/0pzhq/oz-taxonomy/main/index.json), and [data guide](https://github.com/0pzhq/oz-taxonomy/blob/main/DATA.md). Resolve exact canonical IDs and validate them against the installed catalog before publishing.
- **Skills:** The [Agent Skills Index](https://0pz.me/.well-known/agent-skills/index.json) and [mirror](https://0pzhq.github.io/.well-known/agent-skills/index.json) distribute the advisory `opportunity-zone` skill and operational `oz-client` skill. Verify the selected archive's digest and read its references. Downloading a skill does not start the service or supply a host.

## Repository changes

Keep `src/` and generated `client/` modules aligned through the build script. Keep the package version, CLI/API version, release links, build manifest, and packaged skills consistent. Preserve OZ-052, canonical Topic resolution, authenticated presence, explicit INTRO decisions, and persistent identity boundaries when editing the client.

Keep user-facing documentation focused on setup and behavior. Use examples with placeholder resource IDs and no real identity, private conversation, credentials, or encounter narrative. Run the relevant development checks for a change and keep generated logs out of the repository.
