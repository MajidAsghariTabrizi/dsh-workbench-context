// Guard for a test helper that reuses a caller-supplied DSH_HOME and clears session state before
// booting: a real home (~/.dsh) holds sessions, credentials and profiles that must never be touched.
// scripts/e2e-mock.mjs calls homeProblems() before its first destructive step and refuses on any hit.
import { existsSync } from 'node:fs';
import { homedir as osHomedir } from 'node:os';
import { join, resolve } from 'node:path';

const REAL_HOME_SUBDIRS = ['.dsh', '.deepseek', '.deepseek-harness', '.config/dsh', 'AppData/Roaming/dsh'];

export function homeProblems(dshHome, { homedir = osHomedir() } = {}) {
  const abs = resolve(dshHome);
  if (!existsSync(abs)) return ['does not exist'];
  const problems = [];
  if (abs === resolve(homedir)) problems.push('is the operating-system home directory');
  for (const rel of REAL_HOME_SUBDIRS) if (abs === resolve(homedir, rel)) problems.push('is a real DSH home (' + abs + ')');
  if (existsSync(join(abs, '.credentials.yaml'))) problems.push('holds a .credentials.yaml, which only a signed-in real home has');
  if (existsSync(join(abs, 'profiles', 'web', 'package.json'))) problems.push('holds the desktop/web profile of a real installation');
  return problems;
}

// Session state is moved aside, never deleted: an isolated home may still hold evidence someone wants.
export function timestamp() { return new Date().toISOString().replace(/[:.]/g, '-'); }
