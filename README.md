<p align="center">
  <img src="https://raw.githubusercontent.com/OryvaMusicApp/.github/main/profile/assets/banner.svg" width="100%" alt="Oryva">
</p>

<h1 align="center">Oryva</h1>

<p align="center">
  <strong>Твоя музыка. Твой вайб. Твоя Oryva.</strong><br>
  Музыкальный плеер для Windows, macOS, Linux, Android и iPhone (превью)
</p>

> **Ребрендинг:** наш независимый проект Lane становится Oryva. Мы не связаны с музыкальным сервисом Lane (sklane.com). До выпуска нового клиента существующие установщики, интерфейс версии 1.x и технические названия остаются прежними; ссылки для скачивания и аккаунты продолжают работать.

<p align="center">
  Персональное радио, любимые треки, тексты песен и собственная музыкальная библиотека — в одном приложении.
</p>

<p align="center">
  <a href="https://github.com/OryvaMusicApp/oryva-app/releases">
    <img src="https://img.shields.io/badge/Скачать-последняя_версия-7257ff?style=for-the-badge" alt="Скачать текущую версию">
  </a>
</p>

<p align="center">
  <a href="#возможности">Возможности</a> ·
  <a href="#скачать-и-установить">Установка</a> ·
  <a href="#сборка-из-исходников">Сборка</a> ·
  <a href="#помощь-и-обратная-связь">Обратная связь</a>
</p>

## Возможности

- **Моя волна** — персональный музыкальный поток, который учитывает лайки и историю прослушивания.
- **Библиотека и избранное** — собирай любимые треки и добавляй собственную музыку.
- **Треки, альбомы и исполнители** — открывай страницы релизов и артистов, изучай дискографии.
- **Плейлисты** — создавай свои подборки и делись публичными плейлистами.
- **Ссылки для обмена** — отправляй ссылки на треки, альбомы, исполнителей и плейлисты. На компьютере ссылка показывает информацию о материале и отправителе, а приложение может открыть её напрямую.
- **Тексты песен и Oryva Flow** — синхронизация текста с музыкой, подсветка по буквам, ручная настройка задержки, поддержка LRC и добавление собственного текста.
- **Локальная музыка** — импортируй MP3, FLAC, M4A и OGG; приложение читает метаданные и обложки.
- **Импорт Spotify** — переноси плейлисты по ссылке.
- **Ежедневные миксы** — подборки на основе любимых исполнителей, которые обновляются каждый день.
- **Офлайн-кэш** — сохраняй доступные треки для прослушивания без сети.
- **Discord Rich Presence** — показывай друзьям, что сейчас играет.
- **Oryva Connect** — управляй воспроизведением на другом устройстве и следи за текущим треком и текстом.

## Скачать и установить

Открой [страницу последнего релиза](https://github.com/OryvaMusicApp/oryva-app/releases) и выбери файл для своей системы.

| Система | Какой файл искать | Установка |
|---|---|---|
| Windows 10/11, 64-bit | `Lane-Setup-версия.exe` | Запусти установщик. Portable-версия запускается без установки. |
| macOS, Apple Silicon | `Lane-версия-arm64.dmg` | Открой DMG и перенеси Lane в Applications. |
| macOS, Intel | `Lane-версия-x64.dmg` | Открой DMG и перенеси Lane в Applications. |
| Linux, AppImage | `Lane-версия-x86_64.AppImage` | См. команду ниже. |
| Ubuntu / Debian | `lane_версия_amd64.deb` | Установи пакет командой ниже. |
| Fedora / openSUSE | `lane-версия.x86_64.rpm` | Установи пакет командой ниже. |
| Android | APK-файл релиза | Открой APK и подтверди установку. |
| iPhone (превью) | `Lane-версия-ios-build-N-unsigned.ipa` | Подпиши IPA своим инструментом сайдлоада, затем установи её на iPhone. |

### Linux

Для AppImage:

```bash
chmod +x Lane-*.AppImage
./Lane-*.AppImage
```

Новые сборки используют статический AppImage runtime: устанавливать `libfuse2`
для него не требуется. Сам Electron по-прежнему использует системные библиотеки
Linux; AppImage не означает совместимость с любым дистрибутивом.
Если монтирование FUSE недоступно, попробуй
`./Lane-версия-x86_64.AppImage --appimage-extract-and-run`.

Рядом с версионным AppImage публикуется `.AppImage.zsync`. Встроенные update
information позволяют обновлять его через AppImageUpdate; встроенный механизм
обновлений Lane через `electron-updater` также сохранён. Используй версионный
файл `Lane-версия-x86_64.AppImage`, а не копию `Lane-latest.AppImage`.

Для Ubuntu, Debian или Linux Mint:

```bash
sudo apt install ./lane_*_amd64.deb
```

Для Fedora или openSUSE:

```bash
sudo dnf install ./lane-*.x86_64.rpm
```

### Android

1. Скачай APK со страницы релиза.
2. Открой файл и, если Android попросит, разреши установку приложений из этого источника.
3. Подтверди установку Lane.

### iPhone

IPA в GitHub Releases не подписана. Чтобы подписать и установить Lane через [Sideloadly](https://sideloadly.io/) на Windows или Mac:

1. Скачай файл `Lane-версия-ios-build-N-unsigned.ipa`. Если скачался ZIP-архив, распакуй его и достань `.ipa`.
2. Подключи разблокированный iPhone по USB и нажми **«Доверять этому компьютеру»**.
3. Открой Sideloadly, выбери iPhone, перетащи `.ipa`, укажи свой Apple ID и нажми **Start**. Sideloadly подпишет и установит приложение.
4. Если iPhone попросит, включи **Настройки → Конфиденциальность и безопасность → Режим разработчика**. Затем открой Lane с домашнего экрана.

**Примечание:** с бесплатным Apple ID приложение обычно нужно переподписывать каждые 7 дней.

### Если macOS не открывает приложение

Сборки macOS подписаны локально, но не имеют подписи Developer ID и нотарификации Apple. Если Gatekeeper заблокировал запуск, разреши его в **Системных настройках → Конфиденциальность и безопасность**.

Если macOS показывает сообщение, что приложение повреждено, сначала скачай его заново и проверь SHA-256 по файлу `SHA256SUMS-macos.txt` в релизе. Для проверенной сборки из официального релиза можно снять карантин только с Lane:

```bash
xattr -dr com.apple.quarantine /Applications/Lane.app
```

## Сборка из исходников

### Требования

- Node.js 22
- pnpm 10
- Git

### Подготовка

```bash
git clone https://github.com/OryvaMusicApp/oryva-app.git
cd oryva-app
pnpm install
```

### Запуск и сборка

Запустить приложение для разработки:

```bash
pnpm dev
```

Собрать приложение:

```bash
pnpm build
```

Собрать веб-версию:

```bash
pnpm build:web
```

Сборка веб-версии появится в каталоге `dist-web/`.

### Сборки для отдельных платформ

Команды упаковки рассчитаны на соответствующую операционную систему. Android-сборке дополнительно нужны JDK 21 и Android SDK.

Для Linux-упаковки нужны `zsync` (команда `zsyncmake`), `rpm` и
`libarchive-tools`; для проверки `.desktop` — `desktop-file-utils`.
Релизный Linux runner остаётся Ubuntu 22.04. Подробности runtime, обновлений
и записи в каталоге: [проверка AppImage](dev/appimage-review.md).

```bash
# Linux
pnpm electron:build:linux

# Windows
pnpm electron:build:win

# macOS (на Mac)
pnpm electron:build:mac
```

Для iOS используй macOS с Xcode 26:

```bash
pnpm build:ios
LANE_TARGET=ios pnpm exec cap sync ios
open ios/App/App.xcodeproj
```

В Xcode выбери симулятор или подключённый iPhone. Для установки на iPhone настрой Signing & Capabilities.

Релизные сборки для всех поддерживаемых платформ публикуются через GitHub Actions. Файлы локальной сборки Electron появятся в каталоге `release/`.

## Помощь и обратная связь

Нашёл ошибку или хочешь предложить улучшение? [Создай issue](https://github.com/OryvaMusicApp/oryva-app/issues).

[Скачать текущую версию](https://github.com/OryvaMusicApp/oryva-app/releases) · [Исходный код](https://github.com/OryvaMusicApp/oryva-app) · [Сообщить о проблеме](https://github.com/OryvaMusicApp/oryva-app/issues)
