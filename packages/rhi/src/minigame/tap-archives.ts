import type { Handlers } from '../contract.js';
import { storageHandlers } from '../internal/storage.js';
import { fail, ok } from '../result.js';
import type { MiniRuntime } from './runtime.js';

type Native = Record<string, (args: object) => void>;
interface Archive {
  name: string;
  uuid: string;
  fileId: string;
}
const errors = {
  400000: 'save.too_large',
  400001: 'rate.limited',
  400005: 'save.too_large',
  400007: 'rate.limited',
  400009: 'input.invalid',
} as const;
export function tapArchives(rt: MiniRuntime): Handlers {
  const cloud = rt.read<Native>('getCloudSaveManager'),
    files = rt.read<Native>('getFileSystemManager');
  if (!cloud?.getArchiveList || !cloud.getArchiveData || !files?.readFile) return {};
  const root = (Reflect.get(rt.ns, 'env') as { USER_DATA_PATH?: string })?.USER_DATA_PATH ?? 'tapfile://usr';
  async function call<T>(obj: Native, method: string, args: object): Promise<T> {
    const r = await rt.wait<T>((done, reject) =>
      obj[method]!({ ...args, success: (v: T) => done(ok(v)), fail: reject }),
    );
    if (!r.ok) throw { code: r.nativeCode ?? r.code, message: r.detail };
    return r.value;
  }
  const known = new Map<string, Archive>();
  const slots = storageHandlers(
    rt.ctx,
    {
      async get(key) {
        if (!/^[A-Za-z0-9_-]{1,60}$/.test(key)) throw fail('input.invalid', 'Invalid archive name');
        const { saves } = await call<{ saves: Archive[] }>(cloud, 'getArchiveList', {});
        const matches = saves.filter((row) => row.name === key);
        if (matches.length > 1) throw fail('account.conflict', 'Ambiguous archive name');
        const row = matches[0];
        if (!row) {
          known.delete(key);
          return null;
        }
        known.set(key, row);
        const { filePath } = await call<{ filePath: string }>(cloud, 'getArchiveData', {
          archiveUUID: row.uuid,
          archiveFileId: row.fileId,
          targetFilePath: root + '/rhi_read_' + key + '.json',
        });
        return (await call<{ data: string }>(files, 'readFile', { filePath, encoding: 'utf8' })).data;
      },
      async set(key, data) {
        const isCurrent = rt.ctx.captureSession();
        const row = known.get(key);
        const filePath = root + '/rhi_write_' + key + '.json';
        await call(files, 'writeFile', { filePath, encoding: 'utf8', data });
        if (!isCurrent()) throw fail('session.changed');
        await call(cloud, row ? 'updateArchive' : 'createArchive', {
          archiveMetaData: { name: key, summary: key, playtime: 0 },
          archiveFilePath: filePath,
          ...(row && { archiveUUID: row.uuid }),
        });
      },
    },
    10 * 1024 * 1024,
    errors,
  );
  if (!cloud.createArchive || !cloud.updateArchive || !files.writeFile) delete slots['cloudSave.write'];
  return slots;
}
