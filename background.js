// Background script for Lettertube
// Handles Wikidata searches, scoring, and chrome.storage.local caching.

console.log('[Lettertube] Background service worker / script initialized.');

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

function normalize(str) {
  if (!str) return '';
  return sanitizeSearchTerm(str).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, '').trim();
}

function scoreWikidataMatch(labels, originalTitles, itemYear, cleanTitle, videoYear, videoDescription, sitelinksCount, itemReleaseDate, uploadDate) {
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
    const vYearInt = parseInt(videoYear);
    const iYearInt = parseInt(itemYear);
    const yearDiff = Math.abs(iYearInt - vYearInt);

    if (yearDiff > 2) {
      console.log('[Lettertube] Rigid year filter rejected candidate:', cleanTitle, 'itemYear:', itemYear, 'differs from videoYear:', videoYear, 'by more than 2 years (diff:', yearDiff, '). Score set to 0.');
      return 0;
    }

    if (iYearInt === vYearInt) {
      score += 30;
      console.log('[Lettertube] Exact year match bonus (+30 points) for itemYear:', itemYear, 'videoYear:', videoYear);
    } else if (yearDiff <= 1) {
      score += 15;
      console.log('[Lettertube] Close year match bonus (+15 points) for itemYear:', itemYear, 'videoYear:', videoYear);
    }
  } else if (uploadDate && itemReleaseDate) {
    const upDate = new Date(uploadDate);
    const relDate = new Date(itemReleaseDate);
    if (!isNaN(upDate.getTime()) && !isNaN(relDate.getTime())) {
      const upYear = upDate.getFullYear();
      const relYear = relDate.getFullYear();
      const yearDiff = upYear - relYear;

      console.log('[Lettertube] Testing candidate releaseDate:', itemReleaseDate, 'against uploadDate:', uploadDate, '(yearDiff:', yearDiff, 'years)');

      if (yearDiff > 5) {
        const targetWordsCount = cleanTitle.trim().split(/\s+/).length;
        if (targetWordsCount > 2) {
          score -= 25;
          console.log('[Lettertube] Penalty applied (-25 points) because uploadDate is recent but candidate releaseDate is old (', relYear, ') and cleanTitle has subtitle/differentiator:', cleanTitle);
        } else {
          console.log('[Lettertube] No date bonus applied for old candidate on recent upload.');
        }
      } else {
        const threeMonthsBefore = new Date(upDate);
        threeMonthsBefore.setMonth(threeMonthsBefore.getMonth() - 3);
        const thirtySixMonthsAfter = new Date(upDate);
        thirtySixMonthsAfter.setMonth(thirtySixMonthsAfter.getMonth() + 36);
        if (relDate >= threeMonthsBefore && relDate <= thirtySixMonthsAfter) {
          score += 35;
          console.log('[Lettertube] Date bonus applied (+35 points) for candidate release date:', itemReleaseDate, 'around uploadDate:', uploadDate);
        }
      }
    }
  }

  if (sitelinksCount !== undefined && sitelinksCount !== null) {
    const sitelinksBonus = Math.min(sitelinksCount / 5, 25);
    score += sitelinksBonus;
  }

  console.log('[Lettertube] Scored candidate:', cleanTitle, 'Score:', score);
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

// Check if entity is valid audiovisual work / film (P31 instance of film/movie/tv film/animated film) and NOT a person (Q5)
function isValidFilmEntity(claims) {
  if (!claims) return false;
  const p31Values = extractClaimValueWithRank(claims['P31']);
  
  if (p31Values.includes('Q5')) {
    console.log('[Lettertube] Rejecting entity: instance of human (Q5)');
    return false;
  }

  const hasFilmIdentifier = claims['P6127'] || claims['P4947'] || claims['P345'];
  if (hasFilmIdentifier) {
    return true;
  }

  const filmQids = ['Q11424', 'Q24862', 'Q506240', 'Q157640', 'Q229390', 'Q24856', 'Q2916896', 'Q3253769'];
  const isFilmInstance = p31Values.some(qid => filmQids.includes(qid));
  return isFilmInstance;
}



async function searchWikidata(queryInfo) {
  const { cleanTitle: rawCleanTitle, year, description, uploadDate } = queryInfo;
  const cleanTitle = sanitizeSearchTerm(rawCleanTitle);
  if (!cleanTitle) {
    console.log('[Lettertube] searchWikidata aborted: missing cleanTitle');
    return null;
  }

  console.log('[Lettertube] searchWikidata starting for cleaned title:', cleanTitle, 'year:', year, 'uploadDate:', uploadDate);

  const uploadMonthKey = uploadDate ? uploadDate.substring(0, 7) : 'nodate';
  let hadError = false;
  const cacheKey = 'cache_v7_wikidata_' + cleanTitle + '_' + (year || 'noyear') + '_' + uploadMonthKey;
  try {
    const cached = await chrome.storage.session.get([cacheKey]);
    if (cached && cached[cacheKey]) {
      console.log('[Lettertube] Wikidata search result found in cache');
      return cached[cacheKey];
    }
  } catch (e) {
    console.error('[Lettertube] Cache read error', e);
  }

  const WIKIDATA_LANGS = ['pt', 'en', 'es', 'fr', 'de', 'it', 'ja'];
  let allEntityIds = [];
  let networkSuccess = false;

  const searchPromises = WIKIDATA_LANGS.map(async (lang) => {
    const searchUrl = 'https://www.wikidata.org/w/api.php?action=wbsearchentities&search=' + encodeURIComponent(cleanTitle) + '&language=' + lang + '&uselang=' + lang + '&type=item&limit=10&format=json&origin=*';
    const res = await fetch(searchUrl);
    if (!res.ok) {
      throw new Error(`Wikidata search failed for lang ${lang}`);
    }
    const data = await res.json();
    return (data && data.search && Array.isArray(data.search)) ? data.search.map(item => item.id) : [];
  });

  const searchResults = await Promise.allSettled(searchPromises);
  for (const result of searchResults) {
    if (result.status === 'fulfilled') {
      networkSuccess = true;
      for (const id of result.value) {
        if (id && !allEntityIds.includes(id)) {
          allEntityIds.push(id);
        }
      }
    } else {
      hadError = true;
    }
  }

  if (allEntityIds.length === 0) {
    if (!networkSuccess) {
      hadError = true;
      return { error: 'NETWORK_ERROR' };
    }
    return { notFound: true };
  }

  let candidates = [];

  for (let i = 0; i < allEntityIds.length; i += 50) {
    const batchIds = allEntityIds.slice(i, i + 50);
    try {
      const getUrl = 'https://www.wikidata.org/w/api.php?action=wbgetentities&ids=' + batchIds.join('|') + '&props=claims|labels|sitelinks&format=json&origin=*';
      const res = await fetch(getUrl);
      if (!res.ok) {
        hadError = true;
        continue;
      }
      networkSuccess = true;
      const data = await res.json();
      if (data && data.entities) {
        for (const qid of Object.keys(data.entities)) {
          try {
            const entity = data.entities[qid];
            if (!entity || entity.missing) continue;
            const claims = entity.claims || {};
            if (!isValidFilmEntity(claims)) continue;
            if (!claims['P6127'] && !claims['P4947'] && !claims['P345']) continue;

            let itemYear = null;
            let itemReleaseDate = null;
            const p577Val = extractClaimValueWithRank(claims['P577'])[0];
            if (p577Val) {
              const timeStr = typeof p577Val === 'string' ? p577Val : p577Val.time;
              if (timeStr) {
                const ym = timeStr.match(/\b(19\d\d|20\d\d)\b/);
                if (ym) itemYear = ym[1];
                const parsedDate = new Date(timeStr);
                if (!isNaN(parsedDate.getTime())) {
                  itemReleaseDate = parsedDate;
                }
              }
            }

            const originalTitles = extractClaimValuesWithRank(claims['P1476']);
            const sitelinksCount = entity.sitelinks ? Object.keys(entity.sitelinks).length : 0;
            const labels = entity.labels || {};
            const originalTitlePropVal = extractOriginalTitle(claims['P1476']);
            const displayTitle = originalTitlePropVal || labels['en']?.value || labels['pt']?.value || Object.values(labels)[0]?.value || cleanTitle;

            const score = scoreWikidataMatch(labels, originalTitles, itemYear, cleanTitle, year, description, sitelinksCount, itemReleaseDate, uploadDate);

            candidates.push({
              id: qid,
              title: displayTitle,
              year: itemYear,
              releaseDate: itemReleaseDate,
              score: score,
              sitelinks: sitelinksCount,
              entity: entity
            });
          } catch (entityErr) {
            console.error('[Lettertube] Error processing entity ' + qid, entityErr);
            hadError = true;
          }
        }
      }
    } catch (err) {
      console.error('[Lettertube] Error fetching Wikidata entities batch', err);
      hadError = true;
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  console.log('[Lettertube] All candidates evaluated and sorted for search "' + cleanTitle + '":', candidates.map(c => ({
    id: c.id,
    title: c.title,
    year: c.year,
    releaseDate: c.releaseDate ? c.releaseDate.toISOString().substring(0, 10) : 'none',
    score: Math.round(c.score * 100) / 100,
    sitelinks: c.sitelinks
  })));

  let result = null;
  const MIN_RELIABLE_SCORE = 60;

  if (candidates.length > 0 && candidates[0].score >= MIN_RELIABLE_SCORE) {
    const best = candidates[0];

    let suspicionTriggered = false;
    if (!year && uploadDate) {
      const upDate = new Date(uploadDate);
      const oneYearAgo = new Date();
      oneYearAgo.setMonth(oneYearAgo.getMonth() - 12);
      const isUploadedRecently = !isNaN(upDate.getTime()) && upDate >= oneYearAgo;

      if (isUploadedRecently && best.releaseDate) {
        const relDate = new Date(best.releaseDate);
        if (!isNaN(relDate.getTime())) {
          const diffMonths = (upDate.getFullYear() - relDate.getFullYear()) * 12 + (upDate.getMonth() - relDate.getMonth());
          if (diffMonths > 24) {
            suspicionTriggered = true;
            console.log('[Lettertube] Suspicion rule triggered: video uploaded recently but best candidate is released > 24 months before uploadDate (candidate release:', best.releaseDate, ', uploadDate:', uploadDate, '). Falling back to Letterboxd search.');
          }
        }
      }
    }

    if (suspicionTriggered) {
      result = {
        url: 'https://letterboxd.com/search/films/' + encodeURIComponent(cleanTitle) + '/',
        title: cleanTitle,
        score: best.score
      };
    } else {
      if (!year && candidates.length >= 2) {
        const diff = best.score - candidates[1].score;
        const bestRelYear = best.releaseDate ? new Date(best.releaseDate).getFullYear() : null;
        const upYear = uploadDate ? new Date(uploadDate).getFullYear() : null;
        const isBestOld = bestRelYear && upYear && (upYear - bestRelYear > 5);

        if (diff < 15 || isBestOld) {
          console.log('[Lettertube] Remake/ambiguity check: diff between 1st and 2nd is ' + diff + ' (< 15) or best candidate is old (' + bestRelYear + ') for recent upload (' + upYear + ') with no year provided. Reason: fallback to Letterboxd search URL.');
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
          } else {
            const p345Val = extractClaimValueWithRank(claims['P345'])[0];
            if (p345Val !== null && p345Val !== undefined) {
              url = 'https://letterboxd.com/imdb/' + p345Val;
            }
          }
        }
        if (url) {
          console.log('[Lettertube] Chosen candidate:', best.title, 'Release Date:', best.releaseDate, 'URL:', url, 'Reason: highest score passing ambiguity and date checks.');
          result = { url, title: best.title, score: best.score };
        }
      }
    }
  }

  // Fallback check if no candidate met threshold (>=60)
  if (!result) {
    console.log('[Lettertube] Checking fallback for candidates below score threshold (>= ' + MIN_RELIABLE_SCORE + '). Candidates scores and details:', candidates.map(c => ({
      title: c.title,
      score: Math.round(c.score * 100) / 100,
      year: c.year,
      releaseDate: c.releaseDate ? c.releaseDate.toISOString().substring(0, 10) : 'none',
      sitelinks: c.sitelinks
    })));

    const validTitleMatchCandidate = candidates.find(c => c.score > 0);
    const isShortOrGenericTitle = cleanTitle.trim().split(/\s+/).length <= 2;

    if (validTitleMatchCandidate && (isShortOrGenericTitle || validTitleMatchCandidate.score >= 25)) {
      console.log('[Lettertube] Fallback triggered: candidate has valid title match ("' + validTitleMatchCandidate.title + '", score: ' + validTitleMatchCandidate.score + ') below threshold due to year/date difference on short or generic title ("' + cleanTitle + '"). Falling back to Letterboxd search URL.');
      console.log('[Lettertube] Term used in Letterboxd fallback:', cleanTitle);
      result = {
        url: 'https://letterboxd.com/search/films/' + encodeURIComponent(cleanTitle) + '/',
        title: cleanTitle,
        score: validTitleMatchCandidate.score
      };
    } else {
      console.log('[Lettertube] No candidate met criteria or score threshold (>= ' + MIN_RELIABLE_SCORE + '). Reason: fallback / Letterboxd search URL fallback triggered for cleanTitle:', cleanTitle);
      console.log('[Lettertube] Term used in Letterboxd fallback:', cleanTitle);
      if (!networkSuccess || hadError) return { error: 'NETWORK_ERROR' };
      result = {
        url: 'https://letterboxd.com/search/films/' + encodeURIComponent(cleanTitle) + '/',
        title: cleanTitle,
        score: 0
      };
    }
  }

  if (!hadError && !(result && result.url && result.url.includes('/search/films/')) && !result.error) {
    try {
      await chrome.storage.session.set({ [cacheKey]: result });
    } catch (e) {
      console.error('[Lettertube] Cache write error', e);
    }
  } else {
    console.log('[Lettertube] Skipping cache write due to error or ambiguous search result URL:', result);
  }
  return result;
}

async function searchSingleCandidate(candidate, year, description, uploadDate) {
  let res = await searchWikidata({ cleanTitle: candidate, year, description, uploadDate });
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
    const { candidates = [], fullCleanTitle = '', year = null, description = '', uploadDate = null, rawTitle = '' } = request;
    console.log('[Lettertube] searchMovie received -> rawTitle:', rawTitle, 'mainTitle:', fullCleanTitle, 'year:', year, 'candidatos finais:', candidates);
    (async () => {
      try {
        let finalResult = null;

        for (const candidate of candidates) {
          console.log('[Lettertube] Background testing candidate:', candidate);
          const match = await searchSingleCandidate(candidate, year, description, uploadDate);
          if (match && match.url) {
            console.log('[Lettertube] Background found result for candidate:', candidate, match);
            finalResult = match;
            if (match.score >= 70 || candidate === candidates[0]) {
              const reason = `Chosen URL: ${match.url} - Reason: strong match achieved for candidate "${candidate}" passing score threshold and year/date criteria.`;
              console.log('[Lettertube]', reason);
              finalResult.reason = reason;
              break;
            }
          }
        }

        const fallbackTerm = sanitizeSearchTerm(fullCleanTitle || (candidates.length > 0 ? candidates[0] : ''));
        if (!finalResult && fallbackTerm) {
          const reason = `Chosen URL: https://letterboxd.com/search/films/${encodeURIComponent(fallbackTerm)}/ - Reason: Fallback triggered because no candidate met reliable score/year criteria, using mainTitle ("${fallbackTerm}").`;
          console.log('[Lettertube]', reason);
          console.log('[Lettertube] Final candidates list:', candidates);
          console.log('[Lettertube] Term used in Letterboxd fallback:', fallbackTerm);
          finalResult = {
            url: 'https://letterboxd.com/search/films/' + encodeURIComponent(fallbackTerm) + '/',
            title: fallbackTerm,
            score: 0,
            reason: reason
          };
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
