import type {CrashReport} from './AthomApi';

/**
 * The apps-api returns three kinds of entries from the same crash endpoint;
 * only the opening line of `stack` tells them apart.
 */
export type CrashKind = 'diagnostic_report' | 'unhandled_rejection' | 'crash';

const DIAGNOSTIC_HEADER = 'Note: this log has been manually submitted by a user.';
const UNHANDLED_HEADER = 'Note: this e-mail is sent because an unhandledRejection occurred in your app.';

// Reports indent these headers; the dashed form is accepted as well.
const LOG_ID = /^[ \t]*Log ID:[ \t]*(\S+)/m;
const MESSAGE_HEADER = /^[ \t]*User Message:[ \t]*$/;
const STDOUT_HEADER = /^[ \t]*(?:stdout:|---- stdout ----)[ \t]*$/;
const STDERR_HEADER = /^[ \t]*(?:stderr:|---- stderr ----)[ \t]*$/;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function classify(stack: string): CrashKind {
  const start = stack.trimStart();
  if (start.startsWith(DIAGNOSTIC_HEADER)) return 'diagnostic_report';
  if (start.startsWith(UNHANDLED_HEADER)) return 'unhandled_rejection';
  return 'crash';
}

export interface DiagnosticReport {
  logId: string | null;
  userMessage: string;
  stdout: string;
  stderr: string;
}

/** Splits a manually submitted log into its parts; null when `stack` is not one. */
export function parseDiagnosticReport(stack: string): DiagnosticReport | null {
  if (classify(stack) !== 'diagnostic_report') return null;

  const lines = stack.split(/\r?\n/);
  // Last match: a user can paste an earlier report, headers and all, into the message.
  const sectionAt = (header: RegExp) => lines.reduce(
      (found, line, i) => header.test(line) && lines[i - 1]?.trim() === '' ? i : found, -1);
  const stderrAt = sectionAt(STDERR_HEADER);
  const stdoutAt = sectionAt(STDOUT_HEADER);
  const end = (...at: number[]) => Math.min(...at.filter((i) => i >= 0), lines.length);

  const messageAt = lines.findIndex((line) => MESSAGE_HEADER.test(line));
  // Only look above the message, so an id the user typed never wins over the report's own.
  const preamble = lines.slice(0, end(messageAt, stdoutAt, stderrAt)).join('\n');

  const section = (from: number, to: number) => {
    if (from < 0) return '';
    const text = dedent(lines.slice(from + 1, to));
    return text === 'n/a' ? '' : text;
  };

  return {
    logId: LOG_ID.exec(preamble)?.[1] ?? null,
    userMessage: section(messageAt, end(stdoutAt, stderrAt)),
    stdout: section(stdoutAt, end(stderrAt > stdoutAt ? stderrAt : -1)),
    stderr: section(stderrAt, lines.length),
  };
}

/** Removes the indentation the report puts around a section, only if every line has it. */
function dedent(lines: string[]): string {
  const filled = lines.filter((line) => line.trim() !== '');
  if (filled.length === 0) return '';
  const indent = /^[ \t]*/.exec(filled[0])![0];
  const uniform = filled.every((line) => line.startsWith(indent));
  if (!uniform) return lines.join('\n').trim();
  return lines.map((line) => line.slice(indent.length)).join('\n').replace(/^\s*\n/, '').trimEnd();
}

export function diagnosticReports(crashes: BuildCrash[]): Array<BuildCrash & {report: DiagnosticReport}> {
  return crashes
      .flatMap((crash) => {
        const report = parseDiagnosticReport(crash.stack);
        return report ? [{...crash, report}] : [];
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The error itself, without the header Homey puts in front of unhandled rejections. */
export function errorText(stack: string): string {
  const text = classify(stack) === 'unhandled_rejection'
      ? stack.slice(stack.indexOf('Stack trace attached below:') + 'Stack trace attached below:'.length)
      : stack;
  return text.trim();
}

/** The first frame that points into the app's own code, e.g. "drivers/remote/device.js:95:22". */
export function appFrame(stack: string): string | null {
  for (const line of errorText(stack).split('\n')) {
    const match = /^\s*at (?:.*\()?(\/[^()\s]+:\d+:\d+)\)?\s*$/.exec(line);
    if (!match) continue;
    const path = match[1];
    if (path.includes('/node_modules/') || path.startsWith('/opt/')) continue;
    // Builds differ in whether the app lives under /app or at the root.
    return path.replace(/^\/app\//, '').replace(/^\//, '');
  }
  return null;
}

export interface CrashGroup {
  kind: Exclude<CrashKind, 'diagnostic_report'>;
  message: string;
  location: string | null;
  count: number;
  entries: number;
  builds: number[];
  homeyVersions: string[];
  firstSeen: string;
  lastSeen: string;
  stack: string;
}

export interface BuildCrash extends CrashReport {
  buildId: number;
  version?: string;
}

/**
 * Groups crashes that are the same error at the same place. Homey groups by
 * exact stack, so an error that mentions a device id gets a group per device.
 */
export function groupCrashes(crashes: BuildCrash[]): CrashGroup[] {
  const groups = new Map<string, CrashGroup>();

  for (const crash of crashes) {
    const kind = classify(crash.stack);
    if (kind === 'diagnostic_report') continue;

    const text = errorText(crash.stack);
    const message = (text.split('\n')[0] ?? '').trim();
    const location = appFrame(crash.stack);
    const key = `${kind}\u0000${message.replace(UUID, '<id>')}\u0000${location ?? text.replace(UUID, '<id>')}`;

    const group = groups.get(key);
    if (!group) {
      groups.set(key, {
        kind,
        message: message.replace(UUID, '<id>'),
        location,
        count: crash.count,
        entries: 1,
        builds: [crash.buildId],
        homeyVersions: crash.homeyVersion ? [crash.homeyVersion] : [],
        firstSeen: crash.createdAt,
        lastSeen: crash.updatedAt,
        stack: text,
      });
      continue;
    }

    group.count += crash.count;
    group.entries += 1;
    if (!group.builds.includes(crash.buildId)) group.builds.push(crash.buildId);
    if (crash.homeyVersion && !group.homeyVersions.includes(crash.homeyVersion)) group.homeyVersions.push(crash.homeyVersion);
    if (crash.createdAt < group.firstSeen) group.firstSeen = crash.createdAt;
    if (crash.updatedAt > group.lastSeen) {
      group.lastSeen = crash.updatedAt;
      group.stack = text;
    }
  }

  return Array.from(groups.values()).sort((a, b) => b.count - a.count);
}
