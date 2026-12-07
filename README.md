<p align="center">
  <img src="icons/icon128.png" width="96" alt="Lettertube logo">
</p>
<h1 align="center">Lettertube</h1>
<p align="center">
  Watching a movie trailer on YouTube? Jump straight to the film on Letterboxd.
</p>

Lettertube is a small browser extension for Chrome and Firefox. When you open a movie trailer on YouTube, it finds the film and adds a button that takes you to its Letterboxd page.

## How it works
- It detects that the video is a movie trailer from its title.
- It looks the film up on Wikidata, trying several languages until it finds the right one.
- It shows a Letterboxd button next to the channel's Subscribe button, and also in the extension popup.

No account and no API key are needed. Besides YouTube itself, the only request it makes is a title search on `wikidata.org`. Results are cached locally in your browser.

## Installation

### Firefox (Official Store)
Install directly from Firefox Add-ons:
- **[Get Lettertube for Firefox](https://addons.mozilla.org/pt-BR/firefox/addon/lettertube/)**

### Chrome (from GitHub)
1. Download this repository: click the green **Code** button at the top of this page and select **Download ZIP** (or clone it with `git clone https://github.com/L4res/Lettertube.git`).
2. Extract the downloaded `.zip` file to a permanent folder on your computer.
3. Open Chrome and go to `chrome://extensions`.
4. Turn on **Developer mode** in the top right corner.
5. Click **Load unpacked** and select the extracted `Lettertube` folder.

*(Note: Do not delete or move the extracted folder after installing, as Chrome reads the extension files directly from it.)*

## Known limitations
- Films that are missing from Wikidata, or that have no Letterboxd identifier there, will not be found.
- Very new releases and films with common titles may open a Letterboxd search instead of the exact film page.

## Credits

Built with the help of AI:
- **Claude Sonnet 5.5 (Anthropic):** planning, debugging and the logo.
- **Gemini 3.5 Flash Lite (Google):** code generation, used through the Cline extension in VS Code.

Film data comes from Wikidata.

## Disclaimer

Lettertube is an independent project. It is not affiliated with, endorsed by or sponsored by YouTube or Letterboxd. Both names belong to their respective owners.