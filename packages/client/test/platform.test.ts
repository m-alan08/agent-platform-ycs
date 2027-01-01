/** Windows and Linux: finding and starting an AI's program, with the platform given. */
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  findOnPath,
  mergePaths,
  namesOf,
  shimTarget,
  startable,
  startableOrAsIs,
  treeKill,
} from '../src/runtime/platform';
import { superviseTree } from '../src/runtime/process-tree';
import { shellPath } from '../src/connect';
import { canLockIn, howToLock } from '../src/runtime/sandbox';
import { lockedIn } from '../src/runtime/locked-program';
import { runLocked } from '../src/runtime/code-tool';

/** What npm writes beside a program that it installs on Windows (cmd-shim). */
const npmShim = (to: string) =>
  [
    '@ECHO off',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
    '',
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ') ELSE (',
    '  SET "_prog=node"',
    '  SET PATHEXT=%PATHEXT:;.JS;=;%',
    ')',
    '',
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${to}" %*`,
    '',
  ].join('\r\n');

const NPM = 'C:\\Users\\Ada Lovelace\\AppData\\Roaming\\npm';
const PATH = `C:\\Windows\\system32;${NPM};C:\\Tools`;
const files = (all: Record<string, string>) => ({
  platform: 'win32' as const,
  pathext: '.COM;.EXE;.BAT;.CMD;.VBS;.JS',
  there: (f: string) => f.toLowerCase() in all,
  read: (f: string) => all[f.toLowerCase()]!,
  node: 'C:\\app\\run\\node\\node.exe',
});

describe('a PATH', () => {
  it('is put together with the sign of its platform, each folder once', () => {
    expect(mergePaths(['/a:/b', null, '/b:/c::'], 'linux')).toBe('/a:/b:/c');
    expect(mergePaths(['/a:/b', '/A'], 'darwin')).toBe('/a:/b:/A');
    // A ":" is part of every folder there.
    expect(mergePaths(['C:\\Tools;C:\\Windows', 'c:\\tools;D:\\x'], 'win32')).toBe(
      'C:\\Tools;C:\\Windows;D:\\x',
    );
  });
  it('is not asked of a shell on Windows', async () => {
    expect(await shellPath('C:\\never\\started.exe', 'win32')).toBeNull();
  });
});

describe('the file of a program', () => {
  it('has the name itself on macOS and Linux', () => {
    expect(namesOf('claude', 'linux')).toEqual(['claude']);
    expect(namesOf('claude', 'darwin', '.EXE')).toEqual(['claude']);
    const there = (f: string) => f === '/opt/bin/claude';
    expect(findOnPath('claude', '/usr/bin:/opt/bin', { platform: 'linux', there })).toBe(
      '/opt/bin/claude',
    );
    expect(findOnPath('/opt/bin/claude', '', { platform: 'linux', there })).toBe('/opt/bin/claude');
    expect(findOnPath('codex', '/usr/bin:/opt/bin', { platform: 'linux', there })).toBeNull();
  });
  it('has an ending on Windows, the program before npm’s small file', () => {
    expect(namesOf('claude', 'win32', '.COM;.EXE;.BAT;.CMD;.JS')).toEqual([
      'claude.exe',
      'claude.com',
      'claude.cmd',
      'claude.bat',
      'claude.js',
    ]);
    expect(namesOf('claude.CMD', 'win32', '.EXE;.CMD')).toEqual(['claude.CMD']);
    // Nothing said: what Windows itself would take.
    expect(namesOf('codex', 'win32', '')).toEqual([
      'codex.exe',
      'codex.com',
      'codex.cmd',
      'codex.bat',
    ]);
  });
  it('is found in the folders of a Windows PATH, never the shell script without an ending', () => {
    const o = files({
      [`${NPM}\\claude`.toLowerCase()]: '#!/bin/sh',
      [`${NPM}\\claude.cmd`.toLowerCase()]: '',
      'c:\\tools\\claude.exe': '',
      'c:\\tools\\codex.exe': '',
    });
    expect(findOnPath('claude', PATH, o)).toBe(`${NPM}\\claude.cmd`);
    expect(findOnPath('codex', PATH, o)).toBe('C:\\Tools\\codex.exe');
    expect(findOnPath('C:\\Tools\\claude', PATH, o)).toBe('C:\\Tools\\claude.exe');
    expect(findOnPath('gemini', PATH, o)).toBeNull();
  });
});

describe('npm’s small file on Windows', () => {
  const cmd = `${NPM}\\claude.cmd`;
  it('leads to a script for Node, or to a program', () => {
    expect(shimTarget(cmd, npmShim('node_modules\\@anthropic-ai\\claude-code\\cli.js'))).toEqual({
      node: true,
      target: `${NPM}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`,
    });
    expect(shimTarget(cmd, npmShim('node_modules\\@openai\\codex\\bin\\codex.exe'))).toEqual({
      node: false,
      target: `${NPM}\\node_modules\\@openai\\codex\\bin\\codex.exe`,
    });
    // The older form of the same file.
    expect(shimTarget(cmd, '@"%~dp0\\node_modules\\x\\cli.mjs" %*\r\n')?.target).toBe(
      `${NPM}\\node_modules\\x\\cli.mjs`,
    );
  });
  it('is nothing else', () => {
    expect(shimTarget(cmd, '@echo off\r\ncall something %*\r\n')).toBeNull();
    expect(shimTarget(cmd, npmShim('node_modules\\x\\run.ps1'))).toBeNull();
    expect(shimTarget(cmd, '')).toBeNull();
  });
});

describe('starting a program', () => {
  const said = ['-p', 'say "%PATH%" & calc.exe'];
  it('is as it was on macOS and Linux', () => {
    for (const platform of ['darwin', 'linux'] as const)
      expect(startable('claude', said, { platform })).toEqual({ bin: 'claude', args: said });
  });
  it('is Node with the script where npm installed it on Windows, and no shell in between', () => {
    const o = files({
      [`${NPM}\\claude.cmd`.toLowerCase()]: npmShim(
        'node_modules\\@anthropic-ai\\claude-code\\cli.js',
      ),
    });
    expect(startable('claude', said, { ...o, path: PATH })).toEqual({
      bin: o.node,
      args: [`${NPM}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`, ...said],
    });
  });
  it('is the program itself where there is one', () => {
    const o = files({ 'c:\\tools\\codex.exe': '' });
    expect(startable('codex', ['exec'], { ...o, path: PATH })).toEqual({
      bin: 'C:\\Tools\\codex.exe',
      args: ['exec'],
    });
  });
  it('never hands Windows a name alone, which it would look for in the working copy first', () => {
    const o = files({ 'c:\\tools\\codex.exe': '' });
    // Not in any folder of PATH: it fails here, whatever of that name lies in the folder it is
    // started in.
    let thrown: (Error & { code?: string }) | undefined;
    try {
      startable('grok', ['-p', 'hi'], { ...o, path: PATH });
    } catch (e) {
      thrown = e as Error & { code?: string };
    }
    expect(thrown).toMatchObject({ code: 'ENOENT', message: 'grok is not in any folder of PATH.' });
    expect(() => startable('grok', [], { ...o, path: '' })).toThrow(/not in any folder of PATH/);
    // Where starting says it: the full path of a program that is not there, never the name.
    const asIs = startableOrAsIs('grok', ['-p'], { ...o, path: PATH });
    expect(asIs.args).toEqual(['-p']);
    expect(asIs.bin).toMatch(/^[A-Za-z]:\\.*\\grok\.exe$/);
    expect(o.there(asIs.bin)).toBe(false);
    expect(startableOrAsIs('grok', [], { ...o, path: '' }).bin).toBe('C:\\grok.exe');
    // A path that was given is started as it is.
    expect(startable('C:\\Else\\grok.exe', [], { ...o, path: PATH })).toEqual({
      bin: 'C:\\Else\\grok.exe',
      args: [],
    });
    // macOS and Linux look in PATH only, and are as they were.
    for (const platform of ['darwin', 'linux'] as const) {
      expect(startable('grok', [], { platform, path: '' })).toEqual({ bin: 'grok', args: [] });
      expect(startableOrAsIs('grok', [], { platform, path: '' })).toEqual({
        bin: 'grok',
        args: [],
      });
    }
  });
  it('refuses a command file that is not npm’s, rather than give what people wrote to cmd.exe', () => {
    const o = files({ 'c:\\tools\\claude.cmd': '@echo off\r\nclaude-real %*\r\n' });
    expect(() => startable('claude', said, { ...o, path: PATH })).toThrow(
      /cannot be started safely/,
    );
    // Where starting says it: Windows refuses such a file without a shell.
    // Not as the name alone: a program of that name in the working copy would be started.
    expect(startableOrAsIs('claude', said, { ...o, path: PATH })).toEqual({
      bin: 'C:\\Tools\\claude.exe',
      args: said,
    });
  });
});

describe('ending a program with all that it started', () => {
  it('is Windows’ own tool there, since a group cannot be signalled', () => {
    expect(treeKill(4242)).toEqual({ bin: 'taskkill', args: ['/pid', '4242', '/T', '/F'] });
  });
  it('signals nothing to a group on Windows, and nothing once the program has ended', () => {
    const child = Object.assign(new EventEmitter(), { pid: undefined, kill: () => true });
    const tree = superviseTree(child as unknown as ChildProcess, 10, 'win32');
    // Without a number there is nothing to end, and nothing is thrown.
    expect(() => tree.stop()).not.toThrow();
    child.emit('exit', 0);
    expect(() => tree.stop()).not.toThrow();
  });
});

describe('locking a program in', () => {
  it('is not there on Windows, and says so instead of running unlocked', async () => {
    expect(await canLockIn('win32')).toBe(false);
    const lock = { program: '/bin/sh', read: [], write: [], keep: [], hide: [] };
    expect(lockedIn([], lock, process.cwd(), 'win32')).toBeNull();
    expect(howToLock('win32', false)).toMatch(/no way to lock it in/);
    const ran = await runLocked(
      'echo unlocked',
      { lock: { read: [], write: [], keep: [] }, cwd: process.cwd(), root: process.cwd() },
      { platform: 'win32' },
    );
    expect(ran).toEqual({ code: null, output: 'This computer cannot lock code in.' });
  });
  it('is bubblewrap on Linux, and asked for by name where it is missing', () => {
    const lock = { program: '/bin/sh', read: [], write: [], keep: [], hide: [] };
    expect(lockedIn(['-c', 'true'], lock, process.cwd(), 'linux')?.bin).toBe('bwrap');
    expect(howToLock('linux', false)).toMatch(/bubblewrap socat/);
  });
});
