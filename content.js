// Content script for YouTube pages - Part 1: Helpers & Detection
(function () {
  let lastUrl = location.href;
  let processingVideoId = null;
  let currentVideoId = null;
  let cachedMovieResponse = null;
  let activeObserver = null;
  let observerTimeout = null;
  let videoMetadataCache = {};
  let buttonEnabled = true;

  chrome.storage.local.get({ buttonEnabled: true }, (data) => {
    buttonEnabled = data.buttonEnabled !== false;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && changes.buttonEnabled) {
      buttonEnabled = changes.buttonEnabled.newValue !== false;
      if (!buttonEnabled) {
        removeExistingButton();
      } else {
        if (location.pathname.includes('/watch')) {
          if (cachedMovieResponse && cachedMovieResponse.url) {
            const urlParams = new URLSearchParams(location.search);
            const videoId = urlParams.get('v');
            if (cachedMovieResponse.videoId === videoId) {
              injectLetterboxdButton(cachedMovieResponse.url, cachedMovieResponse.title, videoId);
              return;
            }
          }
          processCurrentVideo();
        }
      }
    }
  });

  console.log('[Lettertube] Content script injected into YouTube page:', location.href);
  
  let currentMovieData = { videoId: null, title: null, url: null, status: "none" };

  function updateCurrentMovie(data) {
    currentMovieData = { ...currentMovieData, ...data };
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'getCurrentMovie') {
      const urlParams = new URLSearchParams(location.search);
      const currentTabVideoId = urlParams.get('v');
      if (currentMovieData.videoId && currentMovieData.videoId === currentTabVideoId) {
        sendResponse(currentMovieData);
      } else {
        sendResponse({ status: 'none' });
      }
      return true;
    }
  });

  const TRAILER_KEYWORDS = [
    'trailer', 'teaser', 'tráiler', 'bande-annonce', 'avance', 
    'preview', 'spot', 'clip oficial', 'official clip', 'featurette',
    'sneak peek', 'exclusive', 'first look', 'spot tv', 'tv spot',
    'teaser trailer', 'official trailer', 'final trailer', 'redux',
    'cena', 'scene', 'making of', 'behind the scenes', 'bts', 'exclusivo'
  ];

  function isTrailer(title, description) {
    const lowerTitle = (title || '').toLowerCase();
    const textToCheck = (title + ' ' + (description || '')).toLowerCase();
    const hasKeyword = TRAILER_KEYWORDS.some(keyword => textToCheck.includes(keyword));
    const hasStructuredPreview = /(?:\||-|[:–—])\s*(?:official\s+clip|clip\s+oficial|first\s+look|sneak\s+peek|featurette|exclusive\s+clip|scene|cena)\b/i.test(lowerTitle);
    const isTr = hasKeyword || hasStructuredPreview;
    console.log('[Lettertube] isTrailer result:', { isTrailer: isTr, title, descriptionPreview: (description || '').substring(0, 50) });
    return isTr;
  }

  function sanitizeSearchTerm(str) {
    if (!str) return '';
    return str
      .replace(/[\/\\]/g, ' ')
      .replace(/[\(\)\[\]\{\}]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[\s\-\–—:\.,\|\/\(\)\[\]\{\}]+|[\s\-\–—:\.,\|\/\(\)\[\]\{\}]+$/g, '')
      .trim();
  }

  function cleanVideoTitle(rawTitle) {
    if (!rawTitle) {
      console.log('[Lettertube] cleanVideoTitle received empty raw title');
      let res = { candidates: [], fullCleanTitle: '', year: null };
      console.log('[Lettertube] Raw title: ""');
      console.log('[Lettertube] Full clean title: ""');
      console.log('[Lettertube] Final candidates list:', res.candidates);
      return res;
    }

    console.log('[Lettertube] Raw title:', rawTitle);

    let yearMatch = rawTitle.match(/[\(\[]\b(19\d\d|20\d\d)\b[\)\]]/) || rawTitle.match(/\b(19\d\d|20\d\d)\b/);
    let year = yearMatch ? yearMatch[1] : null;

    let workingTitle = rawTitle;

    const trailerBlockKeywords = [
      'official trailer', 'trailer oficial', 'teaser trailer', 'final trailer',
      'teaser', 'tráiler', 'bande-annonce', 'official clip', 'clip oficial',
      'trailer', 'preview', 'spot', 'featurette', 'sneak peek', 'exclusive',
      'first look', 'spot tv', 'tv spot', 'extended look', 'bts', 'behind the scenes'
    ];

    let cutIndex = workingTitle.length;
    const lowerWorking = workingTitle.toLowerCase();
    for (const kw of trailerBlockKeywords) {
      const idx = lowerWorking.indexOf(kw);
      if (idx !== -1 && idx < cutIndex) {
        cutIndex = idx;
      }
    }

    const actorSeparatorRegex = /\s+[-–—\|]\s+[A-ZÀ-Ú][a-zà-úâêîôûãõçäëïöü'-]+\s+[A-ZÀ-Ú]/;
    const actorMatchIdx = workingTitle.search(actorSeparatorRegex);
    if (actorMatchIdx !== -1 && actorMatchIdx < cutIndex) {
      cutIndex = actorMatchIdx;
    }

    if (cutIndex < workingTitle.length) {
      workingTitle = workingTitle.substring(0, cutIndex);
    }

    if (year) {
      workingTitle = workingTitle.replace(new RegExp(`[\\(\\[]?\\b${year}\\b[\\)\\]]?`, 'g'), ' ');
    }

    const techNoise = [
      '4k', '8k', 'uhd', 'hdr', 'imax', 'legendado', 'dublado', 'subtitled',
      'dubbed', 'version', 'versão', 'vf', 'vostfr', 'vost', 'vo', 'sub', 'dub',
      'official', 'oficial', 'video', 'mv', 'hd', '1080p', '720p', '3d', 'bluray',
      'web-dl', 'uncut', 'remastered', 'unrated', 'extended cut', 'director\'s cut'
    ];
    const sortedTech = [...techNoise].sort((a, b) => b.length - a.length);
    const techRegex = new RegExp(`\\b(?:${sortedTech.map(k => k.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')).join('|')})\\b`, 'gi');

    let cleaned = workingTitle.replace(techRegex, ' ');
    cleaned = cleaned.replace(/[\(\[\{\][^\(\)\[\]\{\}]*[\)\]\}]/g, ' ');

    cleaned = sanitizeSearchTerm(cleaned);

    let mainTitle = cleaned || sanitizeSearchTerm(rawTitle);

    const candidates = [];

    // When title has slash separating alternative titles/languages (e.g. "La Vita è Bella / A vida é Bela"), split and clean each part
    const slashParts = workingTitle.split(/[\/\\]/);
    for (const part of slashParts) {
      let partCleaned = part.replace(techRegex, ' ');
      partCleaned = partCleaned.replace(/[\(\[\{\][^\(\)\[\]\{\}]*[\)\]\}]/g, ' ');
      if (year) {
        partCleaned = partCleaned.replace(new RegExp(`[\\(\\[]?\\b${year}\\b[\\)\\]]?`, 'g'), ' ');
      }
      partCleaned = sanitizeSearchTerm(partCleaned);
      if (partCleaned && partCleaned.length > 1 && !candidates.includes(partCleaned)) {
        candidates.push(partCleaned);
      }
    }

    if (mainTitle && !candidates.includes(mainTitle)) {
      candidates.push(mainTitle);
    }

    if (mainTitle.includes(':')) {
      const parts = mainTitle.split(':');
      const mainPart = sanitizeSearchTerm(parts[0]);
      if (mainPart && mainPart.length > 1 && !candidates.includes(mainPart)) {
        candidates.push(mainPart);
      }
    }

    const uniqueCandidates = [...new Set(candidates.filter(c => c && c.length > 1))];
    if (uniqueCandidates.length === 0 && rawTitle.trim()) {
      const fallbackClean = sanitizeSearchTerm(rawTitle);
      if (fallbackClean) {
        uniqueCandidates.push(fallbackClean);
      } else {
        uniqueCandidates.push(rawTitle.trim());
      }
    }

    const fullCleanTitle = uniqueCandidates[0] || sanitizeSearchTerm(rawTitle) || rawTitle.trim();

    console.log('[Lettertube] Main title:', fullCleanTitle);
    console.log('[Lettertube] Year:', year);
    console.log('[Lettertube] Final candidates list:', uniqueCandidates);
    return { candidates: uniqueCandidates, fullCleanTitle, year };
  }

  async function fetchOembedTitle(videoId) {
    try {
      const res = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`);
      if (res.ok) {
        const data = await res.json();
        if (data && data.title) {
          return data.title.trim();
        }
      }
    } catch (e) {
      // oembed fetch failed
    }
    return null;
  }

  function createSlug(str) {
    if (!str) return '';
    return str
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .replace(/--+/g, '-');
  }

  async function getDOMYouTubeDescription() {
    let description = '';
    const startTime = Date.now();
    const maxPollMs = 1500;
    const pollInterval = 150;
    let lastText = '';
    let stableCount = 0;

    while (Date.now() - startTime < maxPollMs) {
      const descEl = document.querySelector('#description-inline-expander, #description yt-formatted-string, #description, meta[name="description"]');
      if (descEl) {
        description = descEl.innerText || descEl.textContent || '';
      }
      if ((!description || description.length < 20) && document.querySelector('meta[name="description"]')) {
        description = document.querySelector('meta[name="description"]').getAttribute('content') || '';
      }

      description = description.trim();

      if (description === lastText && description.length > 0) {
        stableCount++;
        if (stableCount >= 2 || description.length > 100) {
          break;
        }
      } else {
        lastText = description;
        stableCount = 0;
      }

      const endsWithEllipsis = description.endsWith('...') || description.endsWith('…');
      if (description.length > 100 && !endsWithEllipsis) {
        break;
      }

      await new Promise(res => setTimeout(res, pollInterval));
    }

    if (!description || description.length < 20) {
      const metaDesc = document.querySelector('meta[name="description"]');
      if (metaDesc) {
        description = metaDesc.getAttribute('content') || '';
      }
    }
    return description.trim();
  }

  function extractDirectorAndCast(description) {
    if (!description) return { director: [], cast: [], descriptionExcerpt: '', extractedYear: null };

    const descriptionExcerpt = description.substring(0, 300);
    const directors = new Set();
    const castMembers = new Set();
    let extractedYear = null;

    const productionCreditTerms = [
      'produced by', 'produzido por', 'produziram', 'produzindo', 'producer', 'producers', 'production', 'produção',
      'executive producer', 'produtor executivo', 'produtores', 'co-producer', 'associate producer', 'line producer',
      'casting', 'written by', 'roteiro', 'screenplay', 'written', 'escrito', 'writer', 'writers', 'escrito por',
      'story by', 'história de',
      'diretor de fotografia', 'cinematography', 'director of photography', 'fotografia',
      'compositor', 'music', 'composer', 'soundtrack', 'trilha sonora',
      'figurinista', 'costume', 'costumes',
      'editor', 'montagem', 'editing',
      'stunt', 'dublagem', 'dubbed', 'dub', 'voz', 'voice'
    ];

    const explicitDirectorPatterns = [
      'written and directed by', 'written & directed by', 'a film by', 'film by',
      'directed by', 'dirigido por', 'direção de', 'um filme de',
      'realização de', 'realizado por', 'réalisé par', 'regia di', 'diretto da'
    ];

    const generalDirectorKeywords = [
      'director:', 'diretor:', 'realização:', 'director', 'diretor', 'direção', 'realização', 'dir\\.'
    ];

    const directorKeywords = [
      ...explicitDirectorPatterns,
      ...generalDirectorKeywords
    ];

    const allKnownLabels = [
      'release date', 'in theaters', 'coming soon', 'data de lançamento', 'estreia', 'release',
      ...explicitDirectorPatterns,
      ...generalDirectorKeywords,
      ...productionCreditTerms,
      'starring', 'with', 'cast', 'featuring', 'estrelando', 'com', 'elenco', 'reparto', 'con', 'avec', 'actors',
      'with:', 'cast:', 'com:', 'elenco:', 'reparto:', 'con:', 'avec:', 'actors:'
    ];

    let normalizedDesc = description;
    const sortedLabels = [...allKnownLabels].sort((a, b) => b.length - a.length);
    for (const kw of sortedLabels) {
      const cleanKw = kw.replace(/[:]/g, '').trim();
      const escapedKw = cleanKw.replace(/[-\/\\^$*+?.()|[\]{}]/g, (m) => m === '\\' ? '\\' : '\\' + m);
      normalizedDesc = normalizedDesc.replace(new RegExp(`(^|\\s+)(${escapedKw})\\b(\\s*[:-]?)`, 'gi'), '\n$2$3');
    }

    const lines = normalizedDesc.split(/[\r\n]+/);
    const dateKeywords = ['release date', 'data de lançamento', 'estreia', 'in theaters', 'coming soon', 'release'];
    const castKeywords = [
      'starring:', 'cast:', 'elenco:', 'estrelando:', 'actors:', 'reparto:',
      'with:', 'com:', 'con:', 'avec:',
      'starring', 'cast', 'elenco', 'estrelando', 'actors', 'reparto'
    ];

    const socialCallTerms = [
      'connect', 'follow', 'subscribe', 'online', 'trailer', 'official', 
      'website', 'tickets', 'watch', 'stream', 'instagram', 'facebook', 
      'twitter', 'x.com', 'in theaters', 'http', 'https', 'www', 'youtube', 
      'tiktok', 'spotify', 'patreon', 'discord', 'telegram', 'twitch', 
      'snapchat', 'linktree', 'oficial', 'hd', '4k', 'sub', 'dub', 'legendado', 
      'dublado', 'cinemas', 'theater', 'theaters', 'cinema', 'ticket', 
      'ingressos', 'streaming', 'playlist', 'channel', 'canal', 'movie', 'film', 'filme'
    ];

    const forbiddenProductionTerms = [
      ...productionCreditTerms,
      'elenco', 'cast', 'equipe', 'crew',
      'realização', 'realizado', 'dirigido', 'directed', 'diretor', 'director', 'direção',
      'estrelando', 'starring', 'com', 'with', 'actors', 'actress', 'reparto', 'con', 'avec',
      'trailer', 'official', 'oficial', 'filme', 'movie', 'film',
      'pictures', 'studios', 'films', 'channel', 'entertainment'
    ];

    function cleanName(raw) {
      if (!raw) return '';
      let cleaned = raw.replace(/\([^)]*\)/g, '').replace(/["'][^"']*["']/g, '').trim();
      const lower = cleaned.toLowerCase();
      if (forbiddenProductionTerms.some(term => lower.includes(term))) return '';
      return cleaned
        .replace(/\.\.\./g, ' ').replace(/…/g, ' ')
        .replace(/https?:\/\/\S+/g, '').replace(/#\w+/g, '').replace(/@\w+/g, '')
        .replace(/[\(\)\[\]\{\}\"\'\/\\\|\-–—]/g, ' ')
        .replace(/\b(trailer|official|oficial|movie|film|filme|hd|4k|sub|dub|legendado|dublado)\b/gi, '')
        .replace(/^\s*[:\-]\s*/, '').replace(/\s+/g, ' ').trim().replace(/[\.,;:!]+$/, '');
    }

    function extractActorName(raw) {
      if (!raw) return '';
      let trimmed = raw.trim();
      const parenMatch = trimmed.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
      if (parenMatch) {
        const outside = parenMatch[1].trim();
        const inside = parenMatch[2].trim();
        if (inside && isValidCastName(inside)) {
          trimmed = inside;
        } else if (outside && isValidCastName(outside)) {
          trimmed = outside;
        } else {
          trimmed = inside || outside;
        }
      }
      return cleanName(trimmed);
    }

    function getYouTubeChannelName() {
      const selectors = [
        'ytd-watch-metadata #owner #channel-name a',
        '#owner yt-formatted-string#text a',
        'ytd-channel-name yt-formatted-string a',
        'ytd-channel-name a',
        '#upload-info #channel-name a',
        'meta[itemprop="author"]',
        'meta[name="author"]'
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el) {
          if (el.getAttribute && el.getAttribute('content')) {
            return el.getAttribute('content').trim();
          }
          if (el.textContent && el.textContent.trim()) {
            return el.textContent.trim();
          }
        }
      }
      return '';
    }

    function isValidCastName(name) {
      if (!name || typeof name !== 'string') return false;
      const trimmed = name.trim();
      if (trimmed.length < 3) return false;
      if (!/^[A-ZÀ-Ú]/.test(trimmed)) return false;
      if (/\d/.test(trimmed)) return false;
      if (/[0-9.,;:!?"\/\\|()\[\]{}#@_+=*&^%$~<>?]/g.test(trimmed)) return false;
      if (/^[-']|[-']$|--|''/.test(trimmed)) return false;

      // Reject if starts with articles
      if (/^(a|an|the|o|um|uma)\b/i.test(trimmed)) return false;

      const lower = trimmed.toLowerCase();

      // Reject if matches YouTube channel name
      const channelName = getYouTubeChannelName();
      if (channelName && channelName.trim()) {
        const normChannel = channelName.trim().toLowerCase();
        if (lower === normChannel || (normChannel.length > 2 && lower.includes(normChannel)) || (lower.length > 2 && normChannel.includes(lower))) {
          return false;
        }
      }

      // Reject if contains studio/distributor/channel terms
      const forbiddenStudioTerms = ['pictures', 'studios', 'films', 'channel', 'entertainment', 'official'];
      for (const term of forbiddenStudioTerms) {
        if (lower.includes(term)) return false;
      }

      // Reject CamelCase colado sem espaço (e.g. "SonyPicturesBrasil")
      if (!/\s/.test(trimmed) && /[a-zà-ú][A-ZÀ-Ú]/.test(trimmed)) {
        return false;
      }

      const words = lower.split(/\s+/).filter(Boolean);
      if (words.length < 1 || words.length > 4) return false;

      for (const word of words) {
        if (/[a-zà-ú][A-ZÀ-Ú]/.test(word)) return false;
        if (socialCallTerms.includes(word)) return false;
        if (['and', 'e', 'the', 'da', 'de', 'do', 'of', 'for', 'in', 'on', 'at'].includes(word)) return false;
        if (word.length === 1 && !/^[a-zà-ú]$/.test(word)) return false;
      }

      return true;
    }

    function extractNamesFromSegment(segment, targetSet, isCast = false) {
      if (!segment) return;
      let earliestIndex = segment.length;
      const lowerSegment = segment.toLowerCase();
      for (const otherKw of allKnownLabels) {
        const cleanOther = otherKw.replace(/[:]/g, '').trim();
        const match = lowerSegment.match(new RegExp(`\\b${cleanOther.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`, 'i'));
        if (match && match.index > 0 && match.index < earliestIndex) {
          earliestIndex = match.index;
        }
      }
      if (earliestIndex < segment.length) segment = segment.substring(0, earliestIndex);

      for (const n of segment.split(/[,;&]|\band\b|\be\b/i)) {
        const processedName = isCast ? extractActorName(n) : cleanName(n);
        if (processedName) {
          if (/^[A-ZÀ-Ú]/.test(processedName)) {
            if (isCast) {
              if (isValidCastName(processedName)) targetSet.add(processedName);
            } else {
              if (!/\b(and|e|the|da|de|do)\b/i.test(processedName)) targetSet.add(processedName);
            }
          }
        }
      }
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].toLowerCase();
      for (const dkw of dateKeywords) {
        if (line.includes(dkw)) {
          const ym = lines[i].match(/\b(19\d\d|20\d\d)\b/);
          if (ym && !extractedYear) extractedYear = ym[1];
        }
      }
      for (const dkw of directorKeywords) {
        const cleanDkw = dkw.replace(/[:]/g, '').trim();
        const match = line.match(new RegExp(`\\b${cleanDkw.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`, 'i'));
        if (match) {
          let seg = lines[i].substring(match.index + match[0].length);
          if ((!seg || seg.trim().length < 2) && i + 1 < lines.length) seg = lines[i + 1];
          extractNamesFromSegment(seg, directors, false);
        }
      }
      for (const ckw of castKeywords) {
        const hasColon = ckw.endsWith(':');
        const cleanCkw = ckw.replace(/[:]/g, '').trim();
        const escapedCkw = cleanCkw.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
        const regex = hasColon
          ? new RegExp(`\\b${escapedCkw}\\b`, 'i')
          : new RegExp(`^\\s*${escapedCkw}\\b\\s*[:\\-]?`, 'i');
        const match = line.match(regex);
        if (match) {
          let seg = lines[i].substring(match.index + match[0].length);
          if (seg && seg.trim().length >= 2) {
            extractNamesFromSegment(seg, castMembers, true);
          }

          for (let j = i + 1; j < lines.length; j++) {
            const nextLine = lines[j];
            const trimmedNext = nextLine ? nextLine.trim() : '';

            if (!trimmedNext) {
              break;
            }

            let isNewLabel = false;
            const lowerNext = trimmedNext.toLowerCase();
            for (const label of allKnownLabels) {
              const cleanLabel = label.replace(/[:]/g, '').trim();
              const labelRegex = new RegExp(`\\b${cleanLabel.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`, 'i');
              if (labelRegex.test(lowerNext)) {
                isNewLabel = true;
                break;
              }
            }
            if (!isNewLabel && /^[a-zA-ZÀ-Ú\s]+:/.test(trimmedNext)) {
              isNewLabel = true;
            }
            if (isNewLabel) {
              break;
            }

            let isSocialOrCall = false;
            for (const term of socialCallTerms) {
              if (new RegExp(`\\b${term}\\b`, 'i').test(lowerNext)) {
                isSocialOrCall = true;
                break;
              }
            }
            if (trimmedNext.includes('http://') || trimmedNext.includes('https://') || trimmedNext.includes('@') || trimmedNext.includes('www.')) {
              isSocialOrCall = true;
            }
            if (isSocialOrCall) {
              break;
            }

            extractNamesFromSegment(nextLine, castMembers, true);
            i = j;
          }
        }
      }
    }

    const castArr = Array.from(castMembers).slice(0, 2);
    for (const castName of castArr) directors.delete(castName);
    const directorArr = Array.from(directors).slice(0, 1);

    console.log('[Lettertube] Extracted year:', extractedYear, 'Director:', directorArr, 'Cast:', castArr);
    return { director: directorArr, cast: castArr, descriptionExcerpt, extractedYear };
  }

  async function getVideoTitleAndMetadata(videoId) {
    let title = await fetchOembedTitle(videoId);
    let source = 'oembed';

    if (title) {
      console.log('[Lettertube] videoId:', videoId, 'source: oembed', 'title:', title);
    } else {
      const watchFlexy = document.querySelector('ytd-watch-flexy');
      if (!watchFlexy || watchFlexy.getAttribute('video-id') !== videoId) {
        return { title: null, description: '', notReady: true };
      }

      const titleEl = document.querySelector('ytd-watch-metadata yt-formatted-string.ytd-watch-metadata, h1.ytd-watch-metadata yt-formatted-string, #container > h1.ytd-video-primary-info-renderer');
      title = titleEl ? titleEl.textContent.trim() : document.title.replace(' - YouTube', '').trim();
      source = 'DOM';

      if (!title) {
        return { title: null, description: '', notReady: true };
      }

      console.log('[Lettertube] videoId:', videoId, 'source: DOM', 'title:', title);
    }

    const descEl = document.querySelector('#description-inline-expander, #description yt-formatted-string.content, meta[name="description"]');
    let description = descEl ? descEl.textContent.trim() : (document.querySelector('meta[name="description"]')?.getAttribute('content') || '');

    return { title, description, source, notReady: false };
  }



  function removeExistingButton() {
    const existing = document.getElementById('lettertube-btn');
    if (existing) existing.remove();
    const descContainer = document.querySelector('#description');
    if (descContainer) {
      descContainer.classList.remove('lettertube-expanded');
    }
    if (activeObserver) {
      activeObserver.disconnect();
      activeObserver = null;
    }
    if (observerTimeout) {
      clearTimeout(observerTimeout);
      observerTimeout = null;
    }
  }

  function openOptionsPageSafe() {
    if (chrome.runtime.openOptionsPage) {
      chrome.runtime.openOptionsPage();
    } else {
      window.open(chrome.runtime.getURL('options.html'));
    }
  }

  function findInsertionContainerInfo(allowFallback = false) {
    const subShape = document.querySelector('ytd-watch-metadata #owner #subscribe-button-shape') || document.querySelector('#owner #subscribe-button-shape');
    if (subShape && subShape.getClientRects().length > 0) {
      const owner = subShape.closest('#owner');
      if (owner) {
        let anchor = subShape;
        while (anchor.parentElement && anchor.parentElement !== owner) anchor = anchor.parentElement;
        if (anchor.parentElement === owner) {
          return { container: owner, selector: '#owner (after subscribe button)', childCount: owner.children.length, width: owner.getBoundingClientRect().width, isFallback: false, afterEl: anchor };
        }
      }
    }

    const selectors = [
      "ytd-watch-metadata #actions-inner",
      "ytd-watch-metadata #actions",
      "#top-level-buttons-computed",
      "yt-flexible-actions-view-model",
      "#flexible-item-buttons",
      "ytd-watch-metadata ytd-menu-renderer"
    ];

    for (const selector of selectors) {
      const elements = document.querySelectorAll(selector);
      for (const el of elements) {
        if (el) {
          const isVisible = el.offsetParent !== null || el.offsetWidth > 0 || el.getClientRects().length > 0;
          const rect = el.getBoundingClientRect();
          const width = rect.width || el.offsetWidth || 0;
          const childCount = el.children ? el.children.length : 0;

          if (isVisible && width > 0 && childCount > 0) {
            return { container: el, selector, childCount, width, isFallback: false };
          }
        }
      }
    }

    if (allowFallback) {
      const titleEl = document.querySelector('ytd-watch-metadata #title');
      if (titleEl && titleEl.parentNode) {
        const parent = titleEl.parentNode;
        const width = parent.getBoundingClientRect().width || parent.offsetWidth || 100;
        const childCount = parent.children ? parent.children.length : 0;
        return { 
          container: parent, 
          selector: 'ytd-watch-metadata #title (fallback)', 
          childCount, 
          width, 
          isFallback: true, 
          titleEl 
        };
      }
    }

    return { container: null, selector: null };
  }

  function setupObserverAndLogs(btn, container, targetVideoId, selectorName) {
    if (activeObserver) {
      activeObserver.disconnect();
      activeObserver = null;
    }
    if (observerTimeout) {
      clearTimeout(observerTimeout);
      observerTimeout = null;
    }

    setTimeout(() => {
      const urlParams = new URLSearchParams(location.search);
      if (urlParams.get('v') === targetVideoId) {
        console.log('[Lettertube] 2s check - isConnected:', btn.isConnected, 'getBoundingClientRect:', btn.getBoundingClientRect());
      }
    }, 2000);

    activeObserver = new MutationObserver(() => {
      if (!buttonEnabled) return;
      const urlParams = new URLSearchParams(location.search);
      if (urlParams.get('v') !== targetVideoId) return;

      if (!btn.isConnected || !container.contains(btn)) {
        if (!buttonEnabled) return;
        console.log('[Lettertube] Button removed from DOM by YouTube, re-inserting...');
        if (cachedMovieResponse && cachedMovieResponse.url) {
          const freshInfo = findInsertionContainerInfo(true);
          const target = freshInfo.container || container;
          const sel = freshInfo.selector || selectorName;
          if (target && !document.getElementById('lettertube-btn')) {
            if (freshInfo.afterEl) {
              freshInfo.afterEl.insertAdjacentElement('afterend', btn);
            } else if (freshInfo.isFallback && freshInfo.titleEl) {
              freshInfo.titleEl.parentNode.insertBefore(btn, freshInfo.titleEl.nextSibling);
            } else {
              target.appendChild(btn);
            }
            console.log('[Lettertube] Button inserted in selector:', sel);
            setTimeout(() => {
              const cp = new URLSearchParams(location.search);
              if (cp.get('v') === targetVideoId) {
                console.log('[Lettertube] 2s check - isConnected:', btn.isConnected, 'getBoundingClientRect:', btn.getBoundingClientRect());
              }
            }, 2000);
          }
        }
      }
    });

    activeObserver.observe(container, { childList: true, subtree: true, characterData: true });

    observerTimeout = setTimeout(() => {
      if (activeObserver) {
        activeObserver.disconnect();
        activeObserver = null;
        console.log('[Lettertube] MutationObserver stopped after 20 seconds');
      }
    }, 20000);
  }

  function injectLetterboxdButton(url, movieTitle, targetVideoId, containerInfo) {
    if (!buttonEnabled) {
      removeExistingButton();
      return;
    }
    removeExistingButton();
    const info = containerInfo || findInsertionContainerInfo(true);
    const targetArea = info.container;
    const selectorName = info.selector;
    const childCount = info.childCount || 0;
    const width = info.width || 0;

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
        <circle cx="92" cy="64" r="28" fill="#40bcf4" />
        <circle cx="64" cy="64" r="28" fill="#ff0000" />
        <polygon points="54,44 82,64 54,84" fill="#ffffff" />
      </svg>
    `;

    if (info.afterEl) {
      info.afterEl.insertAdjacentElement('afterend', btn);
    } else if (info.isFallback && info.titleEl) {
      info.titleEl.parentNode.insertBefore(btn, info.titleEl.nextSibling);
    } else {
      targetArea.appendChild(btn);
    }

    console.log('[Lettertube] Selector chosen:', selectorName, 'Children count:', childCount, 'Width:', width);
    console.log('[Lettertube] Button inserted in selector:', selectorName);
    console.log('[Lettertube] Letterboxd button successfully inserted for movie:', movieTitle, 'with URL:', url);

    setupObserverAndLogs(btn, targetArea, targetVideoId, selectorName);
  }

  async function sendMessageWithRetry(message, maxRetries = 2) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const response = await chrome.runtime.sendMessage(message);
        return response;
      } catch (err) {
        console.log(`[Lettertube] Attempt ${attempt + 1} to send message failed:`, err);
        if (attempt === maxRetries) {
          console.log('[Lettertube] Reason why button was not inserted: communication error with background script after retries');
          throw err;
        }
        await new Promise(res => setTimeout(res, 500));
      }
    }
  }

  function waitForVideoAndDom(expectedVideoId, timeoutMs = 10000) {
    return new Promise((resolve) => {
      const startTime = Date.now();
      let titleNotReadyLogged = false;
      let areaNotFoundLogged = false;

      const check = async () => {
        const urlParams = new URLSearchParams(location.search);
        const currentId = urlParams.get('v');

        if (currentId !== expectedVideoId) {
          resolve({ success: false, reason: 'video_changed' });
          return;
        }

        const meta = await getVideoTitleAndMetadata(expectedVideoId);
        const info = findInsertionContainerInfo();
        const targetArea = info.container;

        if (meta.notReady || !meta.title) {
          if (!titleNotReadyLogged) {
            console.log('[Lettertube] Reason why button was not inserted: title not ready yet');
            titleNotReadyLogged = true;
          }
        }

        if (!targetArea) {
          if (!areaNotFoundLogged) {
            if (info.empty) {
              console.log('[Lettertube] Reason why button was not inserted: #top-level-buttons-computed exists but is empty, waiting for buttons...');
            } else {
              console.log('[Lettertube] Reason why button was not inserted: buttons area not found yet');
            }
            areaNotFoundLogged = true;
          }
        }

        if (!meta.notReady && meta.title && targetArea) {
          resolve({ success: true, title: meta.title, description: meta.description, containerInfo: info });
          return;
        }

        if (Date.now() - startTime >= timeoutMs) {
          const fallbackInfo = findInsertionContainerInfo(true);
          if (!meta.notReady && meta.title && fallbackInfo.container) {
            resolve({ success: true, title: meta.title, description: meta.description, containerInfo: fallbackInfo });
            return;
          }
          if (!meta.title) console.log('[Lettertube] Reason why button was not inserted: title not ready (timeout)');
          if (!targetArea) console.log('[Lettertube] Reason why button was not inserted: buttons area not found (timeout)');
          resolve({ success: false, reason: 'timeout' });
          return;
        }

        setTimeout(check, 500);
      };

      check();
    });
  }

  async function processCurrentVideo() {
    if (!location.pathname.includes('/watch')) {
      removeExistingButton();
      currentVideoId = null;
      processingVideoId = null;
      cachedMovieResponse = null;
      currentMovieData = { videoId: null, title: null, url: null, status: "none" };
      return;
    }

    const urlParams = new URLSearchParams(location.search);
    const videoId = urlParams.get('v');
    if (!videoId) {
      removeExistingButton();
      currentMovieData = { videoId: null, title: null, url: null, status: "none" };
      return;
    }

    if (processingVideoId === videoId) {
      console.log('[Lettertube] Processing already in progress for videoId:', videoId);
      return;
    }

    if (videoId !== currentVideoId) {
      removeExistingButton();
      currentVideoId = videoId;
      cachedMovieResponse = null;
    }

    processingVideoId = videoId;
    currentMovieData = { videoId, title: null, url: null, status: "loading" };
    console.log('[Lettertube] Processing video ID:', videoId);

    try {
      const waitResult = await waitForVideoAndDom(videoId, 10000);
      if (!waitResult.success) {
        currentMovieData = { videoId, title: null, url: null, status: "none" };
        return;
      }

      // Verify videoId hasn't changed during wait
      const checkParams = new URLSearchParams(location.search);
      if (checkParams.get('v') !== videoId) return;

      if (cachedMovieResponse && cachedMovieResponse.videoId === videoId && cachedMovieResponse.url) {
        const preInsertParams = new URLSearchParams(location.search);
        if (preInsertParams.get('v') !== videoId) {
          console.log('[Lettertube] videoId changed before button insertion (cached), discarding result.');
          return;
        }
        currentMovieData = { videoId, title: cachedMovieResponse.title, url: cachedMovieResponse.url, status: "found" };
        injectLetterboxdButton(cachedMovieResponse.url, cachedMovieResponse.title, videoId);
        return;
      }

      const { title, description } = waitResult;
      if (!isTrailer(title, description)) {
        console.log('[Lettertube] Reason why button was not inserted: video is not recognized as a trailer');
        currentMovieData = { videoId, title, url: null, status: "none" };
        return;
      }

      const { candidates, fullCleanTitle, year: titleYear } = cleanVideoTitle(title);
      if (!candidates || candidates.length === 0) {
        console.log('[Lettertube] Reason why button was not inserted: no valid candidates generated from title');
        currentMovieData = { videoId, title, url: null, status: "none" };
        return;
      }

      let uploadDate = null;
      let shortDescription = null;
      let origin = "null";

      if (videoMetadataCache[videoId] !== undefined) {
        uploadDate = videoMetadataCache[videoId].uploadDate;
        shortDescription = videoMetadataCache[videoId].shortDescription;
        origin = (uploadDate || shortDescription) ? "fetch" : "null";
      } else {
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 5000);
          const res = await fetch(location.origin + "/watch?v=" + videoId, { signal: controller.signal });
          clearTimeout(timeoutId);
          if (res.ok) {
            const html = await res.text();
            
            const match1 = html.match(/"uploadDate":"([^"]+)"/);
            if (match1 && match1[1]) {
              uploadDate = match1[1];
            } else {
              const match2 = html.match(/itemprop="uploadDate" content="([^"]+)"/);
              if (match2 && match2[1]) {
                uploadDate = match2[1];
              }
            }

            const matchShortDesc = html.match(/"shortDescription"\s*:\s*"((?:\\.|[^"\\])*)"/);
            if (matchShortDesc && matchShortDesc[1]) {
              try {
                shortDescription = JSON.parse(`"${matchShortDesc[1]}"`);
                console.log('[Lettertube] shortDescription extracted from video HTML successfully.');
              } catch (e) {
                shortDescription = matchShortDesc[1]
                  .replace(/\\n/g, '\n')
                  .replace(/\\"/g, '"')
                  .replace(/\\\\/g, '\\')
                  .replace(/\\r/g, '\r')
                  .replace(/\\t/g, '\t');
                console.log('[Lettertube] shortDescription extracted from video HTML with manual unescape fallback.');
              }
            }

            if (uploadDate || shortDescription) {
              origin = "fetch";
            }
          }
        } catch (err) {
          uploadDate = null;
          shortDescription = null;
          origin = "null";
        }
        videoMetadataCache[videoId] = { uploadDate, shortDescription };
      }
      console.log('[Lettertube] uploadDate:', uploadDate, 'origin:', origin);

      let fullDesc = shortDescription;
      if (!fullDesc || fullDesc.length < 10) {
        console.log('[Lettertube] shortDescription not found in HTML or too short, falling back to DOM description reading.');
        fullDesc = await getDOMYouTubeDescription();
      } else {
        console.log('[Lettertube] Using shortDescription obtained from video HTML.');
      }

      const extractedMetadata = extractDirectorAndCast(fullDesc);
      const finalYear = titleYear || extractedMetadata.extractedYear || null;

      console.log('[Lettertube] Description extracted year:', extractedMetadata.extractedYear, 'Final year used:', finalYear);
      console.log('[Lettertube] Director (full array):', extractedMetadata.director);
      console.log('[Lettertube] Cast (full array):', extractedMetadata.cast);

      const response = await sendMessageWithRetry({
        action: 'searchMovie',
        candidates,
        fullCleanTitle,
        year: finalYear,
        description: fullDesc,
        director: extractedMetadata.director,
        cast: extractedMetadata.cast,
        descriptionExcerpt: extractedMetadata.descriptionExcerpt,
        uploadDate,
        rawTitle: title
      });

      console.log('[Lettertube] Response received from background:', response);

      // Check if videoId changed after background response
      const postResponseParams = new URLSearchParams(location.search);
      if (postResponseParams.get('v') !== videoId) {
        console.log('[Lettertube] videoId changed after background response, discarding result.');
        return;
      }

      if (response && response.url) {
        if (cachedMovieResponse && cachedMovieResponse.videoId === videoId && cachedMovieResponse.url && !cachedMovieResponse.url.includes('/search/films/') && response.url.includes('/search/films/')) {
          console.log('[Lettertube] Preserving existing valid direct film URL over new search URL result.');
          return;
        }
        cachedMovieResponse = { videoId, url: response.url, title: response.title };
        const preInsertParams = new URLSearchParams(location.search);
        if (preInsertParams.get('v') !== videoId) {
          console.log('[Lettertube] videoId changed before button insertion, discarding result.');
          return;
        }
        currentMovieData = { videoId, title: response.title, url: response.url, status: "found" };
        injectLetterboxdButton(response.url, response.title, videoId, waitResult.containerInfo);
      } else {
        console.log('[Lettertube] Reason why button was not inserted: background search returned no matching movie URL');
        currentMovieData = { videoId, title, url: null, status: "none" };
      }
    } catch (err) {
      console.error('[Lettertube] Error communicating with background', err);
      currentMovieData = { videoId, title: null, url: null, status: "none" };
    } finally {
      if (processingVideoId === videoId) {
        processingVideoId = null;
      }
    }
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
