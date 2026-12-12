// Source adapter: where client folders arrive and move through the three queue stages.
//
// The worker speaks a small subset of rclone (lsjson, cat, copyto, move, deletefile) on
// logical paths `fonte:<stage>/<folder>/<file>`, where <stage> is one of the three logical
// stage ids below. The adapter maps a logical stage to the configured folder name and runs:
//   - drive: rclone on `<remote>:<root>/<folder name>/...` (Google Drive, or any rclone remote);
//   - local: the same subset on a plain directory tree, so an operator can drop a folder into
//     `<path>/inbox/` and read the delivery from `<path>/done/`.
// Logical stage ids stay as the worker's state machine knows them (turno.json, tests); only
// the names on disk or on Drive come from config.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';

export const PREFIX = 'fonte:';
export const STAGE_IDS = Object.freeze({ todo: '01-da-implementare', doing: '02-in-corso', done: '03-fatto' });
const KEY_OF = Object.fromEntries(Object.entries(STAGE_IDS).map(([k, v]) => [v, k]));

/** `fonte:<stage>/<rest>` -> { stage, rest }; anything else -> null. */
export function parseLogical(arg) {
  if (typeof arg !== 'string' || !arg.startsWith(PREFIX)) return null;
  const path = arg.slice(PREFIX.length);
  const i = path.indexOf('/');
  const stage = i < 0 ? path : path.slice(0, i);
  if (!KEY_OF[stage]) throw new Error(`unknown queue stage in ${arg}`);
  return { stage, rest: i < 0 ? '' : path.slice(i + 1) };
}

/** Stage folder name from config, by logical id. */
export const stageName = (stages, stage) => stages[KEY_OF[stage]];

function driveSource({ remote, root = '', stages }, { exec = execFileSync } = {}) {
  const base = root ? `${remote}:${root.replace(/\/+$/, '')}/` : `${remote}:`;
  const translate = arg => {
    const p = parseLogical(arg);
    return p ? `${base}${stageName(stages, p.stage)}/${p.rest}` : arg;
  };
  return {
    kind: 'drive',
    run: (args, options = {}) => exec('rclone', args.map(translate), options),
    folderLink: id => (id ? `https://drive.google.com/drive/folders/${id}` : null),
    describe: stage => `${base}${stageName(stages, stage)}`,
  };
}

const MIME = { '.md': 'text/markdown', '.txt': 'text/plain', '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

/** An rclone-shaped error: message, status and stderr, like execFileSync throws. */
function rcloneError(message, status = 3) {
  return Object.assign(new Error(`Command failed: rclone\n${message}`), { status, stderr: Buffer.from(`ERROR : ${message}\n`) });
}

function localSource({ path: rootPath, stages }) {
  const physical = arg => {
    const p = parseLogical(arg);
    if (!p) return null;
    const full = resolve(rootPath, stageName(stages, p.stage), p.rest);
    const stageRoot = resolve(rootPath, stageName(stages, p.stage));
    if (full !== stageRoot && !full.startsWith(stageRoot + sep)) throw rcloneError(`path escapes the stage: ${arg}`, 1);
    return full;
  };
  const ensureStages = () => { for (const name of Object.values(stages)) mkdirSync(join(rootPath, name), { recursive: true }); };
  // A file or folder id must survive a rename, like a Drive id: device and inode do.
  const id = st => `local-${st.dev.toString(36)}-${st.ino.toString(36)}`;
  const entry = (full, rel, hash) => {
    const st = statSync(full);
    const isDir = st.isDirectory();
    return { Path: rel, Name: basename(full), Size: isDir ? -1 : st.size, MimeType: isDir ? 'inode/directory' : (MIME[extname(full).toLowerCase()] ?? 'application/octet-stream'),
      ModTime: st.mtime.toISOString(), IsDir: isDir, ID: id(st),
      ...(hash && !isDir ? { Hashes: { md5: createHash('md5').update(readFileSync(full)).digest('hex') } } : {}) };
  };
  const flags = args => {
    const f = { recursive: false, filesOnly: false, dirsOnly: false, maxDepth: Infinity, hash: false, ignoreExisting: false, deleteEmpty: false, paths: [] };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '-R' || a === '--recursive') f.recursive = true;
      else if (a === '--files-only') f.filesOnly = true;
      else if (a === '--dirs-only') f.dirsOnly = true;
      else if (a === '--max-depth') f.maxDepth = Number(args[++i]);
      else if (a === '--hash') f.hash = true;
      else if (a === '--hash-type') i++;
      else if (a === '--ignore-existing') f.ignoreExisting = true;
      else if (a === '--delete-empty-src-dirs') f.deleteEmpty = true;
      else if (a.startsWith('-')) throw rcloneError(`unsupported flag for the local source: ${a}`, 1);
      else f.paths.push(a);
    }
    return f;
  };
  const out = (value, options) => {
    const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value);
    return options.encoding === 'buffer' || options.encoding == null ? buffer : buffer.toString(options.encoding);
  };
  const commands = {
    lsjson(f) {
      const dir = physical(f.paths[0]);
      if (!existsSync(dir) || !statSync(dir).isDirectory()) throw rcloneError(`error listing: directory not found`);
      const rows = [];
      const walk = (current, depth) => {
        for (const name of readdirSync(current).sort()) {
          if (name.startsWith('.')) continue;
          const full = join(current, name);
          const isDir = statSync(full).isDirectory();
          const rel = relative(dir, full).split(sep).join('/');
          if (!(isDir ? f.filesOnly : f.dirsOnly)) rows.push(entry(full, rel, f.hash));
          if (isDir && f.recursive && depth < f.maxDepth) walk(full, depth + 1);
        }
      };
      walk(dir, 1);
      return JSON.stringify(rows);
    },
    cat(f) {
      const file = physical(f.paths[0]);
      if (!existsSync(file) || statSync(file).isDirectory()) throw rcloneError('object not found');
      return readFileSync(file);
    },
    copyto(f) {
      const [from, to] = f.paths;
      const target = physical(to);
      if (f.ignoreExisting && existsSync(target)) return '';
      mkdirSync(dirname(target), { recursive: true });
      // Overwrite in place: the file keeps its id, as an rclone update on Drive does.
      if (existsSync(target)) writeFileSync(target, readFileSync(from)); else copyFileSync(from, target);
      return '';
    },
    move(f) {
      const [from, to] = f.paths.map(physical);
      if (!existsSync(from)) throw rcloneError('directory not found');
      if (existsSync(to)) throw rcloneError('destination exists: the local source never merges folders', 1);
      mkdirSync(dirname(to), { recursive: true });
      renameSync(from, to);
      if (f.deleteEmpty) try { rmdirSync(from); } catch {}
      return '';
    },
    deletefile(f) {
      const file = physical(f.paths[0]);
      if (!existsSync(file)) throw rcloneError('object not found');
      unlinkSync(file);
      return '';
    },
  };
  return {
    kind: 'local',
    run(args, options = {}) {
      ensureStages();
      const command = commands[args[0]];
      if (!command) throw rcloneError(`command not supported by the local source: ${args[0]}`, 1);
      return out(command(flags(args.slice(1))), options);
    },
    folderLink: () => null,
    describe: stage => join(rootPath, stageName(stages, stage)),
  };
}

/** The source of the configured kind. */
export function sourceAdapter(config, deps) {
  const { kind, stages } = config.source;
  return kind === 'drive' ? driveSource({ ...config.source.drive, stages }, deps) : localSource({ path: config.source.local.path, stages });
}
