/**
 * Server-side administration for a shared YCS instance. Runs on the server host against the
 * database file directly: holding the file is the root of trust, so there is no remote
 * bootstrap endpoint to attack. Secrets are printed once and never stored in plain text.
 *
 *   pnpm --filter @ycs/backend admin init --workspace ycs --name "YCS" --owner alan [--owner-name "Alan"]
 *   pnpm --filter @ycs/backend admin invite [--role member|manager|owner] [--hours 72]
 *   pnpm --filter @ycs/backend admin members | credentials | revoke <credentialId>
 *   (several organizations in one database: add --workspace <slug>)
 *   pnpm --filter @ycs/backend admin credential --handle <handle>   (a member who has none, e.g. adopted by init)
 */
process.removeAllListeners('warning');
import { parseArgs } from 'node:util';
import type { Developer, WorkspaceRole } from '@ycs/protocol';
import { newId } from '@ycs/protocol';
import {
  type Principal,
  Db,
  addMember,
  createInvite,
  createWorkspace,
  doc,
  grantProject,
  issueCredential,
  listCredentials,
  revokeCredential,
} from '@ycs/storage';
import { existsSync, readFileSync } from 'node:fs';
import { inspect } from './backup';
import { loadConfig } from './config';
import { alive } from './safety';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    workspace: { type: 'string' },
    name: { type: 'string' },
    owner: { type: 'string' },
    'owner-name': { type: 'string' },
    role: { type: 'string', default: 'member' },
    hours: { type: 'string', default: '72' },
    handle: { type: 'string' },
  },
});
const die = (m: string): never => {
  console.error(`ycs admin: ${m}`);
  process.exit(1);
};
const USAGE =
  'usage: admin init|invite|members|credentials|credential --handle <h>|revoke <id>  (see header of src/admin.ts)';
const cmd = positionals[0];
if (!cmd || cmd === 'help') {
  console.log(USAGE);
  process.exit(0);
}
if (!['init', 'invite', 'members', 'credentials', 'credential', 'revoke'].includes(cmd))
  die(`unknown command "${cmd}"\n${USAGE}`);
const cfg = loadConfig();
// Opening a missing file would create an empty database there and hide a wrong path.
if (cmd !== 'init' && !existsSync(cfg.dbPath))
  die(`there is no database at ${cfg.dbPath} (set YCS_DB, or run \`admin init\` first)`);
// Opening Db migrates the schema. Never do that underneath a running (possibly older) backend.
if (existsSync(cfg.dbPath)) {
  const { schema, latestSchema } = inspect(cfg.dbPath);
  let holder: number | null = null;
  try {
    holder = (JSON.parse(readFileSync(`${cfg.dbPath}.lock`, 'utf8')) as { pid: number }).pid;
    if (!alive(holder)) holder = null; // one of another user counts as running
  } catch {
    holder = null;
  }
  if (schema < latestSchema && holder) {
    console.error(
      `ycs admin: ${cfg.dbPath} needs a schema migration (${schema} → ${latestSchema}) but backend PID ${holder} is using it. Restart the backend first (it migrates on start), then re-run.`,
    );
    process.exit(1);
  }
}
const db = new Db(cfg.dbPath);
const now = () => new Date().toISOString();

/** The workspace named with --workspace. Needed only when there are several (1.11.0). */
function ownerPrincipal(): Principal {
  const slugs = db.all<{ slug: string }>('SELECT slug FROM workspaces ORDER BY created_at, rowid');
  if (!slugs.length) return die('no workspace yet: run `admin init` first');
  const slug = values.workspace ?? slugs[0]!.slug;
  if (!values.workspace && slugs.length > 1)
    die(`say which one with --workspace: ${slugs.map((x) => x.slug).join(', ')}`);
  const r = db.get<{ workspace_id: string; developer_id: string }>(
    `SELECT m.workspace_id, m.developer_id FROM workspace_members m
       JOIN workspaces w ON w.id = m.workspace_id
      WHERE m.role = 'owner' AND w.slug = ? ORDER BY m.created_at LIMIT 1`,
    slug,
  );
  if (!r) return die(`no workspace "${slug}" with an owner`);
  return {
    kind: 'human',
    credentialId: 'admin-cli',
    workspaceId: r.workspace_id,
    developerId: r.developer_id,
    role: 'owner',
    agentId: null,
    projectScope: null,
  };
}

if (cmd === 'init') {
  const slug = values.workspace ?? die('--workspace <slug> is required');
  const owner = values.owner ?? die('--owner <handle> is required');
  if (db.get('SELECT 1 AS x FROM workspaces')) die('a workspace already exists in this database');
  const out = db.tx(() => {
    const ws = createWorkspace(db, slug, values.name ?? slug, now());
    let dev = doc<Developer>(db.get('SELECT doc FROM developers WHERE handle = ?', owner));
    if (!dev) {
      dev = {
        schemaVersion: 1,
        id: newId('developer'),
        handle: owner,
        displayName: values['owner-name'] ?? owner,
        createdAt: now(),
      };
      db.run(
        'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
        dev.id,
        dev.handle,
        JSON.stringify(dev),
      );
    }
    addMember(db, ws.id, dev.id, 'owner', now());
    // Adopt pre-existing (single-machine) projects so history carries over to the shared server.
    const orphans = db.all<{ id: string }>('SELECT id FROM projects WHERE workspace_id IS NULL');
    for (const p of orphans) {
      db.run('UPDATE projects SET workspace_id = ? WHERE id = ?', ws.id, p.id);
      grantProject(db, p.id, dev.id, dev.id, now());
    }
    // Existing developers who own agents join as members so their history stays visible.
    const others = db.all<{ id: string }>(
      'SELECT id FROM developers WHERE id NOT IN (SELECT developer_id FROM workspace_members)',
    );
    for (const d of others) {
      addMember(db, ws.id, d.id, 'member', now());
      for (const p of orphans) grantProject(db, p.id, d.id, dev.id, now());
    }
    db.run('UPDATE agents SET workspace_id = ? WHERE workspace_id IS NULL', ws.id);
    const cred = issueCredential(db, {
      kind: 'human',
      workspaceId: ws.id,
      developerId: dev.id,
      label: `${owner} (bootstrap)`,
      nowIso: now(),
    });
    return { ws, dev, cred, adopted: orphans.length, members: others.length };
  });
  console.log(`Workspace "${out.ws.slug}" created (${out.ws.id}). Owner: ${out.dev.handle}.`);
  console.log(
    `Adopted ${out.adopted} existing project(s); ${out.members} existing developer(s) added as members.`,
  );
  console.log(
    `\nOwner credential (shown once; store it in a password manager):\n\n  ${out.cred.token}\n`,
  );
  console.log('Next: start the server with YCS_AUTH=required, then on your machine run');
  console.log(
    '  pnpm ycs login --server https://<host>/v1 --token -   (paste it at the hidden prompt)',
  );
} else if (cmd === 'invite') {
  const role = values.role;
  if (role !== 'owner' && role !== 'manager' && role !== 'member')
    die('--role must be member, manager or owner');
  const hours = Number(values.hours);
  if (!(hours >= 1 && hours <= 168)) die('--hours must be a number from 1 to 168');
  const inv = createInvite(db, ownerPrincipal(), role as WorkspaceRole, hours, new Date());
  console.log(
    `Invite ${inv.id} (${inv.role}), expires ${inv.expiresAt}. One-time code:\n\n  ${inv.code}\n`,
  );
  console.log(
    'The invitee runs (and pastes the code at the hidden prompt): pnpm ycs login --server https://<host>/v1 --invite - --handle <handle> --name "<Name>"',
  );
} else if (cmd === 'members') {
  for (const r of db.all<{ handle: string; role: string; created_at: string }>(
    `SELECT d.handle, m.role, m.created_at FROM workspace_members m JOIN developers d ON d.id = m.developer_id
      WHERE m.workspace_id = ? ORDER BY m.created_at`,
    ownerPrincipal().workspaceId,
  ))
    console.log(`${r.role.padEnd(7)} ${r.handle.padEnd(20)} since ${r.created_at}`);
} else if (cmd === 'credentials') {
  for (const c of listCredentials(db, ownerPrincipal()))
    console.log(
      `${c.id}  ${c.kind.padEnd(5)} ${(c.revokedAt ? 'REVOKED' : 'active').padEnd(7)} last used ${c.lastUsedAt ?? 'never'}  ${c.label}`,
    );
} else if (cmd === 'credential') {
  // `init` adopts existing developers as members without a credential, and an invite cannot take an
  // existing handle. The operator hands this one over out of band, as with the owner's.
  const handle = values.handle ?? die('--handle <handle> is required');
  const p = ownerPrincipal();
  const m = db.get<{ id: string }>(
    `SELECT d.id FROM developers d JOIN workspace_members m ON m.developer_id = d.id
     WHERE d.handle = ? AND m.workspace_id = ?`,
    handle,
    p.workspaceId,
  );
  if (!m) die(`no member has the handle "${handle}" (see: admin members)`);
  const active = db.get(
    `SELECT 1 AS x FROM credentials WHERE kind = 'human' AND developer_id = ? AND workspace_id = ?
       AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
    m!.id,
    p.workspaceId,
    now(),
  );
  if (active)
    die(
      `${handle} already has an active credential; they can run \`ycs tokens create\`, or revoke it first (admin credentials, admin revoke <id>)`,
    );
  const c = issueCredential(db, {
    kind: 'human',
    workspaceId: p.workspaceId,
    developerId: m!.id,
    label: `${handle} (issued by the operator)`,
    nowIso: now(),
  });
  console.log(`Credential ${c.credential.id} for ${handle} (shown once):\n\n  ${c.token}\n`);
  console.log(
    'They run (and paste it at the hidden prompt): pnpm ycs login --server https://<host>/v1 --token -',
  );
} else if (cmd === 'revoke') {
  const id = positionals[1] ?? die('usage: admin revoke <credentialId>');
  const c = revokeCredential(db, ownerPrincipal(), id, now());
  console.log(`Revoked ${c.id} (${c.label}).`);
}
db.close();
