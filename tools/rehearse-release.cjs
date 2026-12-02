// Rehearse a release migration on a disposable SQLite backup, never the source.
// Usage: node tools/rehearse-release.cjs <path-to-archive.sqlite>
const { DatabaseSync, backup } = require('node:sqlite');
const { mkdtempSync, rmSync, realpathSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

async function main() {
  if (process.argv.length !== 3) throw new Error('Provide exactly one SQLite archive path.');
  const source = path.resolve(process.argv[2]);
  const tmpRoot = realpathSync(tmpdir());
  const scratch = realpathSync(mkdtempSync(path.join(tmpRoot, 'repertica-release-')));
  const relative = path.relative(tmpRoot, scratch);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !path.basename(scratch).startsWith('repertica-release-')) {
    throw new Error('Unexpected temporary directory.');
  }
  try {
    const snapshot = path.join(scratch, 'snapshot.sqlite');
    const db = new DatabaseSync(source, { readOnly: true });
    try { await backup(db, snapshot); } finally { db.close(); }
    const result = spawnSync('cargo', ['test', '--test', 'rehearse_release_archive', '--', '--ignored'], {
      cwd: path.join(__dirname, '..', 'src-tauri'), stdio: 'inherit',
      env: { ...process.env, REPERTICA_RELEASE_SNAPSHOT: snapshot },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('The migration rehearsal did not pass.');
    console.log('The independent archive snapshot passed the release migration rehearsal.');
  } finally {
    // This path was freshly created and checked against the resolved temp root above.
    rmSync(scratch, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
