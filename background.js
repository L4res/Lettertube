// Background script for Lettertube
// Handles Wikidata searches, scoring, and chrome.storage.local caching.

console.log('[Lettertube] Background service worker / script initialized.');

function normalize(str) {
  if (!str) return '';
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, '')
    .trim();
}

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

function extractClaimValueWithRank(claimsProp) {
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

function extractClaimValuesWithRank(claimsProp) {
  return extractClaimValueWithRank(claimsProp);
}

function extractOriginalTitle(claimsProp) {
  if (!claimsProp || !Array.isArray(claimsProp)) return null;
  const validClaims = claimsProp.filter(c => c.rank !== 'deprecated');
  if (validClaims.length === 0) return null;

  const preferred = validClaims.find(c => c.rank === 'preferred');
  const targetClaim = preferred || validClaims[0];

  if (targetClaim && targetClaim.mainsnak && targetClaim.mainsnak.datavalue) {
    const val = targetClaim.mainsnak.datavalue.value;
    if (typeof val === 'string') return val;
    if (val && val.text) return val.text;
  }
  return null;
}


async function searchWikidata(queryInfo) {
  const { cleanTitle, year, description } = queryInfo;
  if (!cleanTitle) {
    console.log('[Lettertube] searchWikidata aborted: missing cleanTitle');
    return null;
  }

  console.log('[Lettertube] searchWikidata starting for cleaned title:', cleanTitle, 'year:', year);

  const cacheKey = 'cache_v4_wikidata_' + cleanTitle + '_' + (year || 'noyear');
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
      const searchUrl = 'https://www.wikidata.org/w/api.php?action=wbsearchentities&search=' + encodeURIComponent(cleanTitle) + '&language=' + lang + '&uselang=' + lang + '&type=item&limit=10&format=json&origin=*';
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
      console.error('[Lettertube] Error searching Wikidata in ' + lang, err);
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
      const getUrl = 'https://www.wikidata.org/w/api.php?action=wbgetentities&ids=' + batchIds.join('|') + '&props=claims|labels|sitelinks&format=json&origin=*';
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
          const originalTitlePropVal = extractOriginalTitle(claims['P1476']);
          const displayTitle = originalTitlePropVal || labels['en']?.value || labels['pt']?.value || Object.values(labels)[0]?.value || cleanTitle;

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
          url: 'https://letterboxd.com/search/films/' + encodeURIComponent(cleanTitle) + '/',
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
        url = 'https://letterboxd.com/film/' + p6127Val + '/';
      } else {
        const p4947Val = extractClaimValueWithRank(claims['P4947'])[0];
        if (p4947Val !== null && p4947Val !== undefined) {
          url = 'https://letterboxd.com/tmdb/' + p4947Val;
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

  if (!(result && result.url && result.url.includes('/search/films/'))) {
    try {
      await chrome.storage.local.set({ [cacheKey]: result });
    } catch (e) {
      console.error('[Lettertube] Cache write error', e);
    }
  } else {
    console.log('[Lettertube] Skipping cache write for ambiguous search result URL:', result.url);
  }
  return result;
}

async function searchSingleCandidate(candidate, year, description) {
  let res = await searchWikidata({ cleanTitle: candidate, year, description });
  if (res && res.url) {
    return res;
  }
  return null;
}

chrome.runtime.onInstalled.addListener(() => {
  console.log('[Lettertube] Extension installed or updated, removing legacy tmdbApiKey.');
  chrome.storage.local.remove(['tmdbApiKey'], () => {
    if (chrome.runtime.lastError) {
      console.error('[Lettertube] Error removing tmdbApiKey:', chrome.runtime.lastError);
    }
  });
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'searchMovie') {
    console.log('[Lettertube] Background received message action "searchMovie" with candidates:', request.candidates);
    (async () => {
      try {
        const candidates = request.candidates || (request.cleanTitle ? [request.cleanTitle] : []);
        const year = request.year;
        const description = request.description;

        let finalResult = null;

        for (const candidate of candidates) {
          console.log('[Lettertube] Background testing candidate:', candidate);
          const match = await searchSingleCandidate(candidate, year, description);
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
    return true;
  }
});
