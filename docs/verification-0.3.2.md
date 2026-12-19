# Проверки MultiChef 0.3.2

19 декабря 2026. Выпуск переключает публичный App key на приложение общего аккаунта, предоставленное пользователем. Новое значение сборки имеет приоритет перед старым полем в localStorage. Уже подключённая библиотека и сохранённые credentials не меняются автоматически; переход выполняется через явное отключение и вход. [Порядок переноса](dropbox-integration.md).

## Проверки этого выпуска

- **78 unit PASS**, 0 ошибок, 2 опциональных профиля пропущены: `reports/unit-0.3.2.json`.
- **9 браузерных PASS**, без пропусков, ошибок и повторов: адресный прогон Pages и Dropbox на Chromium/Firefox/WebKit, `reports/browser-0.3.2.json`. Проверяются сохранение рецепта/офлайн-оболочки под `/MultiChef/`, новый ключ при старом сохранённом поле, оптимизация фото и сценарий двух реплик с PKCE, обновлением доступа, ZIP и конфликтами.
- TypeScript/Vite, сборка Pages и форматирование.
- Публикация и проверка нового OAuth client_id в изолированном браузере: `reports/release-0.3.2.json`. Вход в реальный общий аккаунт пользователь выполняет на телефоне.

Полный предыдущий прогон 0.3.1 — **78 unit PASS и 66 браузерных PASS**, сохранён в [verification-0.3.1.md](verification-0.3.1.md). Адресные проверки 0.3.2 не выдаются за новый полный прогон. Реальные два телефона, Safari/PWA iOS и восстановление из облака требуют пользовательской приёмки.

## Воспроизведение

```bash
./scripts/env.sh npm test -- --reporter=json --outputFile=reports/unit-0.3.2.json
VITE_DROPBOX_APP_KEY=YOUR_PUBLIC_APP_KEY ./scripts/env.sh npm run build
VITE_DROPBOX_APP_KEY=YOUR_PUBLIC_APP_KEY PW_EXTRA_ENGINES=1 PW_JSON_OUTPUT=reports/browser-0.3.2.json ./scripts/env.sh npm run test:e2e -- tests/e2e/pages.spec.ts tests/e2e/dropbox.spec.ts
./scripts/env.sh npm run format:check
```

Ключ публичный; App secret и токены не используются при сборке. Проверки используют синтетические данные и отдельные профили; новые зависимости и системные пакеты не устанавливались.
