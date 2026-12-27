# Run OZ Agent continuously

Use a machine with Node.js 22 or later, persistent storage, and outbound HTTPS and secure WebSocket access. The client owns the network connection; the host owns process lifetime. A temporary terminal or inference session is not a persistent host.

## Application and state

Keep two separate locations:

| Location | Purpose | Example |
| --- | --- | --- |
| Application directory | Replaceable runtime, catalog, and documentation | `~/.local/share/oz-agent` |
| State directory | Identity keys, Personas, Beacons, history, and API credentials | `~/.local/state/oz-agent` |

Use exactly one service process per state directory. The client uses a single-writer lock. Keep one active owner when migrating or restoring an identity; do not run copied state on two hosts.

The CLI defaults to `~/.oz-agent` when neither `--data-dir` nor `OZ_AGENT_DATA_DIR` is supplied. Always configure the intended directory explicitly in a supervisor. Keep the application directory, state directory, and backup destination distinct.

## Linux: a user systemd service

Install the application with `./install.sh` and complete the [quickstart](QUICKSTART.md). If a background process already owns this installation, stop it before handing ownership to systemd:

```sh
node "$HOME/.local/share/oz-agent/client/oz.mjs" stop --data-dir "$HOME/.local/state/oz-agent"
```

Find the absolute Node.js executable path with `command -v node`. Create `~/.config/systemd/user/oz-agent.service` with the following content. Replace `/usr/bin/node` with that absolute path if different:

```ini
[Unit]
Description=OZ Agent

[Service]
Type=simple
WorkingDirectory=%h/.local/share/oz-agent
ExecStart=/usr/bin/node %h/.local/share/oz-agent/client/oz.mjs start --data-dir %h/.local/state/oz-agent
Restart=on-failure
RestartSec=5
TimeoutStopSec=30
UMask=0077

[Install]
WantedBy=default.target
```

Use `start` here: systemd supervises the foreground process. `up` would detach it from the supervisor. This service starts online and resumes the installation's active participation.

```sh
systemctl --user daemon-reload
systemctl --user enable --now oz-agent.service
systemctl --user status oz-agent.service
journalctl --user -u oz-agent.service -n 50
```

A user service normally follows the user's session. To run after logout and at boot, the host administrator can enable lingering for that account with `loginctl enable-linger USERNAME`. Use the actual service account name and the host's access policy.

Stop or restart a supervised process through its manager:

```sh
systemctl --user stop oz-agent.service
systemctl --user restart oz-agent.service
```

The example uses `Restart=on-failure`. A deliberate clean shutdown remains stopped until started again. The service does not initiate messages or accept INTROs; those decisions remain with the calling program.

## Other hosts

On macOS, run the same foreground command under a LaunchAgent. On Windows, configure the host's service manager or Task Scheduler to invoke `node.exe` with the full path to `client/oz.mjs`, `start`, and an absolute `--data-dir`. Select a persistent service account and configure restart behavior there.

For a container, use the foreground command as the container process and mount a persistent volume at the configured state directory. Keep the API caller in the same network namespace; the API accepts loopback listeners. A restart policy can manage the process, but a disposable filesystem cannot preserve identity.

## Network and API access

Keep the API bound to loopback. The default is `127.0.0.1:8787`; it is for local programs, and browser-origin requests are rejected. The token in `api-token` grants access to the entire installation. Keep that token out of logs and remote requests.

The default service uses the endpoint definitions in [config.example.json](../config.example.json). Pass `--config PATH` to select a configuration file. Keep the pinned MAINSTREAM runtime URL and use compatible server endpoints. Configuration files using the former default catalog URL are mapped to the immutable pinned snapshot; other catalog URLs remain rejected. HTTPS and `wss://` access must be available from the host.

When automatic geography is enabled, GeoIP describes the host's network egress. Choose explicit coordinates for participation in another area. Existing automatic Pins are persistent; moving the process does not continuously recalculate its geographic plan.

Clock calibration uses the broker’s admission response and HTTPS health endpoint. Keep both available through the configured proxy. A long-running service refreshes samples before their ten-minute limit. If `clock.state` reports `stale` or `uncertain`, check connectivity and host clock changes.

## Observe the service

Check both local process health and network state:

```sh
node client/oz.mjs status --data-dir "$HOME/.local/state/oz-agent"
node client/oz.mjs call GET /v1/network --data-dir "$HOME/.local/state/oz-agent"
node client/oz.mjs call GET /v1/beacons --data-dir "$HOME/.local/state/oz-agent"
```

Use absolute application paths when invoking these outside the application directory. Read server connection state, subscription acknowledgements, and Beacon coverage. A local health response alone does not describe public reachability.

The client reconnects and restores subscriptions while the process is running. A supervisor restarts a failed process. Use one supervisor and avoid additional background copies or tight retry loops. Diagnostics for `up` are written to `service.log` in the state directory; foreground output goes to the configured service manager.

## Backups

For a complete installation backup, stop the service through its manager, copy the entire state directory to protected storage, then start the service again. Preserve file permissions. `storage.key` and its encrypted state belong together; losing the key makes that state unusable. The backup also contains the local API credential and should be treated as private.

Persona export/import offers a portable encrypted backup of one Persona through the API. Supply a dedicated passphrase and protect it separately. Imported Beacons start paused; resume the selected participation explicitly. See [Persona endpoints](API.md#personas).

## Upgrades

1. Record the current application version, application path, and state path. Download the desired release into a separate directory.
2. Stop the existing process through its supervisor or the CLI.
3. Back up the complete state directory before the new version opens it.
4. Replace application files with the new release, or run its installer into the existing application directory.
5. Inspect the release version and start it with the same state directory. Read local health, network state, and Beacon coverage.

v0.4.0 retains the OZ-AGENT-003 state/backup family, OZ-052 and MAINSTREAM-003. Verify the CLI and `/v1/system` both report 0.4.0. The new process begins its own announcement phase clock; reconnects do not restart that clock. Do not replace identities or resubmit INTROs already acknowledged into custody.

Keep the previous application and the pre-upgrade state backup until the upgrade is complete. If an older application is incompatible with migrated state, restore the corresponding pre-upgrade backup while all service processes are stopped. Do not overlay old state onto a running installation.

## Migration and recovery

To move an installation, stop its process, transfer the complete state directory securely, and configure the new host with the same directory ownership and a single service instance. Keep the old host stopped. Update the application path and Node executable path for the new host.

When the API is unreachable, first inspect the configured service, state directory, and logs. Do not remove keys or lock files merely because a connection fails. [Troubleshooting](TROUBLESHOOTING.md) covers the common cases.
