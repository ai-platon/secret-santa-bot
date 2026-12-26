// Хранит игру в зашифрованном файле, чтобы организатор, который тоже играет,
// не увидел чужие пары и пожелания, случайно открыв его.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

export function createStore(path, secret) {
  const key = createHash('sha256').update(`secret-santa:${secret}`).digest();

  return {
    load() {
      if (!existsSync(path)) return null;
      const raw = readFileSync(path);
      const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 });
      decipher.setAuthTag(raw.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
    },
    save(data) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
      // Через временный файл, чтобы сбой при записи не испортил данные.
      writeFileSync(`${path}.tmp`, Buffer.concat([iv, cipher.getAuthTag(), body]), { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
    },
  };
}
