# Lettertube

A browser extension (Chrome & Firefox, Manifest V3) that detects movie trailers on YouTube and displays a direct link to open the movie page on **Letterboxd**.

---

## 🚀 Features

- **SPA YouTube Navigation**: Automatically detects when you switch videos on YouTube without reloading the page (`yt-navigate-finish`).
- **Smart Trailer Detection**: Checks video titles and descriptions against multi-language trailer keywords.
- **Title Cleaning**: Strips out tags like "Official Trailer", "4K", "HD", "Dublado", "Legendado", years, and separator pipe/hyphen symbols.
- **Multi-Language TMDB Search**: Searches The Movie Database (TMDB) API across 7 languages (`pt-BR`, `en-US`, `es-ES`, `fr-FR`, `de-DE`, `it-IT`, `ja-JP`) and scores results based on title, release year, and synopsis keywords.
- **Persistent Caching**: Uses `chrome.storage.local` to cache movie lookups and avoid redundant API requests.
- **YouTube Dark & Light Theme Support**: Matches YouTube's native styling near the video metadata/actions toolbar.
- **Privacy First**: Your TMDB API key is stored locally on your device via `chrome.storage.local`.

---

## 🔑 How to Get a TMDB API Key

1. Create a free account on [The Movie Database (TMDB)](https://www.themoviedb.org/).
2. Go to your account **Settings** > **API**.
3. Request an API Key (choose **Developer**, which is free and instant).
4. Copy your **API Key (v3 auth)**.

---

## 📦 How to Install & Test

### In Google Chrome (Manifest V3)
1. Open Chrome and navigate to `chrome://extensions`.
2. Enable **Developer mode** (toggle switch in the top right corner).
3. Click **Load unpacked** (top left).
4. Select the folder `D:\Projects\Lettertube`.
5. Click the Lettertube extension icon or open its options page to paste your TMDB API key and save.
6. Go to YouTube (e.g., watch any official movie trailer) and look for the **Letterboxd** button!

### In Mozilla Firefox (Manifest V3 with Firefox specific Manifest)
According to [MDN WebExtensions Documentation](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Manifest.v3), Firefox supports Manifest V3 extensions. For background execution, Firefox supports background scripts (`background.scripts`) and is transitioning/supporting persistent or event pages. To ensure full compatibility with Firefox, Lettertube includes a dedicated `manifest.firefox.json` file.

1. Open Firefox and navigate to `about:debugging#/runtime`.
2. Click **This Firefox**.
3. Click **Load Temporary Add-on...**
4. Select the `manifest.firefox.json` file inside `D:\Projects\Lettertube`.
5. Go to the extension options in Firefox settings to paste your TMDB API key.
6. Test on YouTube movie trailers!

---

## 📝 .gitignore
```gitignore
node_modules/
.DS_Store
*.zip
*.xpi
```
