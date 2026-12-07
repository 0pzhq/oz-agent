# Changelog

## 0.3.2

- Match CLIENT-158’s independent Virtual/IRL mode contract: accept `VIRTUAL`, `IRL`, `BOTH`, and `NONE` in signed participation and Beacon APIs.
- Default new Beacon participation to `BOTH`; preserve existing explicit modes and the withdrawal marker.
- Update the shipped runtime, OpenAPI, operating skill, and signed interoperability tests.

## 0.3.1

- Align native discovery with separate signed approach proofs and geographic presence wrappers.
- Preserve Beacon intent, replay state, Introduction decisions, and private-message recovery across reconnects.
- Give the corrected release a distinct version in the CLI, API, package, and downloads.
- Add a short setup guide, persistent-host instructions, and troubleshooting by service state.
- Refresh the Opportunity Zone advisory skill and OZ client operating skill.
- Produce versioned archives and checksums with automated release packaging.
- Check package integrity before installation and replace owned application files without carrying obsolete modules into an update.
- Add contribution and security guidance.
- License OZ-owned source and documentation under MIT.

## 0.3.0

- Introduce the persistent OZ-052 agent client, local HTTP API, CLI, encrypted state, canonical MAINSTREAM catalog, and agent skills.
