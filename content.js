// Content script for YouTube pages - Part 1: Helpers & Detection
(function () {
  console.log('[Lettertube] Content script injected into YouTube page:', location.href);

  let lastUrl = location.href;
  let currentVideoId = null;

  const TRAILER_KEYWORDS = [
    'trailer', 'teaser', 'tráiler', 'bande-annonce', 'avance', 
    'preview', 'spot', 'clip oficial', 'official clip'
  ];

  function isTrailer(title, description) {
    const textToCheck = (title + ' ' + (description || '')).toLowerCase();
    const isTr = TRAILER_KEYWORDS.some(keyword => textToCheck.includes(keyword));
    console.log('[Lettertube] isTrailer result:', { isTrailer: isTr, title, descriptionPreview: (description || '').substring(0, 50) });
    return isTr;
  }

  function cleanVideoTitle(rawTitle) {
    if (!rawTitle) {
      console.log('[Lettertube] cleanVideoTitle received empty raw title');
      let res = { candidates: [], year: null };
      console.log('[Lettertube] Final candidates list:', res.candidates);
      return res;
    }

    let yearMatch = rawTitle.match(/[\(\[]\b(19\d\d|20\d\d)\b[\)\]]/) || rawTitle.match(/\b(19\d\d|20\d\d)\b/);
    let year = yearMatch ? yearMatch[1] : null;

    const versionLanguageKeywords = [
      'trailer', 'teaser', 'tráiler', 'legendado', 'dublado', 'italiano', 'português', 'portugues',
      'inglês', 'ingles', 'espanhol', 'english', 'subtitled', 'dubbed', 'version',
      'versão', 'vf', 'vostfr'
    ];

    let titleToSplit = rawTitle;
    const kwRegexStr = versionLanguageKeywords.map(k => k.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')).join('|');
    const groupRegex = new RegExp(`[\\(\\[][^\\(\\)]*?\\b(?:${kwRegexStr})\\b[^\\(\\)]*?[\\)\\]]`, 'gi');
    titleToSplit = titleToSplit.replace(groupRegex, ' ');

    const rawParts = titleToSplit.split(/\s+[\/|–\-lI]\s+/);
    const candidatesSet = [];

    for (const part of rawParts) {
      if (!part || !part.trim()) continue;
      let partClean = part;

      const standaloneKwRegex = new RegExp(`\\b(?:${kwRegexStr})\\b`, 'gi');
      partClean = partClean.replace(standaloneKwRegex, ' ');

      const junkPatterns = [
        /\b(official|oficial)\s+(trailer|teaser|clip|video|mv)\b/gi,
        /\b(oficial|official)\b/gi,
        /\bh\.?d\.?\b/gi, /\b4k\b/gi, /\b8k\b/gi, /\buhd\b/gi,
        /\bdual\s+audio\b/gi,
        /\bcompleto\b/gi, /\bfull\s+movie\b/gi,
        /[\(\[]\b(19\d\d|20\d\d)\b[\)\]]/g,
        /\b(19\d\d|20\d\d)\b/g,
        /\b(extended\s+cut|director'?s\s+cut|imax)\b/gi,
        /[#\(\)\[\]]/g
      ];

      for (const pattern of junkPatterns) {
        partClean = partClean.replace(pattern, ' ');
      }

      let candidateClean = partClean.replace(/\s+/g, ' ').trim();
      if (candidateClean) {
        if (!candidatesSet.some(c => c.toLowerCase() === candidateClean.toLowerCase())) {
          candidatesSet.push(candidateClean);
        }
      }
    }

    if (candidatesSet.length === 0 && rawTitle.trim()) {
      candidatesSet.push(rawTitle.trim());
    }

    if (!year) {
      const generalYearMatch = rawTitle.match(/\b(19[3-9]\d|20[0-3]\d)\b/);
      if (generalYearMatch) year = generalYearMatch[1];
    }

    console.log('[Lettertube] Final candidates list:', candidatesSet);
    console.log('[Lettertube] Cleaned title and year result:', { rawTitle, candidates: candidatesSet, year });
    return { candidates: candidatesSet, year };
  }

  function getVideoMetadata() {
    const titleEl = document.querySelector('ytd-watch-metadata yt-formatted-string.ytd-watch-metadata, h1.ytd-watch-metadata yt-formatted-string, #container > h1.ytd-video-primary-info-renderer');
    const title = titleEl ? titleEl.textContent.trim() : document.title.replace(' - YouTube', '').trim();
    const descEl = document.querySelector('#description-inline-expander, #description yt-formatted-string.content, meta[name="description"]');
    let description = descEl ? descEl.textContent.trim() : (document.querySelector('meta[name="description"]')?.getAttribute('content') || '');
    console.log('[Lettertube] Title read:', title);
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

  function injectLetterboxdButton(url, movieTitle) {
    removeExistingButton();
    const targetArea = document.querySelector('#actions #top-level-buttons-computed, #menu #top-level-buttons-computed, ytd-watch-metadata #actions, #actions-inner');
    if (!targetArea) {
      console.log('[Lettertube] Reason why button was not inserted: targetArea element not found on YouTube DOM');
      return;
    }

    const btn = document.createElement('a');
    btn.id = 'lettertube-btn';
    btn.className = 'lettertube-button lettertube-icon-btn';
    btn.href = url;
    btn.target = '_blank';
    const tooltipText = `Open ${movieTitle} on Letterboxd`;
    btn.title = tooltipText;
    btn.setAttribute('aria-label', tooltipText);

    btn.innerHTML = `
      <svg width="24" height="24" viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg" style="display: block;">
        <circle cx="36" cy="64" r="28" fill="#ff8000" />
        <circle cx="64" cy="64" r="28" fill="#40bcf4" />
        <circle cx="92" cy="64" r="28" fill="#ff0000" />
        <polygon points="54,44 82,64 54,84" fill="#ffffff" />
      </svg>
    `;

    const topLevelButtons = document.querySelector('#top-level-buttons-computed');
    if (topLevelButtons) {
      topLevelButtons.appendChild(btn);
    } else {
      targetArea.parentNode.insertBefore(btn, targetArea.nextSibling);
    }
    console.log('[Lettertube] Letterboxd button successfully inserted for movie:', movieTitle, 'with URL:', url);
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
      if (!title || !isTrailer(title, description)) {
        console.log('[Lettertube] Reason why button was not inserted: video is not recognized as a trailer or title is empty');
        return;
      }

      const { candidates, year } = cleanVideoTitle(title);
      if (!candidates || candidates.length === 0) {
        console.log('[Lettertube] Reason why button was not inserted: no valid candidates generated from title');
        return;
      }

      try {
        const response = await chrome.runtime.sendMessage({
          action: 'searchMovie',
          candidates,
          year,
          description
        });

        console.log('[Lettertube] Response received from background:', response);

        if (response && response.url) {
          injectLetterboxdButton(response.url, response.title);
        } else {
          console.log('[Lettertube] Reason why button was not inserted: background search returned no matching movie URL');
        }
      } catch (err) {
        console.error('[Lettertube] Error communicating with background', err);
        console.log('[Lettertube] Reason why button was not inserted: communication error with background script');
      }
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
