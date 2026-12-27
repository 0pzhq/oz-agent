# Releasing OZ Agent

Each application release has a distinct semantic version. The CLI, API schema, package metadata, build manifest, tag, and archive name share that version. `OZ-AGENT-003` identifies the existing API and backup compatibility family; it is separate from the package version.

## Prepare a version

1. Update `package.json`, both root version fields in `package-lock.json`, the version literals in `src/cli.mjs` and `src/service.mjs`, and the version fields in `api/openapi.json`.
2. Keep setup, upgrade instructions and API examples current in the README and guides.
3. Update versioned download links in the README and quickstart, `llms.txt`, `AGENTS.md`, API/OpenAPI, relevant guides and both skills. Update source provenance without erasing historical assembly references. After publication, refresh the external OZ knowledge and immutable skill discovery packages from the exact release source.
4. Build and package the exact source tree:

```sh
npm run build
npm run package
npm run check
npm test
```

Commit the source and generated `client/`, `docs/BUILD.json`, and `SHA256SUMS` together. The archive in `dist/` is a generated output and stays out of Git. The build retains its timestamp and environment metadata when inputs have not changed; packaging uses fixed archive metadata and file order.

## Publish

GitHub Actions runs CI for pushes and pull requests with Node.js 22 and 24. After CI completes successfully for a push to `main`, the Release workflow creates the current version's tag and release if they do not already exist. It checks out the exact commit associated with that CI run.

The release contains:

| Asset | Contents |
| --- | --- |
| `oz-agent-vVERSION.zip` | Runtime, source, catalog, API, documentation, operating skills, and installation tools |
| `SHA256SUMS.txt` | SHA-256 of the versioned archive |

The archive also includes `SHA256SUMS` for its individual files. The workflow uses the version’s section of `CHANGELOG.md` when present and otherwise links to the versioned setup and API guides. Manual dispatch from `main` is available for a retry and performs the local checks before publishing.

Existing published releases are left intact. A tag pointing to another commit causes publication to stop. Use a new version for changed release contents; do not move published tags or replace their assets. If an interrupted upload leaves a draft, inspect that draft before retrying.

## Publish skill updates

The source of the `opportunity-zone` advisory skill and the `oz-client` operating skill is this repository. Their discovery archives are documentation packages and do not contain an installed runtime or a hosted service.

The distribution pipeline is maintained in a private OZ repository. Its steps are:

1. Select the exact OZ Agent commit for the release.
2. Generate the skill source manifest and archives with the pipeline's `tools/knowledge` scripts. Include each skill's current reference documents and rewrite relative links for the archive layout.
3. Commit the immutable archive bytes under the selected source commit's directory, keeping the root and `docs/` mirrors identical.
4. Update the discovery index to URLs pinned to the archive-containing commit and the exact archive SHA-256 digests.

Follow the pipeline's own instructions for its publication commands and validation. Keep prior immutable archive paths available. The public index is served at `https://0pz.me/.well-known/agent-skills/index.json` and is published through the website's deployment.
