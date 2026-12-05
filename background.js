// Background script for Lettertube
// Handles TMDB API searches across multiple languages, scoring, and chrome.storage.local caching.

console.log('[Lettertube] Background service worker / script initialized.');

const LANGUAGES = ['pt-BR', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'it-IT', 'ja-JP'];


// Helper to sanitize strings for comparison
function normalize(str) {
  if (!str) return '';
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, '')
    .trim();
}

// Calculate similarity score between video info and TMDB movie
function scoreMovieMatch(movie, cleanTitle, videoYear, videoDescription) {
  let score = 0;
  const movieTitle = normalize(movie.title || '');
  const originalTitle = normalize(movie.original_title || '');
  const targetTitle = normalize(cleanTitle);

  // Title matching
  if (movieTitle === targetTitle || originalTitle === targetTitle) {
    score += 50;
  } else if (movieTitle.includes(targetTitle) || targetTitle.includes(movieTitle)) {
    score += 30;
  } else if (originalTitle.includes(targetTitle) || targetTitle.includes(originalTitle)) {
    score += 25;
  } else {
    // Check word intersection
    const targetWords = new Set(targetTitle.split(/\s+/));
    const movieWords = new Set(movieTitle.split(/\s+/));
    let common = 0;
    for (const w of targetWords) {
      if (w.length > 2 && movieWords.has(w)) common++;
    }
    if (common > 0) {
      score += common * 10;
    } else {
      return 0; // Too dissimilar
    }
  }

  // Year matching
  if (videoYear && movie.release_date) {
    const movieYear = movie.release_date.substring(0, 4);
    if (movieYear === videoYear) {
      score += 30;
    } else if (Math.abs(parseInt(movieYear) - parseInt(videoYear)) <= 1) {
      score += 15; // Allow 1 year difference
    } else {
      score -= 20; // Year mismatch penalty
    }
  }

  // Description / Overview matching (if description exists)
  if (videoDescription && movie.overview) {
    const normDesc = normalize(videoDescription);
    const normOverview = normalize(movie.overview);
    // Check for common keywords or actor/director mentions if present
    const overviewWords = normOverview.split(/\s+/).filter(w => w.length > 4);
    let descMatches = 0;
    for (const ow of overviewWords) {
      if (normDesc.includes(ow)) descMatches++;
    }
    if (descMatches >= 2) {
      score += 20;
    }
  }

  // Popularity tie-breaker
  if (movie.popularity) {
    score += Math.min(movie.popularity / 50, 10);
  }

  return score;
}

async function searchTMDB(queryInfo) {
  const { apiKey, cleanTitle, year, description } = queryInfo;
  if (!apiKey || !cleanTitle) {
    console.log('[Lettertube] searchTMDB aborted: missing apiKey or cleanTitle');
    return { error: 'NO_API_KEY' };
  }

  console.log('[Lettertube] searchTMDB starting for cleaned title:', cleanTitle, 'year:', year);

  // Check cache first using chrome.storage.local
  const cacheKey = `cache_${cleanTitle}_${year || 'noyear'}`;
  try {
    const cached = await chrome.storage.local.get([cacheKey]);
    if (cached[cacheKey]) {
      console.log('[Lettertube] TMDB search result found in cache:', cached[cacheKey]);
      return cached[cacheKey];
    }
  } catch (e) {
    console.error('Lettertube: Cache read error', e);
  }

  let bestMatch = null;
  let highestScore = -1;
  let networkSuccess = false;

  for (const lang of LANGUAGES) {
    try {
      const url = `https://api.themoviedb.org/3/search/movie?api_key=${encodeURIComponent(apiKey)}&query=${encodeURIComponent(cleanTitle)}&language=${lang}&include_adult=false${year ? `&primary_release_year=${year}` : ''}`;
      console.log('[Lettertube] Fetching TMDB API with language:', lang);
      const response = await fetch(url);
      
      console.log('[Lettertube] TMDB API response status for language', lang, ':', response.status);

      if (response.status === 401) {
        console.log('[Lettertube] TMDB API returned 401 Unauthorized (Invalid API Key)');
        return { error: 'INVALID_API_KEY' };
      }
      if (!response.ok) {
        console.log('[Lettertube] TMDB API request failed with status:', response.status);
        continue;
      }

      networkSuccess = true;
      const data = await response.json();
      console.log('[Lettertube] TMDB API search results count for language', lang, ':', data && data.results ? data.results.length : 0);

      if (data && data.results && data.results.length > 0) {
        for (const movie of data.results) {
          const score = scoreMovieMatch(movie, cleanTitle, year, description);
          if (score > highestScore) {
            highestScore = score;
            bestMatch = {
              id: movie.id,
              title: movie.title,
              release_date: movie.release_date,
              score: score
            };
          }
        }
      }
    } catch (err) {
      console.error(`Lettertube: Error searching TMDB in ${lang}`, err);
    }

    // If we found a very strong match, stop searching other languages
    if (highestScore >= 70) {
      console.log('[Lettertube] Found strong match (score >= 70), stopping further language iterations');
      break;
    }
  }

  let result = null;
  if (bestMatch && highestScore >= 35) {
    result = { tmdbId: bestMatch.id, title: bestMatch.title, score: highestScore };
    console.log('[Lettertube] TMDB search successful best match:', result);
  } else if (networkSuccess) {
    result = { notFound: true };
    console.log('[Lettertube] TMDB search found no suitable match meeting score threshold (highest score:', highestScore, ')');
  } else {
    console.log('[Lettertube] TMDB search failed due to network issues or non-OK responses; not caching notFound.');
    return { error: 'NETWORK_ERROR' };
  }

  // Save to chrome.storage.local cache only for real/valid results (or successful non-matches)
  try {
    await chrome.storage.local.set({ [cacheKey]: result });
  } catch (e) {
    console.error('[Lettertube] Cache write error', e);
  }

  return result;
}

// Wikidata search implementation
function scoreWikidataMatch(labels, originalTitles, itemYear, cleanTitle, videoYear, videoDescription, sitelinksCount) {
  let score = 0;
  const targetTitle = normalize(cleanTitle);

  let titleMatched = false;
  let matchedOriginal = false;

  if (originalTitles && originalTitles.length > 0) {
    for (const ot of originalTitles) {
      const normOt = normalize(ot);
      if (normOt === targetTitle) {
        score += 75;
        titleMatched = true;
        matchedOriginal = true;
        break;
      } else if (normOt.includes(targetTitle) || targetTitle.includes(normOt)) {
        score = Math.max(score, 50);
        titleMatched = true;
        matchedOriginal = true;
      }
    }
  }

  for (const lang of Object.keys(labels)) {
    const label = normalize(labels[lang].value || '');
    if (label === targetTitle) {
      score = Math.max(score, matchedOriginal ? score + 10 : 50);
      titleMatched = true;
      break;
    } else if (label.includes(targetTitle) || targetTitle.includes(label)) {
      score = Math.max(score, 30);
      titleMatched = true;
    } else {
      const targetWords = new Set(targetTitle.split(/\s+/));
      const labelWords = new Set(label.split(/\s+/));
      let common = 0;
      for (const w of targetWords) {
        if (w.length > 2 && labelWords.has(w)) common++;
      }
      if (common > 0) {
        score = Math.max(score, common * 10);
        titleMatched = true;
      }
    }
  }

  if (!titleMatched) return 0;

  if (videoYear && itemYear) {
    if (itemYear === videoYear) {
      score += 30;
    } else if (Math.abs(parseInt(itemYear) - parseInt(videoYear)) <= 1) {
      score += 15;
    } else {
      score -= 20;
    }
  }

  if (sitelinksCount !== undefined && sitelinksCount !== null) {
    const sitelinksBonus = Math.min(sitelinksCount / 5, 25);
    score += sitelinksBonus;
  }

  return score;
}

function extractClaimValuesWithRank(claimsProp) {
  if (!claimsProp || !Array.isArray(claimsProp)) return [];
  const validClaims = claimsProp.filter(c => c.rank !== 'deprecated');
  if (validClaims.length === 0) return [];
  const results = [];
  for (const claim of validClaims) {
    if (claim && claim.mainsnak && claim.mainsnak.datavalue) {
      const val = claim.mainsnak.datavalue.value;
      if (typeof val === 'string') {
        results.push(val);
      } else if (val && val.text) {
        results.push(val.text);
      }
    }
  }
  return results;
}

async function searchWikidata(queryInfo) {
  const { cleanTitle, year, description } = queryInfo;
  if (!cleanTitle) {
    console.log('[Lettertube] searchWikidata aborted: missing cleanTitle');
    return null;
  }

  console.log('[Lettertube] searchWikidata starting for cleaned title:', cleanTitle, 'year:', year);

  const cacheKey = `cache_wikidata_${cleanTitle}_${year || 'noyear'}`;
  try {
    const cached = await chrome.storage.local.get([cacheKey]);
    if (cached[cacheKey]) {
      console.log('[Lettertube] Wikidata search result found in cache');
      return cached[cacheKey];
    }
  } catch (e) {
    console.error('[Lettertube] Cache read error', e);
  }

  const WIKIDATA_LANGS = ['pt', 'en', 'es', 'fr', 'de', 'it', 'ja'];
  let allEntityIds = [];
  let networkSuccess = false;

  for (const lang of WIKIDATA_LANGS) {
    try {
      const searchUrl = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(cleanTitle)}&language=${lang}&uselang=${lang}&type=item&limit=10&format=json&origin=*`;
      const res = await fetch(searchUrl);
      if (!res.ok) continue;
      networkSuccess = true;
      const data = await res.json();
      if (data && data.search && Array.isArray(data.search)) {
        for (const item of data.search) {
          if (item.id && !allEntityIds.includes(item.id)) allEntityIds.push(item.id);
        }
      }
    } catch (err) {
      console.error(`[Lettertube] Error searching Wikidata in ${lang}`, err);
    }
  }

  if (allEntityIds.length === 0) {
    if (!networkSuccess) return { error: 'NETWORK_ERROR' };
    return { notFound: true };
  }

  let candidates = [];

  for (let i = 0; i < allEntityIds.length; i += 50) {
    const batchIds = allEntityIds.slice(i, i + 50);
    try {
      const getUrl = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${batchIds.join('|')}&props=claims|labels|sitelinks&format=json&origin=*`;
      const res = await fetch(getUrl);
      if (!res.ok) continue;
      networkSuccess = true;
      const data = await res.json();
      if (data && data.entities) {
        for (const qid of Object.keys(data.entities)) {
          const entity = data.entities[qid];
          if (!entity || entity.missing) continue;
          const claims = entity.claims || {};
          if (!claims['P6127'] && !claims['P4947']) continue;

          let itemYear = null;
          const p577Val = extractClaimValueWithRank(claims['P577'])[0];
          if (p577Val) {
            const timeStr = typeof p577Val === 'string' ? p577Val : p577Val.time;
            if (timeStr) {
              const ym = timeStr.match(/\b(19\d\d|20\d\d)\b/);
              if (ym) itemYear = ym[1];
            }
          }

          const originalTitles = extractClaimValuesWithRank(claims['P1476']);
          const sitelinksCount = entity.sitelinks ? Object.keys(entity.sitelinks).length : 0;
          const labels = entity.labels || {};
          const displayTitle = labels['en']?.value || labels['pt']?.value || Object.values(labels)[0]?.value || cleanTitle;

          const score = scoreWikidataMatch(labels, originalTitles, itemYear, cleanTitle, year, description, sitelinksCount);

          candidates.push({
            id: qid,
            title: displayTitle,
            year: itemYear,
            score: score,
            sitelinks: sitelinksCount,
            entity: entity
          });
        }
      }
    } catch (err) {
      console.error('[Lettertube] Error fetching Wikidata entities batch', err);
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  const top5 = candidates.slice(0, 5);
  console.log('[Lettertube] Top 5 candidates for search "' + cleanTitle + '":', top5.map(c => ({
    id: c.id,
    title: c.title,
    year: c.year,
    score: Math.round(c.score * 100) / 100,
    sitelinks: c.sitelinks
  })));

  let result = null;
  if (candidates.length > 0 && candidates[0].score >= 35) {
    const best = candidates[0];

    if (!year && candidates.length >= 2) {
      const diff = best.score - candidates[1].score;
      if (diff < 10) {
        console.log('[Lettertube] Score difference between 1st and 2nd is < 10 (' + diff + ') and no year provided. Returning Letterboxd search URL.');
        result = {
          url: `https://letterboxd.com/search/films/${encodeURIComponent(cleanTitle)}/`,
          title: cleanTitle,
          score: best.score
        };
      }
    }

    if (!result) {
      const entity = best.entity;
      const claims = entity.claims || {};
      const p6127Val = extractClaimValueWithRank(claims['P6127'])[0];
      let url = null;
      if (p6127Val !== null && p6127Val !== undefined) {
        url = `https://letterboxd.com/film/${p6127Val}/`;
      } else {
        const p4947Val = extractClaimValueWithRank(claims['P4947'])[0];
        if (p4947Val !== null && p4947Val !== undefined) {
          url = `https://letterboxd.com/tmdb/${p4947Val}`;
        }
      }
      if (url) {
        result = { url, title: best.title, score: best.score };
      }
    }
  }

  if (!result) {
    if (!networkSuccess) return { error: 'NETWORK_ERROR' };
    result = { notFound: true };
  }

  try {
    await chrome.storage.local.set({ [cacheKey]: result });
  } catch (e) {
    console.error('[Lettertube] Cache write error', e);
  }
  return result;
}

async function searchSingleCandidate(candidate, year, description, apiKey) {
  // Try Wikidata first for this candidate
  let res = await searchWikidata({ cleanTitle: candidate, year, description });
  if (res && res.url) {
    return res;
  }

  // If Wikidata didn't find and TMDB API key is available, try TMDB for this candidate
  if (apiKey) {
    const tmdbRes = await searchTMDB({ apiKey, cleanTitle: candidate, year, description });
    if (tmdbRes && tmdbRes.tmdbId) {
      return {
        url: `https://letterboxd.com/tmdb/${tmdbRes.tmdbId}`,
        title: tmdbRes.title,
        score: tmdbRes.score
      };
    }
  }

  return null;
}

// Listen to messages from content script
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'searchMovie') {
    console.log('[Lettertube] Background received message action "searchMovie" with candidates:', request.candidates);
    (async () => {
      try {
        const candidates = request.candidates || (request.cleanTitle ? [request.cleanTitle] : []);
        const year = request.year;
        const description = request.description;

        const data = await chrome.storage.local.get(['tmdbApiKey']);
        const apiKey = data.tmdbApiKey;

        let finalResult = null;

        for (const candidate of candidates) {
          console.log('[Lettertube] Background testing candidate:', candidate);
          const match = await searchSingleCandidate(candidate, year, description, apiKey);
          if (match && match.url) {
            console.log('[Lettertube] Background found strong result for candidate:', candidate, match);
            finalResult = match;
            break;
          }
        }

        sendResponse(finalResult || { notFound: true });
      } catch (err) {
        console.error('[Lettertube] Background searchMovie error:', err);
        sendResponse({ error: err.message });
      }
    })();
    return true; // Keep message channel open for async response
  }
});

