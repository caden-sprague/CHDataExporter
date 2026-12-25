import { describe, expect, it } from 'vitest';
import { buildAppleScript, buildLinuxArgs, buildPowerShellDialog } from '../src/web/picker.ts';

describe('picker command builders', () => {
  it('appleScript picks the right verb per kind and escapes nothing weirdly', () => {
    expect(buildAppleScript('dir', 'Pick folder')).toContain('choose folder');
    expect(buildAppleScript('file', 'Pick file')).toContain('choose file with prompt');
    expect(buildAppleScript('save', 'Save as')).toContain('choose file name');
    expect(buildAppleScript('dir', 'with "quotes"')).toContain('\\"quotes\\"');
  });

  it('powerShell uses the right dialog class', () => {
    expect(buildPowerShellDialog('dir', 'x')).toContain('FolderBrowserDialog');
    expect(buildPowerShellDialog('file', 'x')).toContain('OpenFileDialog');
    expect(buildPowerShellDialog('save', 'x')).toContain('SaveFileDialog');
    // quotes doubled for single-quoted PS strings
    expect(buildPowerShellDialog('dir', "it's here")).toContain("it''s here");
  });

  it('linux args per tool and kind', () => {
    expect(buildLinuxArgs('zenity', 'dir', 't')).toEqual(
      expect.arrayContaining(['--directory', '--title', 't']),
    );
    expect(buildLinuxArgs('zenity', 'save', 't')).toEqual(
      expect.arrayContaining(['--save', '--confirm-overwrite']),
    );
    expect(buildLinuxArgs('kdialog', 'dir', 't')).toEqual(
      expect.arrayContaining(['--getexistingdirectory']),
    );
    expect(buildLinuxArgs('kdialog', 'file', 't')).toEqual(
      expect.arrayContaining(['--getopenfilename', '*.json']),
    );
  });
});
