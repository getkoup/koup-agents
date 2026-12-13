// Only inspect committed source. Never switch branches, install, seed, or start a service.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const version = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const usage = 'Use bun run releases [list | open VERSION | backup VERSION | diff VERSION VERSION]';

function command(cwd: string, program: 'git' | 'tar', args: string[], input?: Buffer) {
  const run = spawnSync(program, args, {cwd, input, maxBuffer:128*1024*1024});
  if (run.error || run.status !== 0) {
    const context = program === 'tar' ? 'Extracting source in ' + cwd : 'git ' + args[0];
    const reason = run.error?.message ?? run.stderr?.toString().trim() ?? '';
    const exit = run.signal ? 'signal ' + run.signal : 'exit ' + run.status;
    throw new Error(context + ' failed (' + exit + ') ' + reason.slice(0,500), {cause:run.error});
  }
  return run.stdout;
}

export function releases(root: string, args: string[], scratch = tmpdir()): string {
  function git(...argv: string[]) {
    return command(root, 'git', argv).toString().trimEnd();
  }
  const [action = 'list', tag, other] = args;
  const tags = git('for-each-ref', '--sort=-v:refname', '--format=%(refname:strip=2) %(objecttype)', 'refs/tags')
    .split('\n').filter(line => line.endsWith(' tag')).map(line => line.split(' ')[0]!).filter(name => version.test(name));
  function resolveVersion(name?: string) {
    if (!name || !tags.includes(name)) throw new Error('Choose an annotated version from bun run releases.');
    return git('rev-parse', '--verify', 'refs/tags/' + name + '^{commit}');
  }
  if (action === 'list' && args.length <= 1) {
    if (!tags.length) return 'No local releases yet.';
    return tags.map(name => {
      const sha = resolveVersion(name);
      const schema = git('ls-tree','--name-only',sha + ':packages/db/migrations').split('\n')
        .filter(file => /^\d+_.*\.sql$/.test(file)).at(-1);
      const subject = git('for-each-ref','--format=%(subject)','refs/tags/' + name);
      return [name,sha.slice(0,12),schema ?? '—',subject].join('  ');
    }).join('\n');
  }
  if (action === 'diff' && args.length === 3) {
    return git('diff','--stat',resolveVersion(tag),resolveVersion(other),'--') || 'No file changes.';
  }
  if (args.length !== 2 || !tag || !['open','backup'].includes(action)) throw new Error(usage);
  const sha = resolveVersion(tag);
  if (action === 'backup') {
    const folder = join(root,'.run','releases');
    mkdirSync(folder,{recursive:true,mode:0o700});
    const file = join(mkdtempSync(join(folder,tag+'-')),tag+'.bundle');
    git('bundle','create',file,'refs/tags/'+tag);
    git('bundle','verify',file);
    return file;
  }
  const destination = mkdtempSync(join(scratch,'koup-agents-'+tag+'-'));
  const archive = command(root,'git',['archive','--format=tar',sha]);
  command(destination,'tar',['-xf','-'],archive);
  return destination;
}

if (import.meta.main) {
  try { console.log(releases(resolve(import.meta.dir,'..'),process.argv.slice(2))); }
  catch (error) { console.error(error instanceof Error ? error.message : usage); process.exitCode = 1; }
}
