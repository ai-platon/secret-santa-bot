// Переносит токен и пароли из config.env в настройки Railway.
// Запуск: npm run send-settings. Сами значения на экран не выводятся.
import { spawnSync } from 'node:child_process';

const { DEPLOY_PROJECT, DEPLOY_ENVIRONMENT, DEPLOY_SERVICE } = process.env;
if (!DEPLOY_PROJECT || !DEPLOY_ENVIRONMENT || !DEPLOY_SERVICE) {
  console.error('Впиши в config.env номера проекта Railway: DEPLOY_PROJECT, DEPLOY_ENVIRONMENT, DEPLOY_SERVICE.');
  process.exit(1);
}
const target = ['--project', DEPLOY_PROJECT, '--environment', DEPLOY_ENVIRONMENT, '--service', DEPLOY_SERVICE];
const keys = process.argv.length > 2 ? process.argv.slice(2) : ['BOT_TOKEN', 'GAME_PASSWORD', 'ADMIN_PASSWORD'];

const missing = keys.filter((key) => !process.env[key]?.trim());
if (missing.length) {
  console.error(`В config.env не заполнено: ${missing.join(', ')}`);
  process.exit(1);
}
if (spawnSync('pgrep', ['-f', 'config.env.* bot\\.js']).status === 0) {
  console.error('Бот ещё работает на этом компьютере. Останови его (Ctrl+C в его терминале) и запусти команду снова.');
  process.exit(1);
}

for (const key of keys) {
  // Значение идёт через stdin, чтобы не попасть в список процессов.
  const { status, stderr } = spawnSync(
    'npx',
    ['-y', '@railway/cli', 'variable', 'set', key, ...target, '--stdin', '--skip-deploys', '--json'],
    { input: process.env[key].trim(), encoding: 'utf8' },
  );
  if (status !== 0) {
    console.error(`Не получилось сохранить ${key}:\n${stderr}`);
    process.exit(1);
  }
  console.log(`✓ ${key} сохранён на сервере`);
}
console.log('Готово! Напиши Claude, что настройки отправлены.');
