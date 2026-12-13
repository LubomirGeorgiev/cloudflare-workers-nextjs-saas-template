import { ADMIN_API_BASE_PATH, ADMIN_API_HEARTBEATS_SEGMENT } from "@/constants";

// The file that holds the `Authorization: Bearer <key>` line, so the key is not in the command.
export const HEARTBEAT_AUTH_HEADER_FILE = "/etc/alerts/auth.header";
const DURATION_UNITS = [
  { seconds: 86_400, label: "d" },
  { seconds: 3_600, label: "h" },
  { seconds: 60, label: "min" },
  { seconds: 1, label: "s" },
] as const;
// "1 d 2 h" is enough to read a schedule. Smaller units then add only noise.
const DURATION_MAX_PARTS = 2;

/** The URL of the ping route of one check (`adminPingHeartbeat`). */
export function buildHeartbeatPingUrl({ origin, name }: { origin: string; name: string }): string {
  return `${origin}${ADMIN_API_BASE_PATH}/${ADMIN_API_HEARTBEATS_SEGMENT}/${name}`;
}

/** The success ping for a cron line. `-f` fails on a 4xx or 5xx, and `--retry` retries a 5xx. */
export function buildHeartbeatPingCommand({ origin, name }: { origin: string; name: string }): string {
  return `curl -fsS -m 10 --retry 3 -X POST -H @${HEARTBEAT_AUTH_HEADER_FILE} ${buildHeartbeatPingUrl({ origin, name })}`;
}

/** The ping that reports a failed run, with the exit code of the job. */
export function buildHeartbeatFailCommand({ origin, name }: { origin: string; name: string }): string {
  return `curl -fsS -m 10 --retry 3 -X POST -H @${HEARTBEAT_AUTH_HEADER_FILE} -H 'content-type: application/json' ` +
    `-d '{"status":"fail","exitCode":1}' ${buildHeartbeatPingUrl({ origin, name })}`;
}

/** A short form of a number of seconds, such as "1 h 30 min". */
export function formatDurationSeconds(totalSeconds: number): string {
  const parts: string[] = [];
  let remaining = Math.max(0, Math.floor(totalSeconds));

  for (const unit of DURATION_UNITS) {
    if (parts.length === DURATION_MAX_PARTS) {
      break;
    }

    const value = Math.floor(remaining / unit.seconds);

    if (value > 0) {
      parts.push(`${value} ${unit.label}`);
      remaining -= value * unit.seconds;
    }
  }

  return parts.length > 0 ? parts.join(" ") : "0 s";
}
