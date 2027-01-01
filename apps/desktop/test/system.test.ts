/** #22: what differs between a Mac, Windows and Linux for the app itself. */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LinuxAutostart,
  autostartEntry,
  autostartFile,
  linkIn,
  lockNotice,
  nodeIn,
  workFolder,
} from '../src/system';

describe('the places of the app', () => {
  it('keeps the work where it was on a Mac, and the same on Linux', () => {
    expect(workFolder('darwin', {}, '/Users/ada')).toBe('/Users/ada/.local/share/agentycs');
    expect(workFolder('linux', {}, '/home/ada')).toBe('/home/ada/.local/share/agentycs');
  });
  it('keeps it in the local folder for applications on Windows', () => {
    const home = 'C:\\Users\\Ada Lovelace';
    expect(workFolder('win32', { LOCALAPPDATA: `${home}\\AppData\\Local` }, home)).toBe(
      `${home}\\AppData\\Local\\agentycs`,
    );
    expect(workFolder('win32', {}, home)).toBe(`${home}\\AppData\\Local\\agentycs`);
  });
  it('knows the name of its own Node', () => {
    expect(nodeIn('/opt/Agentycs/resources/run', 'linux')).toBe(
      '/opt/Agentycs/resources/run/node/bin/node',
    );
    expect(nodeIn('C:\\Agentycs\\resources\\run', 'win32')).toBe(
      'C:\\Agentycs\\resources\\run\\node\\bin\\node.exe',
    );
  });
});

describe('a link that starts the app', () => {
  it('is the word that Windows and Linux start it with, and never the program itself', () => {
    expect(linkIn(['/opt/Agentycs/agentycs', 'agentycs://signed-in#abc'], 'agentycs://')).toBe(
      'agentycs://signed-in#abc',
    );
    expect(linkIn(['agentycs://x', '--flag'], 'agentycs://')).toBeUndefined();
    expect(linkIn(['C:\\Agentycs\\Agentycs.exe'], 'agentycs://')).toBeUndefined();
  });
});

describe('starting with the session on Linux', () => {
  it('is a file in the person’s own settings', () => {
    expect(autostartFile({}, '/home/ada')).toBe('/home/ada/.config/autostart/agentycs.desktop');
    expect(autostartFile({ XDG_CONFIG_HOME: '/x' }, '/home/ada')).toBe(
      '/x/autostart/agentycs.desktop',
    );
  });
  it('names the program so that nothing in its path is taken for anything else', () => {
    expect(autostartEntry('/home/ada/My Apps/Agentycs 100%.AppImage')).toContain(
      'Exec="/home/ada/My Apps/Agentycs 100%%.AppImage"\n',
    );
    expect(autostartEntry('/x/a"b$c`d\\e')).toContain('Exec="/x/a\\"b\\$c\\`d\\\\e"\n');
  });
  it('is turned on and off, and says what is there', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'ycs-autostart-')), 'autostart', 'a.desktop');
    const auto = new LinuxAutostart(file, '/opt/Agentycs/agentycs');
    expect(auto.on).toBe(false);
    expect(auto.set(true)).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(autostartEntry('/opt/Agentycs/agentycs'));
    expect(auto.set(false)).toBe(false);
    expect(auto.set(false)).toBe(false);
  });
});

describe('a computer that cannot lock a program in', () => {
  it('is told what does not work for that reason, and that nothing runs unlocked', () => {
    expect(lockNotice(true, 'linux', 'how')).toBeNull();
    expect(lockNotice(true, 'win32', 'how')).toBeNull();
    const linux = lockNotice(false, 'linux', 'sudo apt-get install bubblewrap socat')!;
    expect(linux.text).toMatch(/Gemini and Grok do not answer here/);
    expect(linux.text).toMatch(/Nothing runs unlocked/);
    expect(linux.text).toMatch(/bubblewrap socat$/);
    const windows = lockNotice(false, 'win32', 'ignored')!;
    expect(windows.text).toMatch(/^Windows has no way/);
    expect(windows.text).not.toMatch(/ignored/);
  });
});
