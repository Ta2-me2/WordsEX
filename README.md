<div align="center">
  <img src="public/icon/128.png" width="96" alt="">
  <h1>Words EX</h1>
  <p><b>Watch shows by ear. Peek at a line only when you miss it.</b></p>
  <p>A Chrome extension for learning a language from YouTube, Netflix and other video sites.</p>
  <a href="https://chromewebstore.google.com/detail/words-ex/lmnfdianmjjpnibeccgjmfamhmhgeedj"><img src="https://developer.chrome.com/static/docs/webstore/branding/image/iNEddTyWiMfLSwFD6qGq.png" width="206" alt="Available in the Chrome Web Store"></a>
  <p><a href="#turn-on-ai-for-free"><b>Turn on AI for free</b></a></p>
</div>

<br>
<p align="center"><img src=".github/assets/peek.webp" width="100%" alt="German subtitles appear over a YouTube video, then the English translation of the line"></p>

## What it does

### Listen first

Subtitles stay hidden while you watch. Missed something? Press <kbd>←</kbd>: the video goes back to the start of the line, plays it with the subtitle and pauses.

### Understand any word

Hover over a word for its translation. Click it, and AI explains what it means in this exact line. Still unclear? Ask a follow-up question right there.

<p align="center"><img src=".github/assets/word.webp" width="100%" alt="Hovering over a German phrase shows its translation, a click brings an AI explanation and a follow-up question"></p>

### Practice

Turn a YouTube video into a dictation: listen to a phrase, type what you heard, see what you missed.

<p align="center"><img src=".github/assets/practice.webp" width="100%" alt="Typing a line of a song by ear, all words turn green"></p>

### Keep the words

Press **+** and the word goes to [Words](https://github.com/Ta2-me2/Words), a free vocabulary app for macOS, together with the line it came from. Words you are already learning glow green in the subtitles.

<p align="center"><img src=".github/assets/words.webp" width="100%" alt="A phrase from the video becomes a card in Words with the line and its translation"></p>

## Get started

1. [Add Words EX to Chrome](https://chromewebstore.google.com/detail/words-ex/lmnfdianmjjpnibeccgjmfamhmhgeedj) (version 138 or later).
2. Open a video with subtitles and click the Words EX button in the player. Each click switches the mode: always show subtitles, by ear, off.
3. Click the extension's icon in the toolbar to open the side panel with languages, translation and other settings.

## Turn on AI for free

> [!IMPORTANT]
> Words EX works without AI, but AI is what makes it complete: natural translations, idioms, explanations of any word. **You can get it for free with a Gemini key from Google.**
>
> 1. Open [Google AI Studio](https://aistudio.google.com/apikey), sign in with your Google account and click **Create API key**. Copy the key.
> 2. In the Words EX side panel, go to **Settings → Translation**, choose **Gemini** and paste the key into **API key**.
> 3. Press Enter. A ✓ next to the key means it is saved.
>
> It stays free as long as you don't turn on billing in Google AI Studio.

<sub>The free tier has request limits and isn't available in some countries. Google may use the subtitle text you send to improve its products. Prefer another AI? Claude and OpenAI-compatible keys work too.</sub>

## Keys

| Key | By ear |
|:-:|---|
| <kbd>←</kbd> | Go back a line and show it |
| <kbd>↓</kbd> | Repeat the line |
| <kbd>→</kbd> | Next line |
| <kbd>↑</kbd> | Show or hide the translation |
| <kbd>Space</kbd> | Keep watching |
| <kbd>E</kbd> | Switch the mode for this video |

**Privacy.** No accounts, no analytics. Subtitles leave your browser only if you choose a cloud translator. [Privacy policy](https://ta2-me2.github.io/WordsEX/privacy.html)

**Found a bug or have an idea?** [Open an issue](https://github.com/Ta2-me2/WordsEX/issues).

## Build from source

Requires Node 24.

```bash
npm install
npm run build
```

Then open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and choose `.output/chrome-mv3`. More in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) (in Russian).
