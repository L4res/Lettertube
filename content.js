// Content script for YouTube pages - Part 1: Helpers & Detection
(function () {
  let lastUrl = location.href;
  let currentVideoId = null;

  const TRAILER_KEYWORDS = [
    'trailer', 'teaser', 'tráiler', 'bande-annonce', 'avance', 
    'preview', 'spot', 'clip oficial', 'official clip'
  ];

  function isTrailer(title, description) {
    const textToCheck = (title + ' ' + (description || '')).toLowerCase();
    return TRAILER_KEYWORDS.some(keyword => textToCheck.includes(keyword));
  }

  function cleanVideoTitle(rawTitle) {
    if (!rawTitle) return { cleanTitle: '', year: null };
    let title = rawTitle;
    let yearMatch = title.match(/[\(\[]\b(19\d\d|20\d\d)\b[\)\]]/);
    let year = yearMatch ? yearMatch[1] : null;

    const junkPatterns = [
      /\b(official|oficial)\s+(trailer|teaser|clip|video|mv)\b/gi,
      /\btrailer\b/gi, /\bteaser\b/gi, /\bbande[- ]annonce\b/gi,
      /\bh\.?d\.?\b/gi, /\b4k\b/gi, /\b8k\b/gi, /\buhd\b/gi,
      /\bdublado\b/gi, /\blegendado\b/gi, /\bdual\s+audio\b/gi,
      /\bcompleto\b/gi, /\bfull\s+movie\b/gi,
      /\|.*$/, /-.*$/,
      /[\(\[]\b(19\d\d|20\d\d)\b[\)\]]/g,
      /\b(19\d\d|20\d\d)\b/g,
      /\b(subtitled|dubbed|extended\s+cut|director'?s\s+cut|imax)\b/gi,
      /[#\(\)\[\]]/g
    ];

    for (const pattern of junkPatterns) {
      title = title.replace(pattern, ' ');
    }

    let cleanTitle = title.replace(/\s+/g, ' ').trim();
    if (!year) {
      const generalYearMatch = rawTitle.match(/\b(19[3-9]\d|20[0-3]\d)\b/);
      if (generalYearMatch) year = generalYearMatch[1];
    }
    return { cleanTitle, year };
  }

  function getVideoMetadata() {
    const titleEl = document.querySelector('ytd-watch-metadata yt-formatted-string.ytd-watch-metadata, h1.ytd-watch-metadata yt-formatted-string, #container > h1.ytd-video-primary-info-renderer');
    const title = titleEl ? titleEl.textContent.trim() : document.title.replace(' - YouTube', '').trim();
    const descEl = document.querySelector('#description-inline-expander, #description yt-formatted-string.content, meta[name="description"]');
    let description = descEl ? descEl.textContent.trim() : (document.querySelector('meta[name="description"]')?.getAttribute('content') || '');
    return { title, description };
  }


  function removeExistingButton() {
    const existing = document.getElementById('lettertube-btn');
    if (existing) existing.remove();
  }

  function openOptionsPageSafe() {
    if (chrome.runtime.openOptionsPage) {
      chrome.runtime.openOptionsPage();
    } else {
      window.open(chrome.runtime.getURL('options.html'));
    }
  }

  function injectLetterboxdButton(tmdbId, movieTitle) {
    removeExistingButton();
    const targetArea = document.querySelector('#actions #top-level-buttons-computed, #menu #top-level-buttons-computed, ytd-watch-metadata #actions, #actions-inner');
    if (!targetArea) return;

    const btn = document.createElement('a');
    btn.id = 'lettertube-btn';
    btn.className = 'lettertube-button';
    btn.href = `https://letterboxd.com/tmdb/${tmdbId}`;
    btn.target = '_blank';
    btn.title = `Open ${movieTitle} on Letterboxd`;

    btn.innerHTML = `
      <span class="lettertube-icon"></span>
      <span class="lettertube-text">Letterboxd</span>
    `;
    targetArea.parentNode.insertBefore(btn, targetArea.nextSibling);
  }

  function injectApiKeyWarning() {
    removeExistingButton();
    const targetArea = document.querySelector('#actions #top-level-buttons-computed, #menu #top-level-buttons-computed, ytd-watch-metadata #actions, #actions-inner');
    if (!targetArea) return;

    const btn = document.createElement('a');
    btn.id = 'lettertube-btn';
    btn.className = 'lettertube-button lettertube-warning';
    btn.href = '#';
    btn.title = 'Lettertube: Click to configure TMDB API Key';

    btn.innerHTML = `
      <span class="lettertube-icon warning"></span>
      <span class="lettertube-text">Setup TMDB Key</span>
    `;

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      openOptionsPageSafe();
    });

    targetArea.parentNode.insertBefore(btn, targetArea.nextSibling);
  }

  async function processCurrentVideo() {
    if (!location.pathname.includes('/watch')) {
      removeExistingButton();
      return;
    }

    const urlParams = new URLSearchParams(location.search);
    const videoId = urlParams.get('v');
    if (!videoId || videoId === currentVideoId) return;
    currentVideoId = videoId;

    removeExistingButton();

    setTimeout(async () => {
      const { title, description } = getVideoMetadata();
      if (!title || !isTrailer(title, description)) return;

      const { cleanTitle, year } = cleanVideoTitle(title);
      if (!cleanTitle) return;

      chrome.storage.local.get(['tmdbApiKey'], async (data) => {
        const apiKey = data.tmdbApiKey;
        if (!apiKey) {
          injectApiKeyWarning();
          return;
        }

        try {
          const response = await chrome.runtime.sendMessage({
            action: 'searchMovie',
            apiKey,
            cleanTitle,
            year,
            description
          });

          if (response && (response.error === 'INVALID_API_KEY' || response.error === 'NO_API_KEY')) {
            injectApiKeyWarning();
            return;
          }

          if (response && response.tmdbId) {
            injectLetterboxdButton(response.tmdbId, response.title);
          }
        } catch (err) {
          console.error('Lettertube: Error communicating with background', err);
        }
      });
    }, 1200);
  }

  window.addEventListener('yt-navigate-finish', processCurrentVideo);
  
  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      processCurrentVideo();
    }
  }, 1000);

  if (location.pathname.includes('/watch')) {
    processCurrentVideo();
  }
})();
