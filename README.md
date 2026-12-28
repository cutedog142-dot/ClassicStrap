<div align="center">
  <img src="assets/icon-256.png" alt="ClassicStrap" width="132" height="132">
  <h1>ClassicStrap</h1>
  <p><b>Классический лаунчер и моды для Roblox в духе 2013 года</b><br>
  Home-экран в стиле старого roblox.com, небо и курсор 2013 года, Voxel-освещение, Fast Flags и библиотека игр.</p>
  <img src="docs/home.png" alt="Главный экран ClassicStrap" width="860">
</div>

> Неофициальный проект. Не связан с Roblox Corporation и не одобрен ею. Roblox — торговая марка Roblox Corporation.

## Возможности

- **Классический Home-экран** (вкладка «Главная», открывается по умолчанию, поддерживает `?view=home`):
  - герой-баннер с логотипом ROBLOX, приветствием и большой зелёной кнопкой **«Играть в Roblox»** — запускает Roblox без конкретной игры (`roblox-player:1+launchmode:app`);
  - сетка игр: клик по карточке открывает страницу игры в библиотеке, мини-кнопка **«Играть»** сразу запускает этот плейс;
  - новости ClassicStrap и сводка текущего классического вида (небо, курсор, Fast Flags, клиент).
- **Классический вид 2013** — включается одной кнопкой и применяется перед каждым запуском:
  - небо «Классика Roblox» (кубические DXT1-текстуры `sky512_*.tex`), в том числе для внутренних отражений;
  - курсор Classic 2013 (`ArrowCursor.png`, `MouseLockedCursor.png` и др.);
  - Voxel-освещение, лимит 999 FPS, отключённые PostFX, тени, трава и MSAA.
- **Библиотека игр** — автоматически собирает недавние плейсы из логов Roblox, показывает баннер, иконку, рейтинг, онлайн и описание; можно добавлять игры по PlaceId или ссылке, закреплять, скрывать и удалять.
- **Fast Flags** — FPS, технология освещения, MSAA, тени, PostFX, трава, низкие текстуры и собственный JSON-словарь флагов.
- **Свои моды** — загрузка собственного неба (PNG/JPG), курсора и прицела shift-lock.
- **Безопасные эксперименты** — перед изменением файлов клиента сохраняются оригиналы; всё возвращается кнопкой «Сбросить всё к оригиналу».
- **Обработчик ссылок Windows** — `roblox-player:` и `roblox://` передаются в `ClassicStrap.exe -player "%1"`: показывается классический splash, применяются моды и запускается `RobloxPlayerBeta.exe`. Прежний обработчик сохраняется в бэкапе и возвращается одной кнопкой.
- **Свой клиент Roblox** — при первом запуске ClassicStrap копирует установленный Roblox Player в `%LOCALAPPDATA%\ClassicStrap\Versions\<версия>` и запускает его напрямую, без сторонних бустрапперов.
- **Необязательная синхронизация** — если на ПК есть Voidstrap, моды дублируются и в его папки (это можно выключить в интерфейсе).

## Честные ограничения

- Если игра принудительно загружает собственное небо с серверов Roblox (`rbxassetid://...`), серверное небо имеет приоритет над локальными текстурами.
- Современный интерфейс Roblox (меню, топбар, внутриигровые окна) локально целиком не заменяется: ClassicStrap меняет оформление лаунчера, splash, небо, курсор, прицел и Fast Flags клиента.
- Для установки через установщик нужны только Windows 10/11 x64 и установленный Roblox Player — Node.js уже встроен в установщик. При запуске из исходников (без установщика) нужен [Node.js 18+](https://nodejs.org/) в `PATH` (бэкенд написан на Node.js без сторонних npm-пакетов).

## Скриншоты

Главный экран показан выше. Вкладка «Небо и курсор» с классическим пресетом:

![Небо и курсор](docs/mods.png)

## Установка (Windows)

1. Скачай **[ClassicStrap-Setup-1.0.1.exe](https://github.com/cutedog142-dot/ClassicStrap/releases/download/v1.0.1/ClassicStrap-Setup-1.0.1.exe)** со страницы релизов (все версии: [Releases](https://github.com/cutedog142-dot/ClassicStrap/releases)).
2. Запусти установщик. Он не подписан платным сертификатом, поэтому SmartScreen может показать «Windows защитила ваш компьютер» — нажми **«Подробнее» → «Всё равно запустить»**.
3. В установщике можно выбрать папку (по умолчанию `%LOCALAPPDATA%\Programs\ClassicStrap`), ярлыки и регистрацию обработчика ссылок, затем нажать **«Установить»**.

Установщик — один `.exe` (около 38 МБ), права администратора не нужны: всё ставится для текущего пользователя. Внутри уже есть всё необходимое — лаунчер `ClassicStrap.exe`, бэкенд `server.js`, интерфейс `index.html`, шрифты, иконки, деинсталлятор и официальный **Node.js v26.15.0** (win-x64, `node.exe`); отдельно ставить Node.js не нужно. В установленной копии `classicstrap-data/` создаётся заново — личные данные, библиотека и логи из репозитория в установщик не входят.

Что делает установщик:

- распаковывает программу в выбранную папку и пишет `manifest.txt` со списком установленных файлов;
- создаёт ярлыки **ClassicStrap** на рабочем столе и в меню «Пуск» (плюс «Удалить ClassicStrap»);
- регистрирует `roblox-player:` и `roblox://` на `"<папка>\ClassicStrap.exe" -player "%1"`, сохраняя прежние команды в `classicstrap-data\handler-backup.json` (вернуть их можно кнопкой в ClassicStrap → Система);
- добавляет запись **ClassicStrap 1.0.1** в «Установка и удаление программ» (HKCU Uninstall).

**Как удалить.** «Параметры → Приложения → ClassicStrap → Удалить» (или «Панель управления → Установка и удаление программ»), либо `Uninstall.exe` из папки установки. Деинсталлятор спросит: удалить программу и все данные (настройки, библиотеку, бэкапы и скачанную копию клиента Roblox в `%LOCALAPPDATA%\ClassicStrap`; запущенный из неё Roblox будет закрыт) или только программу, сохранив `classicstrap-data`. Обработчик ссылок возвращается к прежнему, ярлыки и запись в списке программ удаляются. Если в пользовательской папке установки лежали посторонние файлы, они не удаляются.

Тихая установка и удаление (для автоматизации):

```powershell
ClassicStrap-Setup-1.0.1.exe /S /DIR="D:\Games\ClassicStrap" /NOLAUNCH
# ключи: /NODESKTOP, /NOSTARTMENU, /NOREGISTER, /NOLAUNCH, /LOG=<файл>; коды выхода 0/1

"<папка>\Uninstall.exe" /S            # удалить программу и все данные
"<папка>\Uninstall.exe" /S /KEEPDATA  # удалить только программу, данные сохранить
```

## Запуск из исходников

Для запуска прямо из папки проекта (без установщика) понадобятся установленный Roblox Player и [Node.js 18+](https://nodejs.org/) в `PATH`.

1. Запусти `ClassicStrap.exe` или `Запустить ClassicStrap.bat` из папки проекта.
2. Откроется окно ClassicStrap (Edge/Chrome в режиме приложения или браузер по умолчанию) и локальный бэкенд на `http://127.0.0.1:38475`.
3. `ClassicStrap.exe` рядом с собой предпочитает встроенный `node.exe`, а если его нет — берёт `node` из `PATH`.

Бэкенд слушает только `127.0.0.1`; порт можно изменить переменной окружения `CLASSICSTRAP_PORT`, но `ClassicStrap.exe` и UI по умолчанию используют `38475`.

## Сборка `ClassicStrap.exe`

Иконка `assets/classicstrap.ico` уже встроена в готовый `ClassicStrap.exe`. Пересобрать оболочку можно стандартным компилятором C# из .NET Framework 4.x:

```powershell
& "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /codepage:65001 `
  /win32icon:assets\classicstrap.ico /out:ClassicStrap.exe `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll ClassicStrap.cs
```

## Сборка установщика

Установщик собирается одним скриптом (нужны Windows PowerShell 5.1, .NET Framework 4.x и доступ в интернет для загрузки `node.exe`):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\installer\build-installer.ps1
```

Скрипт:

- скачивает официальный `node.exe` v26.15.0 win-x64 в `installer/cache/` и сверяет SHA-256 с `SHASUMS256.txt` с nodejs.org (лицензия Node.js кладётся рядом как `LICENSE-node.txt`);
- пересобирает `ClassicStrap.exe` и `installer/build/Uninstall.exe` компилятором `csc.exe` (с иконкой ClassicStrap и манифестом `installer/app.manifest` — DPI-aware, без запроса прав администратора);
- упаковывает файлы программы в `installer/build/payload.zip` и встраивает архив ресурсом `ClassicStrap.payload.zip` в единый `dist\ClassicStrap-Setup-1.0.1.exe`.

Исходники установщика: `installer/Setup.cs` (визард и тихая установка), `installer/Uninstall.cs` (деинсталлятор и отложенное удаление файлов), `installer/app.manifest`. Артефакты сборки (`dist/`, `installer/cache/`, `installer/build/`) в git не входят — готовый установщик прикладывается к релизу.

## Данные и приватность

Все пользовательские данные хранятся локально в `classicstrap-data/` и не попадают в репозиторий (папка в `.gitignore`):

| Файл / папка | Назначение |
| --- | --- |
| `config.json` | выбранные моды и Fast Flags |
| `library.json`, `game-cache.json` | библиотека игр и кэш метаданных |
| `handler-backup.json` | прежний обработчик ссылок Roblox для отката |
| `player-mirror.json` | сведения о копии клиента Roblox |
| `ClassicStrapMods/` | сгенерированные файлы модов (небо, курсор, `ClientAppSettings.json`) |
| `custom-uploads/` | загруженные пользователем текстуры |
| `backups/` | резервные копии оригинальных файлов клиента Roblox |

Копия клиента Roblox лежит в `%LOCALAPPDATA%\ClassicStrap\Versions\<версия>`. В установленной через установщик копии данные лежат в `<папка установки>\classicstrap-data` и при удалении с сохранением данных остаются там; при полном удалении они удаляются вместе с `%LOCALAPPDATA%\ClassicStrap`.

## Структура проекта

```
ClassicStrap.cs              оболочка: splash, запуск UI, обработка roblox-player:/roblox://
ClassicStrap.exe             собранная оболочка со встроенной иконкой
server.js                    локальный бэкенд: моды, генерация текстур, Fast Flags, библиотека, реестр
index.html                   интерфейс (SPA): Home, библиотека, моды, Fast Flags, система
classicstrap-registry.ps1    регистрация/откат обработчиков ссылок в реестре Windows
Запустить ClassicStrap.bat   запуск лаунчера
assets/                      иконка: classicstrap.ico, icon-256.png, icon-512.png, icon.svg
docs/                        скриншоты для README
fonts/                       локальные Source Sans 3 (woff2) + OFL.txt
installer/                   исходники установщика: Setup.cs, Uninstall.cs, app.manifest, build-installer.ps1
dist/                        собранный ClassicStrap-Setup-1.0.1.exe (в git не входит)
classicstrap-data/           локальные данные (создаётся при работе, в git не входит)
```

## Иконка

Иконка — наклонённая красная плитка с белой буквой **R** в духе классического Roblox:

- `assets/classicstrap.ico` — многоразмерная иконка (16–256 px) для `ClassicStrap.exe`, ярлыков и проводника;
- `assets/icon-512.png` / `assets/icon-256.png` — PNG для GitHub, релизов и документации;
- `assets/icon.svg` — исходный вектор.

## Шрифты

В интерфейсе используются локальные файлы **Source Sans 3**. Шрифт распространяется по лицензии SIL Open Font License 1.1 — текст лицензии лежит в [`fonts/OFL.txt`](fonts/OFL.txt).
