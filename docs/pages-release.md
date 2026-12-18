# Подготовка GitHub Pages

Пользователь предоставил публичный репозиторий [JustForUniversity/MultiChef](https://github.com/JustForUniversity/MultiChef). Код загружен в `main`, Pages включён в режиме workflow, HTTPS обязателен. Сайт: [MultiChef](https://justforuniversity.github.io/MultiChef/). [Первый выпуск](https://github.com/JustForUniversity/MultiChef/actions/runs/50264086356) успешно прошёл сборку и тесты 18 декабря 2026. Проверка опубликованного адреса в изолированном Chromium подтвердила сохранение рецепта, service worker и offline reload; это ещё не приёмка на телефонах. Рабочий каталог `work/` остаётся вне Git; для публикации используется отдельная копия в `.tmp/`.

## Что уже готово

- Сборка для `/ИМЯ-РЕПОЗИТОРИЯ/`, относительные пути manifest/icons, корректный scope service worker и ссылка на схему обмена.
- Офлайн-оболочка содержит статическую схему JSON и не зависит от облака для старта.
- `.github/workflows/pages.yml`: ручной `workflow_dispatch`, unit-тесты, production-сборка, загрузка только каталога готового сайта. Actions закреплены SHA официальных релизов, проверенных 18 декабря 2026.
- `scripts/prepare-source.mjs`: копия исходников по явному списку. `.cache/`, `.tmp/`, установленные зависимости, реальные телефонные отчёты, ZIP, локальный транспорт и credentials в копию не входят. Символические ссылки отклоняются.

## Локальные команды

Из `work/`:

```bash
./scripts/env.sh npm run build            # dist/, localhost/USB
./scripts/env.sh npm run build:pages      # .tmp/pages-dist/, путь /MultiChef/
./scripts/env.sh npm run prepare:source   # .tmp/release/multichef-source/
```

Если имя будущего репозитория другое:

```bash
GITHUB_REPOSITORY=ACCOUNT/REPOSITORY ./scripts/env.sh npm run build:pages
```

Для репозитория `ACCOUNT.github.io` выбирается `/`; для проекта — `/REPOSITORY/`. Можно явно задать `VITE_BASE_PATH`. В workflow имя берётся из штатной `GITHUB_REPOSITORY`. Данные пользователей не включаются ни в один вариант сборки.

`node scripts/pages-preview.mjs` — только локальный строгий сервер тестового варианта `/MultiChef/` на `127.0.0.1:4176`. Он не является сервером приложения для эксплуатации.

## Публикация и перенос

1. Скачать ZIP с телефона по нынешнему адресу, проверить наличие файла вне браузерного хранилища. Данные привязаны к origin; публичный адрес будет другим.
2. Подготовить копию исходников командой выше и просмотреть её состав. Использовать её содержимое как корень нового репозитория. Не выполнять массовый `git add` для всего родительского каталога MultiChef с кэшами и пользовательскими файлами.
3. Репозиторий выбран: `JustForUniversity/MultiChef`. Для бесплатного Pages используется публичный доступ к исходникам. Загрузка кода и включение Pages выполнены после браузерной авторизации владельца.
4. В Settings → Pages выбрать GitHub Actions. Запустить подготовленный workflow вручную, убедиться в успешной сборке и открыть выданный HTTPS URL. Никаких секретов для deploy в исходники добавлять не нужно.
5. На Android/iPhone открыть этот URL, восстановить ZIP при необходимости и установить PWA на главный экран. Подключить [Dropbox](dropbox-integration.md) либо [Google Drive](drive-integration.md).
6. На обоих телефонах проверить полностью автономный запуск с фотографиями после первоначальной загрузки. Только после внешней копии и успешного восстановления решать, что делать со старым USB-origin.

В workflow настроен ручной выпуск: случайный push сам по себе не разворачивает обновление. После квалификации можно отдельно выбрать автоматический выпуск. Уже установленное приложение предлагает обновление и не применяет его во время несохранённого редактирования/активной готовки.

Официальные основания: [Pages на GitHub Free](https://docs.github.com/en/pages/getting-started-with-github-pages/about-github-pages), [custom workflows](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages). Локальная проверка `/MultiChef/` не заменяет фактический deploy и запуск на телефонах.

## Публичный ключ Dropbox

Workflow передаёт переменную репозитория `DROPBOX_APP_KEY` в `VITE_DROPBOX_APP_KEY` на шаге сборки. Это публичный идентификатор, не секрет. Если переменная пока не задана, тот же App key вводится в настройках приложения. После изменения переменной следует вручную выпустить новую сборку. App secret, пароль и токены в GitHub variables и исходники для этого подключения не нужны.
