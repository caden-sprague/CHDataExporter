import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export type PickKind = 'dir' | 'file' | 'save';

/** Opens the OS native picker; resolves the chosen path, or null if cancelled. */
export async function pickPath(kind: PickKind, title = 'chsync'): Promise<string | null> {
  const prompt = title.slice(0, 120);

  switch (process.platform) {
    case 'darwin': {
      const verb = kind === 'dir' ? 'choose folder' : kind === 'save' ? 'choose file name' : 'choose file';
      try {
        const { stdout } = await run('osascript', ['-e', `POSIX path of (${verb} with prompt "${prompt}")`]);
        return normalize(stdout);
      } catch (err) {
        return cancelled(err) ? null : rethrow(err);
      }
    }

    case 'win32': {
      const script = buildPowerShellDialog(kind, prompt);
      const encoded = Buffer.from(script, 'utf16le').toString('base64');
      try {
        const { stdout } = await run('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-STA',
          '-EncodedCommand',
          encoded,
        ]);
        return normalize(stdout);
      } catch (err) {
        return rethrow(err);
      }
    }

    default: {
      // Linux & friends: zenity, then kdialog.
      for (const tool of ['zenity', 'kdialog']) {
        try {
          await run('which', [tool]);
        } catch {
          continue;
        }
        const args = buildLinuxArgs(tool, kind, prompt);
        try {
          const { stdout } = await run(tool, args);
          return normalize(stdout);
        } catch (err) {
          if (cancelled(err)) return null;
          continue; // tool misbehaved; try the next one
        }
      }
      throw new Error('no folder picker found (install zenity or kdialog)');
    }
  }
}

function normalize(stdout: string): string | null {
  const path = stdout.trim();
  return path === '' ? null : path;
}

function cancelled(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: unknown }).code === 1;
}

function rethrow(err: unknown): never {
  const e = err as { message?: string; stderr?: string };
  throw new Error(e.stderr?.trim() || e.message || 'picker failed');
}

/** AppleScript fragments; exported for tests. */
export function buildAppleScript(kind: PickKind, prompt: string): string {
  const verb = kind === 'dir' ? 'choose folder' : kind === 'save' ? 'choose file name' : 'choose file';
  return `POSIX path of (${verb} with prompt "${prompt.replaceAll('"', String.raw`\"`)}")`;
}

/** PowerShell dialog script; exported for tests. Returns '' when the user cancels. */
export function buildPowerShellDialog(kind: PickKind, prompt: string): string {
  const t = prompt.replaceAll("'", "''");
  if (kind === 'dir') {
    return [
      `Add-Type -AssemblyName System.Windows.Forms | Out-Null`,
      `$d = New-Object System.Windows.Forms.FolderBrowserDialog`,
      `$d.Description = '${t}'`,
      `if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }`,
    ].join('; ');
  }
  const cls = kind === 'save' ? 'SaveFileDialog' : 'OpenFileDialog';
  return [
    `Add-Type -AssemblyName System.Windows.Forms | Out-Null`,
    `$d = New-Object System.Windows.Forms.${cls}`,
    `$d.Title = '${t}'`,
    `if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.FileName }`,
  ].join('; ');
}

/** zenity/kdialog arguments; exported for tests. */
export function buildLinuxArgs(tool: string, kind: PickKind, title: string): string[] {
  if (tool === 'kdialog') {
    const base = ['--title', title];
    if (kind === 'dir') return [...base, '--getexistingdirectory', '.'];
    if (kind === 'save') return [...base, '--getsavefilename', '.', '*.json'];
    return [...base, '--getopenfilename', '.', '*.json'];
  }
  // zenity
  const base = ['--title', title, '--file-selection'];
  if (kind === 'dir') return [...base, '--directory'];
  const jsonFilter = ['--file-filter', 'JSON manifest | *.json'];
  if (kind === 'save') return [...base, '--save', '--confirm-overwrite', ...jsonFilter];
  return [...base, ...jsonFilter];
}
