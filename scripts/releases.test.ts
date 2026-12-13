import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { releases } from './releases';

test('source inspection, extraction and verified backup leave local edits, refs and state untouched', () => {
  const directory = join(import.meta.dir,'..','.run');
  mkdirSync(directory,{recursive:true});
  const root = mkdtempSync(join(directory,'release-test-'));
  const git = (...args:string[]) => execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid',
    '-c','commit.gpgsign=false','-c','tag.gpgsign=false',...args],{cwd:root,encoding:'utf8'}).trim();
  try {
    git('init','-q','-b','main');
    const file = 'packages/db/migrations/0001_test.sql';
    mkdirSync(join(root,'packages/db/migrations'),{recursive:true});
    writeFileSync(join(root,file),'original');
    git('add',file);
    git('commit','-qm','first');
    git('tag','-a','v0.1.0','-m','baseline');
    writeFileSync(join(root,file),'new');
    git('commit','-qam','second');
    git('tag','-a','v0.10.0','-m','later');
    git('tag','v0.11.0');
    writeFileSync(join(root,file),'unsaved');
    writeFileSync(join(root,'.env'),'fixture');
    const head = git('rev-parse','HEAD');
    expect(releases(root,[]).split('\n').map(line => line.split(' ')[0])).toEqual(['v0.10.0','v0.1.0']);
    expect(releases(root,['list'])).toContain('0001_test.sql  baseline');
    expect(releases(root,['diff','v0.1.0','v0.10.0'])).toContain('0001_test.sql');
    for (const bad of ['HEAD','../','--all','v0.11.0','v9.0.0']) {
      expect(() => releases(root,['open',bad],root)).toThrow();
    }
    const first = releases(root,['open','v0.1.0'],root);
    expect(releases(root,['open','v0.1.0'],root)).not.toBe(first);
    expect(readFileSync(join(first,file),'utf8')).toEqual('original');
    expect(existsSync(join(first,'.env'))).toBe(false);
    expect(existsSync(join(first,'.git'))).toBe(false);
    const backup = releases(root,['backup','v0.1.0']);
    expect(git('bundle','list-heads',backup)).toBe(git('rev-parse','v0.1.0')+' refs/tags/v0.1.0');
    const recovered = join(root,'recovered');
    git('init','-q',recovered);
    git('-C',recovered,'fetch','--quiet',backup,'refs/tags/v0.1.0:refs/tags/v0.1.0');
    expect(git('-C',recovered,'show','v0.1.0:'+file)).toBe('original');
    expect(git('rev-parse','HEAD')).toBe(head);
    expect(git('branch','--show-current')).toBe('main');
    expect(readFileSync(join(root,file),'utf8')).toBe('unsaved');
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
});

test('a failed launch includes the operation and preserves the underlying error', () => {
  try {
    releases(join(import.meta.dir,crypto.randomUUID()),['list']);
    throw new Error('Missing directory unexpectedly worked');
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('git for-each-ref failed');
    expect((error as Error).cause).toMatchObject({code:'ENOENT'});
  }
});
