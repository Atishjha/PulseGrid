# PulseGrid
A single-operator smart meter console for Naineet FRD v1.0. The fleet is keyed by DCU and meter address. No resident or apartment records are needed.

## Start
Use Node.js 24.10+ or 26. Tested on Windows with 26.15.1. Extract the archive before launching. On Windows double-click Start.cmd. For a terminal run in this folder use

    node server.js

Open http://127.0.0.1:4180 using that exact address. The local demo runs without installing packages. Use one server per database. Close with Ctrl+C. Local SQLite files persist between runs. The demo starts with 10 synthetic DCUs and 2,000 meters plus 24 synthetic load snapshots. Use Register meters to add additional ranges, e.g. dcu11.local:990, addresses 1–200. Select a serial to inspect its raw phase telemetry and configure the model. Registration edits the local inventory only.

## Three-minute demo
1. Show the simulator label. Click **Read fleet** and watch completion. Open Benchmarks and point out confirmed vs attempted, percentiles and retries. Export JSON.
2. Open Alerts. Search FROZEN or SUSPECTED_FAULTY. Inspect a three-phase serial and identify the phase outside 200–240 V. Explain why an unreachable meter can still show its last good values.
3. Open DCUs, pick a gateway, check the first two reachable meters. In demo run DISCONNECT, CONNECT and SET_LOAD. Inspect limits in the details panel. Clear the selection before changing groups. Select filtered includes every matching page.
4. Show the load forecast and full audit download. CSV/JSON cover all filtered rows. Print / PDF uses browser Save as PDF for the displayed view and current page. Audit contains target IDs and endpoint-level attempt records. Treat real exports as private.

## Naineet onboarding
Cloud mode needs the organizer's credentials and inventory. No live broker run has been made. Install MQTT.js with `npm ci --ignore-scripts`. Copy .env.example to .env locally. Never publish .env, private material, live databases or live audit exports. Keep certificate files outside the repository.

- MODE=cloud. SITE is the assigned topic segment, CLIENT the assigned response namespace, ACCESS_KEY the portal key. Use absolute CERT_PATH, KEY_PATH, CA_PATH pointing respectively to sm-naineet-certificate.pem.crt, sm-naineet-private.pem.key and sm-naineet-rootCA1.pem.
- Confirm RATE (requests/s), BATCH (meters/request), WORKERS and TIMEOUT_MS with organizers. The example rate of 2 is an assumption. Each setting except timeout is a positive integer up to 200. Use a small batch first.
- Start and wait for MQTT online. Register the actual host:port, meter type and assigned range per DCU. Split mixed types into ranges. Read one address, verify the result against the portal, then scale up. Dashboard refreshes cached state every 10 seconds. Reads are operator-triggered.
- Reader can read. Admin can register, configure and control. Operator can read, connect and set limits. Set ROLE=admin during authorized inventory setup, then restart as reader for read-only operation. These are process-wide permissions for a trusted local workstation. No multi-user identity layer. Never expose this server to a network.
- FRD pp. 2–4 specify AWS IoT mutual TLS on 8883, naineet_ client IDs, device/<site> requests and dynamic device/<site>/<client>/<session> replies. The adapter subscribes to client and global errors and accepts correlated responses. One complete packet per request is assumed. Payloads without a matching messageId time out. Confirm topic permissions, control replies (assumed data.status=true per meter), and null CONNECT/DISCONNECT data before enabling controls. SET_LOAD stays blocked until LOAD_SCHEMA=gridLoad,dgLoad is set after verifying that object and kW units. Adapt transport.js if the organizer uses another schema. Re-read after a control to verify actual device state.
- Publishing uses QoS 0 to avoid queued control replay. A missing acknowledgement has an unknown outcome. Check the device before resubmitting. No automatic control retries. READ retries only unresolved addresses twice with exponential delay and jitter.

## Engineering notes
Browser → loopback HTTP → server.js (registry, role checks, operation lock, SQLite) → engine.js (DCU grouping, bounded workers, paced sends, validation) → transport.js (demo or MQTT). POST /run uses a UUID id, op and array ids of local meter indices, plus gridLoad and dgLoad for SET_LOAD. Reuse the same UUID for retries of the same intent. A duplicate returns its existing record. GET /state includes recent jobs and current telemetry. GET /audit downloads all attempts. GET /progress tracks the active job.

A single active job protects all meter commands while allowing parallel batches within it. This sacrifices concurrent independent jobs for simple recovery. The initial audit record survives interruption. On restart verify interrupted actions manually. MQTT correlation removes pending IDs after a response or timeout. Older or equal device timestamps are flagged as backfill and excluded from live state. Missing timestamps use receipt time. SQLite stores the latest fleet snapshot, 40 load samples and audit records. Large deployments should partition state, paginate the API, add audit retention, individual authenticated roles and distributed meter locks.

The detector checks voltage per expected phase, GRID/DG source, register rollback, jumps over SPIKE_KWH (default 10 per sample), serial changes, invalid numeric data and three unchanged intervals at positive power. Thresholds require calibration to device resolution and polling interval. NO_RESPONSE includes exhausted invalid or missing replies. The forecast fits least squares to the last 3–12 fleet snapshots and extrapolates one step. This is an unvalidated statistical estimate. Changes in reachability, partial reads and uneven sampling affect it. It never issues commands.

## Reproduce benchmarks
Run `node --test` with port 49178 free. The test uses a separate in-memory demo database. In PowerShell use `$env:PROOF=1; node --test` to regenerate demo-1000.json and demo-2000.json. Each is a single synthetic run. wallMs includes HTTP request through parsed response. ms covers worker execution including pacing and backoff. msgSec counts batch attempts per execution second. metersSec counts confirmed meters per execution second. Percentiles use correlated batch replies from send to response. Fault counts overlap. Every 137th meter is intentionally silent and some first requests fail. Demo speed does not predict AWS performance. For submission repeat on the real simulator and export Benchmarks and audit after redaction.

## Packaging
Optional Linux Docker demo with host networking and ephemeral data (untested)

    docker build -t pulsegrid .
    docker run --rm --network host pulsegrid

For GitHub, review tracked files, create an empty repository, set its origin, push main and record `git rev-parse HEAD`. The ZIP excludes credentials, SQLite and dependencies. Verify the submission window in the portal, capture a 2–4 minute video and use real cloud evidence for judging.

## Configured Windows workstation
StartCloud.cmd starts the read-only cloud dashboard on http://127.0.0.1:4181 after npm ci. Start.cmd remains the demo on port 4180. The Windows launcher expects %LOCALAPPDATA%\PulseGrid to contain cloud.json (site and client), the certificate and CA named above and current-user Windows DPAPI files access.dpapi and private.dpapi. These are machine-specific and excluded from the archive. Never commit or share this profile folder. The launcher uses one worker, one request per second and 50 meters per batch. MQTT online indicates broker subscription success only. Device inventory must be loaded separately after provisioning. No control commands are enabled in reader mode.

## Local monitoring on the configured laptop

Windows Task Scheduler runs PulseGrid Wave City every 10 minutes as the signed-in user. The task points at monitor.js in the installed project folder. Keep the folder in place. The ZIP contains source only and does not install or transfer this task. Run StartMonitorLogin.cmd if the separate Chrome profile needs authentication. Close that separate window after signing in if it stays open. MonitorStatus.cmd shows the last check and scheduled time. No access keys or browser data belong in Git. Monitor state, profile, inventory and first-fleet-result.json live under %LOCALAPPDATA%\PulseGrid.

The monitor requires the deployment ID and site to match. It checks the authorized Naineet portal for a complete inventory with visible gateway endpoints, slave IDs and supported meter types. Unknown schemas block the read and trigger a popup. It uses reader mode on port 4181. A successful probe is required before a bulk read. Full or partial fleet results trigger a Windows popup and end monitoring. Review failures in the audit before deciding whether to retry. No relay commands are sent. To pause, disable PulseGrid Wave City in Windows Task Scheduler.

## Local security boundary
Use this console on a trusted single-user computer. It binds to IPv4 loopback and checks browser origins. Roles are process-wide. Local programs can still call the API. Keep it off public interfaces and do not use port forwarding. The dashboard uses a per-response script nonce. Commands require a UUID and retries must keep the original operation, ordered target list and parameters. Only documented meter fields are retained from new replies. Protect the downloaded certificate ZIP and the SQLite files separately from Git.
