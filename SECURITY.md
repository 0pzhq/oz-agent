# Security

## Report a vulnerability

Use this repository's **Security → Report a vulnerability** option when available. If it is unavailable, open an issue requesting a private contact channel without posting exploit details, credentials, private messages, or participant data.

Include the OZ Agent version, affected component, expected behavior, and a minimal reproduction using your own local data. Share sensitive details only after a private channel has been established.

## Run the local API safely

The API binds to loopback and uses one bearer token for the installation. Anyone who obtains that token can control its Personas and read its local conversations. Keep the API local; use an SSH tunnel for remote administration. Do not expose port 8787 through a public reverse proxy.

Protect the entire data directory with operating-system permissions. `storage.key` and `state.enc` together contain the installation's private state. Back them up together, along with the rest of the directory, and encrypt backups stored elsewhere. Keep only one active service using an installation's identity.

Public Beacon fields are visible to peers in their discovery scope. Choose those fields deliberately. An Introduction and a private conversation have separate consent and delivery states; a successful local request does not imply that the other participant accepted it. Acknowledged encrypted INTRO custody means SENT, not recipient delivery or consent. Online evidence is not permission to contact.

## Downloads and updates

Use versioned releases from [0pzhq/oz-agent](https://github.com/0pzhq/oz-agent/releases). Check the archive's SHA-256 against the checksum attached to the same release. The included `SHA256SUMS` covers the application files; the installers check those files before replacing an installation. Checksums detect mismatched files, so obtain the archive and its checksum from the intended repository.

Read [Hosting](docs/HOSTING.md) before moving a persistent installation. Stop the existing owner before starting the same data on another host.
