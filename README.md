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
- Нужен установленный Roblox Player для Windows и [Node.js 18+](https://nodejs.org/) в `PATH` (бэкенд написан на Node.js без сторонних npm-пакетов).

## Скриншоты

Главный экран показан выше. Вкладка «Небо и курсор» с классическим пресетом:

![Небо и курсор](docs/mods.png)

## Запуск

1. Установи Roblox Player (если ещё не установлен) и Node.js 18+.
2. Запусти `ClassicStrap.exe` или `Запустить ClassicStrap.bat` из папки проекта.
3. Откроется окно ClassicStrap (Edge/Chrome в режиме приложения или браузер по умолчанию) и локальный бэкенд на `http://127.0.0.1:38475`.

Бэкенд слушает только `127.0.0.1`; порт можно изменить переменной окружения `CLASSICSTRAP_PORT`, но `ClassicStrap.exe` и UI по умолчанию используют `38475`.

## Сборка `ClassicStrap.exe`

Иконка `assets/classicstrap.ico` уже встроена в готовый `ClassicStrap.exe`. Пересобрать оболочку можно стандартным компилятором C# из .NET Framework 4.x:

```powershell
& "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /codepage:65001 `
  /win32icon:assets\classicstrap.ico /out:ClassicStrap.exe `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll ClassicStrap.cs
```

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

Копия клиента Roblox лежит в `%LOCALAPPDATA%\ClassicStrap\Versions\<версия>`.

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
classicstrap-data/           локальные данные (создаётся при работе, в git не входит)
```

## Иконка

Иконка — наклонённая красная плитка с белой буквой **R** в духе классического Roblox:

- `assets/classicstrap.ico` — многоразмерная иконка (16–256 px) для `ClassicStrap.exe`, ярлыков и проводника;
- `assets/icon-512.png` / `assets/icon-256.png` — PNG для GitHub, релизов и документации;
- `assets/icon.svg` — исходный вектор.

## Шрифты

В интерфейсе используются локальные файлы **Source Sans 3**. Шрифт распространяется по лицензии SIL Open Font License 1.1 — текст лицензии лежит в [`fonts/OFL.txt`](fonts/OFL.txt).
