<div align="center">
  <img src="public/icon/128.png" width="96" alt="">
  <h1>Words EX</h1>
  <p><b>Watch shows by ear. Peek at a line only when you miss it.</b></p>
  <p>A Chrome extension for learning a language from YouTube, Netflix and other video sites.</p>
  <a href="https://chromewebstore.google.com/detail/words-ex/lmnfdianmjjpnibeccgjmfamhmhgeedj"><img src="https://developer.chrome.com/static/docs/webstore/branding/image/iNEddTyWiMfLSwFD6qGq.png" width="206" alt="Available in the Chrome Web Store"></a>
</div>

<!-- GIF 1, the main one: a missed line, ←, the line appears, ↑ shows the translation
<br>
<p align="center"><img src=".github/assets/peek.gif" width="100%" alt="Going back to a missed line and showing its translation"></p>
-->

## What it does

### Listen first

Subtitles stay hidden while you watch. Missed something? Press <kbd>←</kbd>: the video goes back to the start of the line, plays it with the subtitle and pauses.

### Understand any word

Hover over a word for its translation. Click it, and AI explains what it means in this exact line.

<!-- GIF 2: hover over a word, then click it
<p align="center"><img src=".github/assets/word.gif" width="100%" alt="A word's translation and its explanation"></p>
-->

### Practice

Turn a YouTube video into a dictation: listen to a phrase, type what you heard, see what you missed.

<!-- GIF 3: one phrase in Practice, from listening to the green words
<p align="center"><img src=".github/assets/practice.gif" width="100%" alt="Typing a phrase by ear"></p>
-->

### Keep the words

Press **+** and the word goes to [Words](https://github.com/Ta2-me2/Words), a free vocabulary app for macOS, together with the line it came from. Words you are already learning glow green in the subtitles.

<!-- GIF 4: + on a word, then its card in Words
<p align="center"><img src=".github/assets/words.gif" width="100%" alt="A word from a video becomes a card in Words"></p>
-->

## Get started

1. [Add Words EX to Chrome](https://chromewebstore.google.com/detail/words-ex/lmnfdianmjjpnibeccgjmfamhmhgeedj) (version 138 or later).
2. Open a video with subtitles and click the Words EX button in the player. Each click switches the mode: always show subtitles, by ear, off.
3. Click the extension's icon in the toolbar to open the side panel with languages, translation and other settings.

| Key | By ear |
|:-:|---|
| <kbd>←</kbd> | Go back a line and show it |
| <kbd>↓</kbd> | Repeat the line |
| <kbd>→</kbd> | Next line |
| <kbd>↑</kbd> | Show or hide the translation |
| <kbd>Space</kbd> | Keep watching |
| <kbd>E</kbd> | Switch the mode for this video |

**Translation** works out of the box with Chrome's on-device translator. For better translations and word explanations, add your own Gemini, Claude or OpenAI-compatible API key.

**Privacy.** No accounts, no analytics. Subtitles leave your browser only if you choose a cloud translator. [Privacy policy](https://ta2-me2.github.io/WordsEX/privacy.html)

**Found a bug or have an idea?** [Open an issue](https://github.com/Ta2-me2/WordsEX/issues).

## Build from source

Requires Node 24.

```bash
npm install
npm run build
```

Then open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and choose `.output/chrome-mv3`. More in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) (in Russian).
