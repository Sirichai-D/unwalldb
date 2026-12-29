import * as fs from 'node:fs';
import * as path from 'node:path';

const MAX_BYTES = 10 * 1024 * 1024;

/** Logs errors nothing else caught, and keeps the app running. */
export function installProcessGuards(logFile: string, target: NodeJS.EventEmitter = process): void {
  for (const event of ['uncaughtException', 'unhandledRejection']) {
    target.on(event, (reason: any) => {
      const line = `${new Date().toISOString()} ${event}: ${reason?.stack ?? String(reason)}\n`;
      try {
        fs.mkdirSync(path.dirname(logFile), { recursive: true });
        if (fs.existsSync(logFile) && fs.statSync(logFile).size > MAX_BYTES) fs.renameSync(logFile, `${logFile}.1`);
        fs.appendFileSync(logFile, line, 'utf8');
      } catch {
        // the console only as a last resort: writing to a broken pipe raises another uncaught error
        try {
          console.error(line);
        } catch {}
      }
    });
  }
}
