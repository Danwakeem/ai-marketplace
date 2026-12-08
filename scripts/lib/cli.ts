import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Node gives a module its real path but leaves argv[1] as typed, so both sides are resolved.
export function isMain(moduleUrl: string): boolean {
  return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(moduleUrl));
}
